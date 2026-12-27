import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CliId } from '@aiclistudio/shared';
import { APP_DATA_DIR, CONFIG_FILE, loadConfig } from '../config/config.js';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';

const HISTORY_ROOT = path.join(APP_DATA_DIR, 'history');
const MAX_SESSIONS_PER_WORKSPACE = 50;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_TRANSCRIPT_BYTES = 256 * 1024; // 256 KiB cap per session
const MAX_CONTEXT_MD_BYTES = 64 * 1024; // 64 KiB cap for context.md

export interface HistorySessionMeta {
  sessionId: string;
  cli: CliId;
  workspaceRoot: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  bytes: number;
}

export interface ProjectContextData {
  exists: boolean;
  content: string;
  updatedAt: string | null;
  historyEnabled: boolean;
  history: HistorySessionMeta[];
}

const DEFAULT_CONTEXT_MD = `# Project Context & Agent Guidelines (AGENTS.md)

## Kiến trúc & Quy tắc chính
- (Tóm tắt ngắn gọn cấu trúc dự án để Codex, Claude và Agy hiểu tiếp qua nhiều ngày)

## Việc đã hoàn thành
- ...

## Việc đang làm dở / Bước tiếp theo
- ...
`;

export function stripAnsiAndControl(raw: string): string {
  // Remove OSC sequences, CSI sequences, and single ESC sequences
  let clean = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');

  // Normalize \r\n and resolve \r overwrites (spinners)
  clean = clean.replace(/\r\n/g, '\n');
  const lines = clean.split('\n').map((line) => {
    if (!line.includes('\r')) return line;
    const parts = line.split('\r');
    return parts[parts.length - 1];
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function redactTranscriptSecrets(text: string): string {
  return text
    .replace(/(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,})/g, '[REDACTED_KEY]')
    .replace(/(AIza[0-9A-Za-z_-]{20,})/g, '[REDACTED_KEY]')
    .replace(/\b(?:gh[pousr]_|github_pat_|figd_|glpat-|xox[abprs]-|npm_)[A-Za-z0-9_-]{16,}/g, '[REDACTED_TOKEN]')
    .replace(/([\w-]*(?:Token|Api-?Key|Secret|Authorization)["']?\s*:\s*["']?)(?!Bearer|\[REDACTED)[A-Za-z0-9._+/=-]{16,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*)([^\s'"]+)/gi, '$1[REDACTED]');
}

function getProjectHistoryDir(workspaceRealRoot: string): string {
  const hash = crypto.createHash('sha256').update(workspaceRealRoot.toLowerCase()).digest('hex').slice(0, 16);
  return path.join(HISTORY_ROOT, hash);
}

function getDisabledWorkspaces(): string[] {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return [];
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as { disabledHistoryWorkspaces?: string[] };
    return Array.isArray(raw.disabledHistoryWorkspaces) ? raw.disabledHistoryWorkspaces : [];
  } catch {
    return [];
  }
}

export function isHistoryEnabled(workspaceRealRoot: string): boolean {
  const disabled = getDisabledWorkspaces();
  const lower = workspaceRealRoot.toLowerCase();
  return !disabled.some((w) => w.toLowerCase() === lower);
}

export function setHistoryEnabled(workspaceRoot: string, guard: WorkspaceGuard, enabled: boolean): boolean {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const real = check.realPath;

  const cfg = loadConfig() as unknown as Record<string, unknown>;
  const current = getDisabledWorkspaces().filter((w) => w.toLowerCase() !== real.toLowerCase());
  if (!enabled) current.push(real);
  cfg.disabledHistoryWorkspaces = current;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  return enabled;
}

function readIndex(dir: string): HistorySessionMeta[] {
  const idxFile = path.join(dir, 'sessions.json');
  try {
    if (!fs.existsSync(idxFile)) return [];
    const parsed = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIndexAndPrune(dir: string, items: HistorySessionMeta[]): HistorySessionMeta[] {
  const cutoff = Date.now() - RETENTION_MS;
  const kept: HistorySessionMeta[] = [];
  const dropped: HistorySessionMeta[] = [];

  for (const item of items) {
    const ts = Date.parse(item.endedAt || item.startedAt) || Date.now();
    if (kept.length < MAX_SESSIONS_PER_WORKSPACE && ts >= cutoff) {
      kept.push(item);
    } else {
      dropped.push(item);
    }
  }

  for (const d of dropped) {
    const tPath = path.join(dir, `${d.sessionId}.txt`);
    if (fs.existsSync(tPath)) {
      try {
        fs.unlinkSync(tPath);
      } catch {
        // Ignore
      }
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify(kept, null, 2), 'utf8');
  return kept;
}

export function saveSessionTranscript(params: {
  sessionId: string;
  cli: CliId;
  workspaceRoot: string;
  startedAt: string;
  endedAt: string;
  exitCode: number | null;
  rawText: string;
}): void {
  if (!isHistoryEnabled(params.workspaceRoot)) return;

  const dir = getProjectHistoryDir(params.workspaceRoot);
  fs.mkdirSync(dir, { recursive: true });

  let clean = redactTranscriptSecrets(stripAnsiAndControl(params.rawText));
  let buf = Buffer.from(clean, 'utf8');
  if (buf.length > MAX_TRANSCRIPT_BYTES) {
    // Keep the most recent tail within cap
    clean = '[... Truncated older output to enforce 256 KiB cap ...]\n' + buf.subarray(buf.length - (MAX_TRANSCRIPT_BYTES - 128)).toString('utf8');
    buf = Buffer.from(clean, 'utf8');
  }

  fs.writeFileSync(path.join(dir, `${params.sessionId}.txt`), buf);

  const existing = readIndex(dir).filter((s) => s.sessionId !== params.sessionId);
  existing.unshift({
    sessionId: params.sessionId,
    cli: params.cli,
    workspaceRoot: params.workspaceRoot,
    startedAt: params.startedAt,
    endedAt: params.endedAt,
    exitCode: params.exitCode,
    bytes: buf.length,
  });
  writeIndexAndPrune(dir, existing);
}

export function getProjectContext(workspaceRoot: string, guard: WorkspaceGuard): ProjectContextData {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const agentsPath = path.join(root, 'AGENTS.md');
  const legacyCtxPath = path.join(root, '.aiclistudio', 'context.md');
  const activePath = fs.existsSync(agentsPath) ? agentsPath : fs.existsSync(legacyCtxPath) ? legacyCtxPath : agentsPath;
  const exists = fs.existsSync(activePath);
  const content = exists ? fs.readFileSync(activePath, 'utf8') : DEFAULT_CONTEXT_MD;
  const updatedAt = exists ? fs.statSync(activePath).mtime.toISOString() : null;

  const dir = getProjectHistoryDir(root);
  const history = readIndex(dir);

  return {
    exists,
    content,
    updatedAt,
    historyEnabled: isHistoryEnabled(root),
    history,
  };
}

export function saveProjectContext(workspaceRoot: string, guard: WorkspaceGuard, content: string): ProjectContextData {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  if (Buffer.byteLength(content, 'utf8') > MAX_CONTEXT_MD_BYTES) {
    throw new Error('CONTEXT_MD_TOO_LARGE');
  }

  const targetPath = path.join(root, 'AGENTS.md');
  if (fs.existsSync(targetPath)) {
    const fileCheck = guard.resolveInsideWorkspace(root, 'AGENTS.md');
    if (!fileCheck.ok) throw new Error(fileCheck.reason);
    fs.writeFileSync(fileCheck.realPath, content, 'utf8');
  } else {
    fs.writeFileSync(targetPath, content, 'utf8');
  }
  return getProjectContext(root, guard);
}

export function getHistoryTranscript(workspaceRoot: string, guard: WorkspaceGuard, sessionId: string): string | null {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  if (!/^[0-9a-f-]{8,64}$/i.test(sessionId)) throw new Error('INVALID_SESSION_ID');

  const dir = getProjectHistoryDir(check.realPath);
  const filePath = path.join(dir, `${sessionId}.txt`);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

export function deleteHistorySession(workspaceRoot: string, guard: WorkspaceGuard, sessionId: string): boolean {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  if (!/^[0-9a-f-]{8,64}$/i.test(sessionId)) throw new Error('INVALID_SESSION_ID');

  const dir = getProjectHistoryDir(check.realPath);
  const existing = readIndex(dir);
  const next = existing.filter((s) => s.sessionId !== sessionId);
  if (next.length === existing.length) return false;

  const filePath = path.join(dir, `${sessionId}.txt`);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // Ignore
    }
  }
  writeIndexAndPrune(dir, next);
  return true;
}

export function deleteAllHistorySessions(workspaceRoot: string, guard: WorkspaceGuard): number {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);

  const dir = getProjectHistoryDir(check.realPath);
  const existing = readIndex(dir);
  for (const item of existing) {
    const filePath = path.join(dir, `${item.sessionId}.txt`);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore
      }
    }
  }
  writeIndexAndPrune(dir, []);
  return existing.length;
}
