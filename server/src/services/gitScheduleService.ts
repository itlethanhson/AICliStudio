import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type GitScheduleMode = 'confirm' | 'auto';
export type GitScheduleActionKind = 'pull' | 'push';
export type DayOfWeekKey = '0' | '1' | '2' | '3' | '4' | '5' | '6';

export interface GitDaySchedule {
  enabled: boolean;
  pullEnabled: boolean;
  pullTime: string;
  pushEnabled: boolean;
  pushTime: string;
}

export interface GitScheduleRunLog {
  id: string;
  at: string;
  kind: GitScheduleActionKind;
  ok: boolean;
  message: string;
  branch?: string;
}

export interface WorkspaceGitScheduleConfig {
  workspacePath: string;
  enabled: boolean;
  mode: GitScheduleMode;
  commitMessage: string;
  days: Record<DayOfWeekKey, GitDaySchedule>;
  lastRunBySlot: Record<string, string>;
  snoozedUntilBySlot: Record<string, number>;
  history: GitScheduleRunLog[];
}

export interface GitDueAction {
  kind: GitScheduleActionKind;
  slotKey: string;
  scheduledTime: string;
  dateKey: string;
}

export interface GitScheduleStatusView {
  config: WorkspaceGitScheduleConfig;
  gitConnected: boolean;
  branch: string | null;
  remoteUrl: string | null;
  changedFiles: string[];
  dueAction: GitDueAction | null;
}

function getDefaultScheduleFile(): string {
  const dataDir = process.env.AICLI_DATA_DIR || path.join(os.homedir(), '.aiclistudio');
  return path.join(dataDir, 'git_schedules.json');
}

export function createDefaultWorkspaceSchedule(workspacePath: string): WorkspaceGitScheduleConfig {
  const weekday = (): GitDaySchedule => ({
    enabled: true,
    pullEnabled: true,
    pullTime: '08:15',
    pushEnabled: true,
    pushTime: '16:30',
  });
  return {
    workspacePath,
    enabled: false,
    mode: 'confirm',
    commitMessage: 'chore: auto sync {date} {time}',
    days: {
      '0': { enabled: false, pullEnabled: false, pullTime: '08:15', pushEnabled: false, pushTime: '16:30' },
      '1': weekday(),
      '2': weekday(),
      '3': weekday(),
      '4': weekday(),
      '5': weekday(),
      '6': { enabled: true, pullEnabled: false, pullTime: '08:15', pushEnabled: true, pushTime: '11:30' },
    },
    lastRunBySlot: {},
    snoozedUntilBySlot: {},
    history: [],
  };
}

function normalizeWorkspaceKey(workspacePath: string): string {
  return path.resolve(workspacePath).replace(/\\/g, '/').toLowerCase();
}

function loadStore(filePath = getDefaultScheduleFile()): Record<string, WorkspaceGitScheduleConfig> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, WorkspaceGitScheduleConfig>;
  } catch {
    return {};
  }
}

function saveStore(store: Record<string, WorkspaceGitScheduleConfig>, filePath = getDefaultScheduleFile()): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function getWorkspaceGitSchedule(
  workspacePath: string,
  filePath = getDefaultScheduleFile()
): WorkspaceGitScheduleConfig {
  const key = normalizeWorkspaceKey(workspacePath);
  const store = loadStore(filePath);
  const existing = store[key];
  if (!existing) return createDefaultWorkspaceSchedule(workspacePath);
  const def = createDefaultWorkspaceSchedule(workspacePath);
  return {
    ...def,
    ...existing,
    workspacePath,
    days: { ...def.days, ...(existing.days || {}) },
    lastRunBySlot: existing.lastRunBySlot || {},
    snoozedUntilBySlot: existing.snoozedUntilBySlot || {},
    history: Array.isArray(existing.history) ? existing.history : [],
  };
}

export function saveWorkspaceGitSchedule(
  workspacePath: string,
  patch: Partial<Pick<WorkspaceGitScheduleConfig, 'enabled' | 'mode' | 'commitMessage' | 'days'>>,
  filePath = getDefaultScheduleFile()
): WorkspaceGitScheduleConfig {
  const key = normalizeWorkspaceKey(workspacePath);
  const store = loadStore(filePath);
  const cur = getWorkspaceGitSchedule(workspacePath, filePath);
  const next: WorkspaceGitScheduleConfig = {
    ...cur,
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    mode: patch.mode === 'auto' || patch.mode === 'confirm' ? patch.mode : cur.mode,
    commitMessage:
      typeof patch.commitMessage === 'string' && patch.commitMessage.trim()
        ? patch.commitMessage.trim().slice(0, 200)
        : cur.commitMessage,
    days: patch.days ? { ...cur.days, ...patch.days } : cur.days,
  };
  store[key] = next;
  saveStore(store, filePath);
  return next;
}

async function runGit(cwd: string, args: string[], timeout = 25_000): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, { cwd, timeout, windowsHide: true });
}

export async function inspectGitWorkspaceConnection(workspacePath: string): Promise<{
  gitConnected: boolean;
  branch: string | null;
  remoteUrl: string | null;
  changedFiles: string[];
}> {
  if (!fs.existsSync(path.join(workspacePath, '.git'))) {
    return { gitConnected: false, branch: null, remoteUrl: null, changedFiles: [] };
  }
  let branch: string | null = null;
  let remoteUrl: string | null = null;
  let changedFiles: string[] = [];
  try {
    const b = await runGit(workspacePath, ['rev-parse', '--abbrev-ref', 'HEAD'], 5000);
    branch = b.stdout.trim() || null;
  } catch {
    try {
      const sym = await runGit(workspacePath, ['symbolic-ref', '--short', 'HEAD'], 5000);
      branch = sym.stdout.trim() || null;
    } catch {
      branch = null;
    }
  }
  try {
    const r = await runGit(workspacePath, ['remote', 'get-url', 'origin'], 5000);
    remoteUrl = r.stdout.trim() || null;
  } catch {
    remoteUrl = null;
  }
  try {
    const s = await runGit(workspacePath, ['status', '-s'], 5000);
    changedFiles = s.stdout
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .slice(0, 60);
  } catch {
    changedFiles = [];
  }
  return {
    gitConnected: Boolean(remoteUrl),
    branch,
    remoteUrl,
    changedFiles,
  };
}

function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toHHMM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function computeDueAction(
  config: WorkspaceGitScheduleConfig,
  gitConnected: boolean,
  now = new Date()
): GitDueAction | null {
  if (!config.enabled || !gitConnected) return null;
  const dayKey = String(now.getDay()) as DayOfWeekKey;
  const dayCfg = config.days[dayKey];
  if (!dayCfg || !dayCfg.enabled) return null;

  const dateKey = toLocalDateKey(now);
  const nowHHMM = toHHMM(now);
  const nowMs = now.getTime();

  const candidates: Array<{ kind: GitScheduleActionKind; enabled: boolean; time: string }> = [
    { kind: 'pull', enabled: dayCfg.pullEnabled, time: dayCfg.pullTime },
    { kind: 'push', enabled: dayCfg.pushEnabled, time: dayCfg.pushTime },
  ];

  for (const c of candidates) {
    if (!c.enabled || !/^\d{2}:\d{2}$/.test(c.time)) continue;
    if (nowHHMM < c.time) continue;
    const slotKey = `${dateKey}_${c.kind}`;
    if (config.lastRunBySlot[slotKey]) continue;
    const snoozeUntil = config.snoozedUntilBySlot[slotKey] || 0;
    if (snoozeUntil > nowMs) continue;
    return {
      kind: c.kind,
      slotKey,
      scheduledTime: c.time,
      dateKey,
    };
  }
  return null;
}

export async function getGitScheduleStatus(
  workspacePath: string,
  options?: { filePath?: string; now?: Date; dueOnly?: boolean }
): Promise<GitScheduleStatusView> {
  const config = getWorkspaceGitSchedule(workspacePath, options?.filePath);
  // The page asks every 30 seconds. Do not start Git when the clock already says nothing is due.
  if (options?.dueOnly && !computeDueAction(config, true, options.now ?? new Date())) {
    return { config, gitConnected: false, branch: null, remoteUrl: null, changedFiles: [], dueAction: null };
  }
  const conn = await inspectGitWorkspaceConnection(workspacePath);
  const dueAction = computeDueAction(config, conn.gitConnected, options?.now ?? new Date());
  return {
    config,
    ...conn,
    dueAction,
  };
}

export function dismissGitScheduleSlot(
  workspacePath: string,
  slotKey: string,
  snoozeMinutes?: number,
  filePath = getDefaultScheduleFile(),
  nowMs = Date.now()
): WorkspaceGitScheduleConfig {
  const key = normalizeWorkspaceKey(workspacePath);
  const store = loadStore(filePath);
  const cur = getWorkspaceGitSchedule(workspacePath, filePath);
  if (snoozeMinutes && snoozeMinutes > 0) {
    cur.snoozedUntilBySlot[slotKey] = nowMs + snoozeMinutes * 60_000;
  } else {
    cur.lastRunBySlot[slotKey] = new Date(nowMs).toISOString();
  }
  store[key] = cur;
  saveStore(store, filePath);
  return cur;
}

export async function executeGitScheduleAction(
  workspacePath: string,
  kind: GitScheduleActionKind,
  options?: { commitMessage?: string; slotKey?: string; filePath?: string; now?: Date }
): Promise<{ ok: boolean; message: string; config: WorkspaceGitScheduleConfig }> {
  const filePath = options?.filePath ?? getDefaultScheduleFile();
  const key = normalizeWorkspaceKey(workspacePath);
  const store = loadStore(filePath);
  const cur = getWorkspaceGitSchedule(workspacePath, filePath);
  const now = options?.now ?? new Date();
  const slotKey = options?.slotKey || `${toLocalDateKey(now)}_${kind}`;

  const conn = await inspectGitWorkspaceConnection(workspacePath);
  if (!conn.gitConnected || !conn.branch) {
    return {
      ok: false,
      message: 'Workspace chưa kết nối Git hoặc chưa có remote origin.',
      config: cur,
    };
  }

  let ok = true;
  let message = '';

  try {
    if (kind === 'pull') {
      const { stdout, stderr } = await runGit(workspacePath, ['pull', '--rebase', 'origin', conn.branch], 45_000);
      message = (stdout || stderr || 'Pull thành công.').trim();
    } else {
      const statusRes = await runGit(workspacePath, ['status', '--porcelain'], 10_000);
      if (statusRes.stdout.trim()) {
        await runGit(workspacePath, ['add', '-A'], 15_000);
        const tpl = (options?.commitMessage || cur.commitMessage || 'chore: auto sync {date} {time}').trim();
        const msg = tpl
          .replace(/\{date\}/g, toLocalDateKey(now))
          .replace(/\{time\}/g, toHHMM(now));
        await runGit(workspacePath, ['commit', '-m', msg], 20_000);
      }
      const { stdout, stderr } = await runGit(workspacePath, ['push', '-u', 'origin', conn.branch], 60_000);
      message = (stdout || stderr || `Đã push nhánh ${conn.branch} lên origin.`).trim();
    }
  } catch (err) {
    ok = false;
    const obj = err as { stderr?: string; stdout?: string; message?: string };
    message = (obj.stderr || obj.stdout || obj.message || 'Lỗi thực thi lệnh Git').trim();
  }

  cur.lastRunBySlot[slotKey] = now.toISOString();
  delete cur.snoozedUntilBySlot[slotKey];
  cur.history = [
    {
      id: `${now.getTime()}-${kind}`,
      at: now.toISOString(),
      kind,
      ok,
      message: message.slice(0, 300),
      branch: conn.branch,
    },
    ...cur.history,
  ].slice(0, 30);

  store[key] = cur;
  saveStore(store, filePath);

  return { ok, message, config: cur };
}
