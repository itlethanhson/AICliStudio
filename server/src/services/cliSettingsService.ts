import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const requireFromHere = createRequire(import.meta.url);
import { promisify } from 'node:util';
import { normalizeWorkspacePath, type CliId } from '@aiclistudio/shared';
import { resolveAgyEntry } from '../adapters/AgyAdapter.js';
import { resolveClaudeEntry } from '../adapters/ClaudeAdapter.js';
import { resolveCodexEntry } from '../adapters/CodexAdapter.js';
import { buildWhitelistedPtyEnv } from '../adapters/envBuilder.js';
import { CONFIG_FILE, loadConfig } from '../config/config.js';
import { logger } from '../logger/logger.js';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';
import { redactTranscriptSecrets } from './persistentContextService.js';
import { readImportedConversationMeta, getAntigravityBaseDir } from './conversationPortabilityService.js';
import { saveHandoffFile } from './sharedContextService.js';

const execFileAsync = promisify(execFile);

export function maskSecret(raw: string | undefined): string {
  if (!raw || !raw.trim()) return '';
  const s = raw.trim();
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export interface ClaudeSettingsView {
  path: string;
  exists: boolean;
  baseUrl: string;
  authTokenMasked: string;
  apiKeyMasked: string;
  model: string;
}

export interface CodexSettingsView {
  path: string;
  exists: boolean;
  model: string;
  modelProvider: string;
  providerBaseUrl: string;
  providerEnvKey: string;
  envPassthrough: string[];
}

export interface AgyQuotaItem {
  label: string;
  remainingPct: number;
  resetAt: string | null;
}

export interface AgyAccountStatus {
  installed: boolean;
  loggedIn: boolean;
  usageLines: string[];
  quotas: AgyQuotaItem[];
  error?: string;
}

export interface AgyModelItem {
  id: string;
  label: string;
}

export interface AgyConversationItem {
  id: string;
  size: string;
  modified: string;
  status: string;
  title: string;
  pinned?: boolean;
  workspace?: string;
  workspacePaths?: string[];
}

function getClaudeSettingsPath(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
}

function getCodexConfigPath(): string {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
}

export function getCliSettingsView(): { claude: ClaudeSettingsView; codex: CodexSettingsView } {
  const claudePath = getClaudeSettingsPath();
  let claudeJson: Record<string, unknown> = {};
  const claudeExists = fs.existsSync(claudePath);
  if (claudeExists) {
    try {
      claudeJson = JSON.parse(fs.readFileSync(claudePath, 'utf8')) as Record<string, unknown>;
    } catch {
      claudeJson = {};
    }
  }
  const claudeEnv = (claudeJson.env && typeof claudeJson.env === 'object' ? claudeJson.env : {}) as Record<string, string>;

  const codexPath = getCodexConfigPath();
  const codexExists = fs.existsSync(codexPath);
  let codexModel = '';
  let codexProvider = '';
  let providerBaseUrl = '';
  let providerEnvKey = '';

  if (codexExists) {
    const raw = fs.readFileSync(codexPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let currentSection = '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        currentSection = trimmed.slice(1, -1).trim();
        continue;
      }
      const m = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*["']([^"']*)["']/);
      if (!m) continue;
      const [, k, v] = m;
      if (currentSection === '') {
        if (k === 'model') codexModel = v;
        if (k === 'model_provider') codexProvider = v;
      } else if (codexProvider && currentSection === `model_providers.${codexProvider}`) {
        if (k === 'base_url') providerBaseUrl = v;
        if (k === 'env_key') providerEnvKey = v;
      }
    }
  }

  const appCfg = loadConfig();

  return {
    claude: {
      path: claudePath,
      exists: claudeExists,
      baseUrl: claudeEnv.ANTHROPIC_BASE_URL || '',
      authTokenMasked: maskSecret(claudeEnv.ANTHROPIC_AUTH_TOKEN),
      apiKeyMasked: maskSecret(claudeEnv.ANTHROPIC_API_KEY),
      model: typeof claudeJson.model === 'string' ? claudeJson.model : '',
    },
    codex: {
      path: codexPath,
      exists: codexExists,
      model: codexModel,
      modelProvider: codexProvider,
      providerBaseUrl,
      providerEnvKey,
      envPassthrough: appCfg.envPassthrough,
    },
  };
}

export function saveClaudeSettings(patch: {
  baseUrl?: string;
  authToken?: string;
  apiKey?: string;
  model?: string;
}): ClaudeSettingsView {
  const claudePath = getClaudeSettingsPath();
  fs.mkdirSync(path.dirname(claudePath), { recursive: true });
  let json: Record<string, unknown> = {};
  if (fs.existsSync(claudePath)) {
    try {
      json = JSON.parse(fs.readFileSync(claudePath, 'utf8')) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  const env = (json.env && typeof json.env === 'object' ? { ...(json.env as Record<string, string>) } : {}) as Record<string, string>;

  if (patch.baseUrl !== undefined) {
    if (patch.baseUrl.trim()) env.ANTHROPIC_BASE_URL = patch.baseUrl.trim();
    else delete env.ANTHROPIC_BASE_URL;
  }
  if (patch.authToken !== undefined && patch.authToken.trim() && !patch.authToken.includes('••••')) {
    env.ANTHROPIC_AUTH_TOKEN = patch.authToken.trim();
  }
  if (patch.apiKey !== undefined && patch.apiKey.trim() && !patch.apiKey.includes('••••')) {
    env.ANTHROPIC_API_KEY = patch.apiKey.trim();
  }
  json.env = env;

  if (patch.model !== undefined) {
    if (patch.model.trim()) json.model = patch.model.trim();
    else delete json.model;
  }

  fs.writeFileSync(claudePath, JSON.stringify(json, null, 2), 'utf8');
  return getCliSettingsView().claude;
}

function upsertTomlKeyInSection(lines: string[], targetSection: string, key: string, value: string): string[] {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const newLine = `${key} = "${escaped}"`;
  let currentSection = '';
  let targetSectionStart = -1;
  let targetSectionEnd = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (currentSection === targetSection && targetSectionStart !== -1) {
        targetSectionEnd = i;
        break;
      }
      currentSection = trimmed.slice(1, -1).trim();
      if (currentSection === targetSection) {
        targetSectionStart = i;
      }
      continue;
    }
    if (currentSection === targetSection && new RegExp(`^${key}\\s*=`).test(trimmed)) {
      const next = [...lines];
      next[i] = newLine;
      return next;
    }
  }

  if (targetSection === '') {
    const firstSec = lines.findIndex((l) => l.trim().startsWith('['));
    const insertAt = firstSec === -1 ? lines.length : firstSec;
    const next = [...lines];
    next.splice(insertAt, 0, newLine);
    return next;
  }

  if (targetSectionStart !== -1) {
    const next = [...lines];
    next.splice(targetSectionEnd, 0, newLine);
    return next;
  }

  return [...lines, '', `[${targetSection}]`, newLine];
}

export function saveCodexSettings(patch: {
  model?: string;
  modelProvider?: string;
  providerBaseUrl?: string;
  envPassthrough?: string[];
}): CodexSettingsView {
  const codexPath = getCodexConfigPath();
  fs.mkdirSync(path.dirname(codexPath), { recursive: true });
  let lines = fs.existsSync(codexPath) ? fs.readFileSync(codexPath, 'utf8').split(/\r?\n/) : [];

  if (patch.model !== undefined && patch.model.trim()) {
    lines = upsertTomlKeyInSection(lines, '', 'model', patch.model.trim());
  }
  if (patch.modelProvider !== undefined && patch.modelProvider.trim()) {
    lines = upsertTomlKeyInSection(lines, '', 'model_provider', patch.modelProvider.trim());
  }
  if (patch.providerBaseUrl !== undefined && patch.providerBaseUrl.trim()) {
    const view = getCliSettingsView().codex;
    const prov = patch.modelProvider?.trim() || view.modelProvider;
    if (prov) {
      lines = upsertTomlKeyInSection(lines, `model_providers.${prov}`, 'base_url', patch.providerBaseUrl.trim());
    }
  }

  if (patch.model !== undefined || patch.modelProvider !== undefined || patch.providerBaseUrl !== undefined) {
    fs.writeFileSync(codexPath, lines.join('\n'), 'utf8');
  }

  if (Array.isArray(patch.envPassthrough)) {
    const cfg = loadConfig();
    cfg.envPassthrough = patch.envPassthrough.map((s) => s.trim()).filter(Boolean);
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  }

  return getCliSettingsView().codex;
}

export function parseAgyUsageLines(lines: string[]): AgyQuotaItem[] {
  const quotas: AgyQuotaItem[] = [];
  for (const line of lines) {
    const m = line.match(/^(.+?)\t(\d+)%\s*(?:\t(\S+))?$/);
    if (m) {
      quotas.push({
        label: m[1].replace(/\t+/g, ' · ').trim(),
        remainingPct: Math.min(100, Math.max(0, Number.parseInt(m[2], 10))),
        resetAt: m[3] || null,
      });
    } else {
      const pctMatch = line.match(/^(.*?)\s+(\d+)%\s*(\S*)$/);
      if (pctMatch) {
        quotas.push({
          label: pctMatch[1].trim(),
          remainingPct: Math.min(100, Math.max(0, Number.parseInt(pctMatch[2], 10))),
          resetAt: pctMatch[3] || null,
        });
      }
    }
  }
  return quotas;
}

const AGY_ACCOUNT_TTL_MS = 60_000;
const AGY_MODELS_TTL_MS = 5 * 60_000;
let agyAccountCache: { at: number; value: AgyAccountStatus } | null = null;
let agyAccountInflight: Promise<AgyAccountStatus> | null = null;
let agyModelsCache: { at: number; value: AgyModelItem[] } | null = null;
let agyModelsInflight: Promise<AgyModelItem[]> | null = null;

export function clearAgyCliCaches(): void {
  agyAccountCache = null;
  agyModelsCache = null;
}

export async function getAgyAccountStatus(forceRefresh = false): Promise<AgyAccountStatus> {
  const now = Date.now();
  if (!forceRefresh && agyAccountCache && now - agyAccountCache.at < AGY_ACCOUNT_TTL_MS) {
    return agyAccountCache.value;
  }
  if (agyAccountInflight) return agyAccountInflight;

  agyAccountInflight = (async (): Promise<AgyAccountStatus> => {
    const exe = resolveAgyEntry();
    if (!exe) {
      return { installed: false, loggedIn: false, usageLines: [], quotas: [], error: 'agy.exe not found' };
    }
    try {
      const { stdout } = await execFileAsync(exe, ['usage'], { timeout: 10000, windowsHide: true });
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const loggedIn = lines.length > 0 && !lines.some((l) => /not logged in|login|authenticate/i.test(l));
      const res: AgyAccountStatus = { installed: true, loggedIn, usageLines: lines, quotas: parseAgyUsageLines(lines) };
      agyAccountCache = { at: Date.now(), value: res };
      return res;
    } catch (err) {
      return {
        installed: true,
        loggedIn: false,
        usageLines: [],
        quotas: [],
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      agyAccountInflight = null;
    }
  })();

  return agyAccountInflight;
}

export async function listAgyModels(forceRefresh = false): Promise<AgyModelItem[]> {
  const now = Date.now();
  if (!forceRefresh && agyModelsCache && now - agyModelsCache.at < AGY_MODELS_TTL_MS) {
    return agyModelsCache.value;
  }
  if (agyModelsInflight) return agyModelsInflight;

  agyModelsInflight = (async (): Promise<AgyModelItem[]> => {
    const exe = resolveAgyEntry();
    if (!exe) return [];
    try {
      const { stdout } = await execFileAsync(exe, ['models'], { timeout: 8000, windowsHide: true });
      const models: AgyModelItem[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || /^fetching/i.test(trimmed)) continue;
        const parts = trimmed.split('\t');
        if (parts.length >= 2) {
          models.push({ id: parts[0].trim(), label: parts.slice(1).join(' ').trim() });
        } else {
          models.push({ id: trimmed, label: trimmed });
        }
      }
      agyModelsCache = { at: Date.now(), value: models };
      return models;
    } catch {
      return agyModelsCache?.value ?? [];
    } finally {
      agyModelsInflight = null;
    }
  })();

  return agyModelsInflight;
}

function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDateMinute(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function extractBrainTitle(brainDir: string, id: string): string {
  for (const name of ['task.md', 'implementation_plan.md', 'walkthrough.md']) {
    const filePath = path.join(brainDir, id, name);
    try {
      if (!fs.existsSync(filePath)) continue;
      const head = fs.readFileSync(filePath, 'utf8').slice(0, 512);
      const heading = head.match(/^#\s+(.+)$/m);
      if (heading?.[1]?.trim()) {
        return `IDE · ${heading[1].trim().slice(0, 48)}`;
      }
    } catch {
      // ignore unreadable brain file
    }
  }
  return `IDE · ${id.slice(0, 8)}`;
}

interface IdeSummaryEntry {
  title: string;
  hasExplicitTitle: boolean;
  modified?: string;
  workspace?: string;
  workspacePaths?: string[];
  stepCount?: number;
}

function formatDbTimestamp(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Normalize SQLite datetime like "2026-12-03 06:03:06.865111+00:00" -> ISO
  const isoLike = s.includes('T') ? s : s.replace(' ', 'T');
  const parsed = Date.parse(isoLike);
  if (!Number.isNaN(parsed)) {
    return formatDateMinute(new Date(parsed));
  }
  return s.slice(0, 16).replace('T', ' ');
}

function readIdeSummaryMap(baseDir: string): Map<string, IdeSummaryEntry> {
  const map = new Map<string, IdeSummaryEntry>();
  const dbPath = path.join(baseDir, 'conversation_summaries.db');
  const brainDir = path.join(baseDir, 'brain');
  if (!fs.existsSync(dbPath)) return map;
  let db: { prepare: (sql: string) => { all: () => unknown[] }; close: () => void } | null = null;
  try {
    const sqlite = requireFromHere('node:sqlite') as {
      DatabaseSync: new (
        path: string,
        opts?: { readOnly?: boolean }
      ) => { prepare: (sql: string) => { all: () => unknown[] }; close: () => void };
    };
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris FROM conversation_summaries"
      )
      .all() as Array<{
      conversation_id: string;
      title: string;
      preview: string;
      step_count: number;
      last_modified_time: string;
      workspace_uris: string;
    }>;
    for (const row of rows) {
      const id = String(row.conversation_id || '').toLowerCase();
      if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
      const explicitTitle = (row.title || '').trim();
      const previewTitle = (row.preview || '').trim();
      const rawTitle = explicitTitle || previewTitle || extractBrainTitle(brainDir, id);

      let workspace = '';
      const workspacePaths: string[] = [];
      try {
        const uris = JSON.parse(row.workspace_uris || '[]') as string[];
        for (const uri of uris) {
          if (typeof uri !== 'string' || !uri.trim()) continue;
          const norm = normalizeWorkspacePath(uri);
          if (norm && !workspacePaths.includes(norm)) {
            workspacePaths.push(norm);
          }
        }
        if (workspacePaths[0]) {
          workspace = workspacePaths[0].split('/').filter(Boolean).pop() || '';
        }
      } catch {
        // ignore invalid workspace_uris
      }
      const mod = formatDbTimestamp(row.last_modified_time);
      map.set(id, {
        title: rawTitle,
        hasExplicitTitle: Boolean(explicitTitle),
        modified: mod || undefined,
        workspace,
        workspacePaths: workspacePaths.length > 0 ? workspacePaths : undefined,
        stepCount: typeof row.step_count === 'number' ? row.step_count : undefined,
      });
    }
  } catch {
    // Fallback gracefully if SQLite file is locked or unavailable
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
  return map;
}

function readProtoVarint(buf: Buffer, pos: number): [number, number] {
  let val = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = BigInt(buf[pos++]);
    val |= (b & 0x7fn) << shift;
    if (!(b & 0x80n)) break;
    shift += 7n;
  }
  return [Number(val), pos];
}

function walkProtoFields(
  buf: Buffer,
  onField: (field: number, wireType: number, value: number | Buffer) => void
): void {
  let p = 0;
  while (p < buf.length) {
    const [tag, p1] = readProtoVarint(buf, p);
    p = p1;
    const field = tag >> 3;
    const wt = tag & 7;
    if (wt === 0) {
      const [v, p2] = readProtoVarint(buf, p);
      p = p2;
      onField(field, wt, v);
    } else if (wt === 2) {
      const [l, p2] = readProtoVarint(buf, p);
      if (l < 0 || p2 + l > buf.length) break;
      const slice = buf.subarray(p2, p2 + l);
      p = p2 + l;
      onField(field, wt, slice);
    } else if (wt === 1) {
      p += 8;
    } else if (wt === 5) {
      p += 4;
    } else {
      break;
    }
  }
}

function readPinnedConversationIds(baseDir: string): Set<string> {
  const pinned = new Set<string>();
  const hubPath = path.join(baseDir, 'agyhub_summaries_proto.pb');
  if (!fs.existsSync(hubPath)) return pinned;
  try {
    const hub = fs.readFileSync(hubPath);
    let pos = 0;
    while (pos < hub.length) {
      if (hub[pos] !== 0x0a) break;
      const [len, p1] = readProtoVarint(hub, pos + 1);
      if (len < 0 || p1 + len > hub.length) break;
      const rec = hub.subarray(p1, p1 + len);
      pos = p1 + len;

      let id = '';
      let isPinned = false;
      walkProtoFields(rec, (f, wt, val) => {
        if (f === 1 && wt === 2 && Buffer.isBuffer(val)) {
          id = val.toString('utf8');
        } else if (f === 2 && wt === 2 && Buffer.isBuffer(val)) {
          walkProtoFields(val, (sf, swt, sval) => {
            if (sf === 17 && swt === 2 && Buffer.isBuffer(sval)) {
              walkProtoFields(sval, (tf, twt, tval) => {
                if (tf === 25 && twt === 0 && tval === 1) isPinned = true;
              });
            }
          });
        }
      });
      if (isPinned && id) {
        pinned.add(id.toLowerCase());
      }
    }
  } catch {
    // Ignore unreadable proto hub file
  }
  return pinned;
}

function readIdeConversations(
  baseDir: string,
  existingIds: Set<string>,
  summaryMap: Map<string, IdeSummaryEntry>,
  pinnedIds: Set<string>
): AgyConversationItem[] {
  const convDir = path.join(baseDir, 'conversations');
  const brainDir = path.join(baseDir, 'brain');
  const items: AgyConversationItem[] = [];
  const added = new Set<string>(existingIds);

  // 1. Add all conversations present in conversation_summaries.db
  for (const [idLower, summary] of summaryMap.entries()) {
    if (!/^[0-9a-f-]{36}$/i.test(idLower) || added.has(idLower)) continue;
    added.add(idLower);
    let size = summary.stepCount ? `${summary.stepCount} steps` : 'IDE';
    const pbPath = path.join(convDir, `${idLower}.pb`);
    try {
      if (fs.existsSync(pbPath)) {
        size = formatBytesShort(fs.statSync(pbPath).size);
      }
    } catch {
      // ignore stat error
    }
    items.push({
      id: idLower,
      size,
      modified: summary.modified || '',
      status: 'ide',
      title: summary.title,
      pinned: pinnedIds.has(idLower),
      workspace: summary.workspace || undefined,
      workspacePaths: summary.workspacePaths,
    });
  }

  // 2. Include any remaining .pb files not in conversation_summaries.db
  if (fs.existsSync(convDir)) {
    try {
      for (const dirent of fs.readdirSync(convDir, { withFileTypes: true })) {
        if (!dirent.isFile() || !dirent.name.endsWith('.pb')) continue;
        const id = dirent.name.slice(0, -3);
        const idLower = id.toLowerCase();
        if (!/^[0-9a-f-]{36}$/i.test(id) || added.has(idLower)) continue;
        added.add(idLower);
        try {
          const st = fs.statSync(path.join(convDir, dirent.name));
          items.push({
            id,
            size: formatBytesShort(st.size),
            modified: formatDateMinute(st.mtime),
            status: 'ide',
            title: extractBrainTitle(brainDir, id),
            pinned: pinnedIds.has(idLower),
          });
        } catch {
          // ignore stat error
        }
      }
    } catch {
      // ignore readdir error
    }
  }

  return items;
}

export interface ListAgyConversationsOptions {
  workspace?: string;
  includeAll?: boolean;
  baseDir?: string;
  skipCli?: boolean;
}

export async function listAgyConversations(
  options: ListAgyConversationsOptions = {}
): Promise<AgyConversationItem[]> {
  const base = options.baseDir || getAntigravityBaseDir();
  const exe = options.skipCli ? null : resolveAgyEntry();
  const summaryMap = readIdeSummaryMap(base);
  const pinnedIds = readPinnedConversationIds(base);
  const byId = new Map<string, AgyConversationItem>();

  if (exe) {
    try {
      const { stdout } = await execFileAsync(
        exe,
        ['conversations', 'list', '--limit', '0', '--sort', 'age'],
        { timeout: 8000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
      );
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^([0-9a-f-]{36})\s+(\S+\s+\S+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s+(.*)$/i);
        if (m) {
          const idLower = m[1].toLowerCase();
          const summary = summaryMap.get(idLower);
          const cliModified = m[3];
          const sumModified = summary?.modified || '';
          const modified = sumModified && sumModified > cliModified ? sumModified : cliModified;
          byId.set(idLower, {
            id: idLower,
            size: m[2],
            modified,
            status: m[4],
            title: (summary?.hasExplicitTitle ? summary.title : '') || m[5].trim() || summary?.title || idLower.slice(0, 8),
            pinned: pinnedIds.has(idLower),
            workspace: summary?.workspace || undefined,
            workspacePaths: summary?.workspacePaths,
          });
        }
      }
    } catch {
      // Fallback to IDE directory scan below
    }
  }

  for (const ideItem of readIdeConversations(base, new Set(byId.keys()), summaryMap, pinnedIds)) {
    byId.set(ideItem.id.toLowerCase(), ideItem);
  }

  const importedMap = readImportedConversationMeta();
  for (const [rawId, imp] of Object.entries(importedMap)) {
    const idLower = rawId.toLowerCase();
    const existing = byId.get(idLower);
    if (existing) {
      byId.set(idLower, {
        ...existing,
        title: existing.title || imp.title,
        workspace: existing.workspace || imp.workspace,
        workspacePaths: existing.workspacePaths ?? imp.workspacePaths,
        pinned: Boolean(existing.pinned || imp.pinned),
      });
    } else {
      byId.set(idLower, { ...imp, id: idLower });
    }
  }

  let merged = Array.from(byId.values());

  if (options.workspace && !options.includeAll) {
    const normTarget = normalizeWorkspacePath(options.workspace);
    const targetBase = normTarget.split('/').filter(Boolean).pop() || '';
    if (normTarget) {
      merged = merged.filter((item) => {
        if (item.workspacePaths && item.workspacePaths.length > 0) {
          return item.workspacePaths.includes(normTarget);
        }
        return Boolean(targetBase && (item.workspace || '').toLowerCase() === targetBase.toLowerCase());
      });
    }
  }

  merged.sort((a, b) => {
    const pDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pDiff !== 0) return pDiff;
    return (b.modified || '').localeCompare(a.modified || '');
  });
  return merged;
}

export type AgyHandoffErrorCode =
  | 'AGY_NOT_INSTALLED'
  | 'INVALID_CONVERSATION_ID'
  | 'AGY_CONVERSATION_NOT_FOUND'
  | 'AGY_HANDOFF_TIMEOUT'
  | 'AGY_HANDOFF_FAILED'
  | 'EMPTY_AGY_SUMMARY';

export class AgyHandoffError extends Error {
  readonly code: AgyHandoffErrorCode;
  readonly statusCode: number;

  constructor(code: AgyHandoffErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = 'AgyHandoffError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function classifyAgyHandoffError(err: unknown): AgyHandoffError {
  if (err instanceof AgyHandoffError) return err;

  const obj = (err && typeof err === 'object' ? err : {}) as {
    message?: string;
    stderr?: string;
    stdout?: string;
    code?: string | number;
    killed?: boolean;
  };

  const combined = `${obj.stderr || ''}\n${obj.stdout || ''}\n${obj.message || String(err)}`.toLowerCase();

  if (
    combined.includes('trajectory not found') ||
    combined.includes('conversation not found') ||
    combined.includes('no such conversation')
  ) {
    return new AgyHandoffError(
      'AGY_CONVERSATION_NOT_FOUND',
      'Conversation đã chọn không còn tồn tại hoặc chưa được đồng bộ trong Agy CLI.',
      404
    );
  }

  if (obj.code === 'ETIMEDOUT' || obj.killed || combined.includes('timed out')) {
    return new AgyHandoffError(
      'AGY_HANDOFF_TIMEOUT',
      'Trích xuất ngữ cảnh từ Agy bị quá thời gian chờ.',
      504
    );
  }

  if (combined.includes('auth') || combined.includes('login') || combined.includes('unauthorized')) {
    return new AgyHandoffError(
      'AGY_HANDOFF_FAILED',
      'Agy CLI chưa đăng nhập hoặc phiên xác thực đã hết hạn.',
      401
    );
  }

  return new AgyHandoffError(
    'AGY_HANDOFF_FAILED',
    'Không thể trích xuất biên bản Handoff từ Agy CLI.',
    400
  );
}

function cleanUserRequestTag(raw: string): string {
  const userReqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  if (userReqMatch) return userReqMatch[1].trim();
  return raw.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '').trim();
}

function buildBrainHandoffFallback(conversationId: string): string | null {
  const baseDir = process.env.AICLI_AGY_DIR || getAntigravityBaseDir();
  const brainDir = path.join(baseDir, 'brain', conversationId);
  const pbPath = path.join(baseDir, 'conversations', `${conversationId}.pb`);
  const hasBrain = fs.existsSync(brainDir);
  const hasPb = fs.existsSync(pbPath);
  if (!hasBrain && !hasPb) return null;

  const sections: string[] = [];
  if (hasBrain) {
    try {
      const mdFiles = fs
        .readdirSync(brainDir)
        .filter((f) => f.toLowerCase().endsWith('.md'))
        .slice(0, 5);
      for (const docName of mdFiles) {
        const full = path.join(brainDir, docName);
        try {
          const content = fs.readFileSync(full, 'utf8').trim();
          if (content) {
            sections.push(`### ${docName}\n${content.slice(0, 1500)}`);
          }
        } catch {
          // Ignore unreadable brain artifact
        }
      }
    } catch {
      // Ignore unreadable brain dir
    }

    const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(transcriptPath)) {
      try {
        const lines = fs
          .readFileSync(transcriptPath, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const recentTurns: string[] = [];
        for (const line of lines.slice(-120)) {
          try {
            const parsed = JSON.parse(line) as {
              role?: string;
              source?: string;
              type?: string;
              text?: string;
              content?: string;
              response?: string;
              message?: string;
            };
            const typeUpper = (parsed.type || '').toUpperCase();
            const sourceUpper = (parsed.source || '').toUpperCase();
            const roleLower = (parsed.role || '').toLowerCase();

            const isUser =
              roleLower === 'user' || typeUpper === 'USER_INPUT' || sourceUpper === 'USER_EXPLICIT';
            const isAssistant =
              roleLower === 'assistant' ||
              roleLower === 'model' ||
              typeUpper === 'PLANNER_RESPONSE';

            if (!isUser && !isAssistant) continue;
            const rawText = parsed.response || parsed.text || parsed.content || parsed.message || '';
            if (typeof rawText !== 'string') continue;
            const cleanText = isUser ? cleanUserRequestTag(rawText) : rawText.trim();
            if (!cleanText) continue;

            const label = isUser ? 'User' : 'Assistant';
            recentTurns.push(`- **${label}:** ${cleanText.slice(0, 450)}`);
          } catch {
            // Skip malformed JSONL line
          }
        }
        if (recentTurns.length > 0) {
          sections.push(`### Lịch sử trao đổi gần nhất\n${recentTurns.slice(-10).join('\n')}`);
        }
      } catch {
        // Ignore unreadable transcript
      }
    }
  }

  if (sections.length === 0 && !hasPb) return null;
  if (sections.length === 0 && hasPb) {
    sections.push(
      `Conversation \`${conversationId}\` tồn tại ở dạng Antigravity Desktop/IDE (\`.pb\`) nhưng chưa có file tóm tắt Markdown.`
    );
  }
  const combined = `# Handoff Context (Trích xuất từ Antigravity Brain)\n\n${sections.join('\n\n')}`;
  return redactTranscriptSecrets(combined).slice(0, 6000);
}

export async function exportAgyConversationToHandoff(
  conversationId: string,
  workspaceRoot: string,
  guard: WorkspaceGuard,
  runner?: (exe: string, args: string[], cwd: string) => Promise<{ stdout: string; stderr?: string }>
): Promise<{ exported: boolean; content: string }> {
  const exe = runner ? 'agy' : resolveAgyEntry();
  if (!exe) {
    throw new AgyHandoffError('AGY_NOT_INSTALLED', 'Agy CLI chưa được cài đặt trên máy.', 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(conversationId)) {
    throw new AgyHandoffError('INVALID_CONVERSATION_ID', 'ID conversation không hợp lệ.', 400);
  }

  const prompt =
    'Hãy tổng hợp ngắn gọn biên bản bàn giao từ cuộc hội thoại này (mục tiêu, các file đã sửa, quyết định kỹ thuật, việc còn lại) bằng Markdown để Claude/Codex đọc tiếp.';
  let stdout = '';
  try {
    const res = runner
      ? await runner(exe, ['--conversation', conversationId, '--print', prompt], workspaceRoot)
      : await execFileAsync(exe, ['--conversation', conversationId, '--print', prompt], {
          cwd: workspaceRoot,
          timeout: 60_000,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
        });
    stdout = res.stdout;
  } catch (err) {
    const classified = classifyAgyHandoffError(err);
    if (classified.code === 'AGY_CONVERSATION_NOT_FOUND') {
      const fallback = buildBrainHandoffFallback(conversationId);
      if (fallback) {
        saveHandoffFile(
          workspaceRoot,
          guard,
          `<!-- Exported from Antigravity Brain ${conversationId} -->\n\n${fallback}\n`
        );
        return { exported: true, content: fallback };
      }
    }
    logger.warn('Failed to export Agy conversation for handoff', {
      conversationId,
      code: classified.code,
      detail: redactTranscriptSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300),
    });
    throw classified;
  }

  const clean = stdout.trim();
  if (!clean) {
    throw new AgyHandoffError('EMPTY_AGY_SUMMARY', 'Agy trả về nội dung tóm tắt rỗng.', 400);
  }
  saveHandoffFile(workspaceRoot, guard, `<!-- Exported from Agy conversation ${conversationId} -->\n\n${clean}\n`);
  return { exported: true, content: clean };
}

export interface CliTestResult {
  ok: boolean;
  latencyMs: number;
  output?: string;
  error?: string;
}

function runCommandWithClosedStdin(
  cmd: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const maxBytes = 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${cmd} ${args.join(' ')}`));
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBytes) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBytes) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error((stderr || stdout || `Command exited with code ${code}`).trim()));
      }
    });
  });
}

export interface ProbeModelsResult {
  ok: boolean;
  latencyMs: number;
  models: string[];
  endpointUsed?: string;
  error?: string;
}

export async function probeModelsEndpoint(options: {
  baseUrl: string;
  apiKey?: string;
  authHeader?: 'bearer' | 'x-api-key' | 'none';
}): Promise<ProbeModelsResult> {
  const cleanBase = (options.baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
    return { ok: false, latencyMs: 0, models: [], error: 'Base URL không hợp lệ (cần http:// hoặc https://)' };
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  const key = options.apiKey?.trim();
  if (key && options.authHeader !== 'none') {
    if (options.authHeader === 'x-api-key') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers['Authorization'] = `Bearer ${key}`;
    }
  }

  const candidates = cleanBase.endsWith('/v1')
    ? [`${cleanBase}/models`]
    : [`${cleanBase}/models`, `${cleanBase}/v1/models`, `${cleanBase}/api/tags`];

  const t0 = performance.now();
  let lastError = 'Không thể kết nối tới endpoint';

  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(5000),
      });
      const latencyMs = Math.round(performance.now() - t0);
      if (!res.ok) {
        lastError = `HTTP ${res.status} (${url})`;
        if (res.status === 401 || res.status === 403) {
          return { ok: false, latencyMs, models: [], endpointUsed: url, error: `Xác thực thất bại: ${lastError}` };
        }
        continue;
      }
      const json = (await res.json()) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
      const models = Array.from(
        new Set(rawList.map((m) => (m?.id || m?.name || '').trim()).filter(Boolean))
      );
      return { ok: true, latencyMs, models, endpointUsed: url };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    latencyMs: Math.round(performance.now() - t0),
    models: [],
    error: redactTranscriptSecrets(lastError).slice(0, 240),
  };
}

export async function testCliConnection(
  cli: CliId,
  model?: string,
  options?: {
    mode?: 'fast' | 'deep';
    baseUrl?: string;
    apiKey?: string;
    authHeader?: 'bearer' | 'x-api-key' | 'none';
    customCommand?: string;
    customTestArgs?: string[];
  }
): Promise<CliTestResult> {
  if (options?.mode === 'fast') {
    const view = getCliSettingsView();
    const targetUrl =
      options.baseUrl?.trim() ||
      (cli === 'claude'
        ? view.claude.baseUrl || 'https://api.anthropic.com'
        : cli === 'codex'
          ? view.codex.providerBaseUrl || 'https://api.openai.com/v1'
          : '');
    if (targetUrl) {
      const probe = await probeModelsEndpoint({
        baseUrl: targetUrl,
        apiKey: options.apiKey,
        authHeader: options.authHeader ?? (cli === 'claude' ? 'x-api-key' : 'bearer'),
      });
      return {
        ok: probe.ok,
        latencyMs: probe.latencyMs,
        output: probe.ok
          ? `Ping OK (${probe.models.length} models): ${probe.models.slice(0, 6).join(', ')}`
          : undefined,
        error: probe.error,
      };
    }
  }

  const cfg = loadConfig();
  const codexEnvKey = getCliSettingsView().codex.providerEnvKey;
  const extraKeys = ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];
  if (codexEnvKey && /^[A-Za-z_][A-Za-z0-9_]*$/.test(codexEnvKey)) {
    extraKeys.push(codexEnvKey);
  }
  const env = buildWhitelistedPtyEnv(cfg, extraKeys);
  const t0 = performance.now();

  let cmd = '';
  let args: string[] = [];

  if (cli === 'claude') {
    const resolved = resolveClaudeEntry();
    if (!resolved) return { ok: false, latencyMs: 0, error: 'Claude CLI chưa được cài đặt' };
    const baseArgs = ['-p', 'Reply with just OK', '--output-format', 'text', '--no-session-persistence'];
    if (model?.trim()) baseArgs.push('--model', model.trim());
    if (resolved.mode === 'exe') {
      cmd = resolved.targetPath;
      args = baseArgs;
    } else {
      cmd = 'powershell.exe';
      args = ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, ...baseArgs];
    }
  } else if (cli === 'codex') {
    const resolved = resolveCodexEntry();
    if (!resolved) return { ok: false, latencyMs: 0, error: 'Codex CLI chưa được cài đặt' };
    const baseArgs = ['exec', '--skip-git-repo-check'];
    if (model?.trim()) baseArgs.push('--model', model.trim());
    baseArgs.push('Reply with just OK');
    if (resolved.mode === 'node-js') {
      cmd = process.execPath;
      args = [resolved.targetPath, ...baseArgs];
    } else {
      cmd = 'powershell.exe';
      args = ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, ...baseArgs];
    }
  } else if (cli === 'agy') {
    const exe = resolveAgyEntry();
    if (!exe) return { ok: false, latencyMs: 0, error: 'Agy CLI chưa được cài đặt' };
    cmd = exe;
    args = [];
    if (model?.trim()) args.push('--model', model.trim());
    args.push('--print', 'Reply with just OK');
  } else if (options?.customCommand) {
    cmd = options.customCommand;
    args = options.customTestArgs && options.customTestArgs.length > 0 ? options.customTestArgs : ['--version'];
  } else {
    return { ok: false, latencyMs: 0, error: `CLI "${cli}" không hỗ trợ test trực tiếp` };
  }

  try {
    const { stdout, stderr } = await runCommandWithClosedStdin(cmd, args, env, 25_000);
    const latencyMs = Math.round(performance.now() - t0);
    const out = redactTranscriptSecrets((stdout || stderr || 'OK').trim()).slice(0, 240);
    return { ok: true, latencyMs, output: out };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      latencyMs,
      error: redactTranscriptSecrets(rawMsg).slice(0, 300),
    };
  }
}
