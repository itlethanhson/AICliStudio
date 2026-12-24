import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_TTL_MS = 5 * 60 * 1000;
const STATUSLINE_SCRIPT = fileURLToPath(new URL('../../scripts/claude-statusline.mjs', import.meta.url));

export interface ClaudeQuotaWindow {
  key: 'five_hour' | 'seven_day';
  /** null once the window has reset and no newer number has been reported. */
  usedPercentage: number | null;
  resetsAt: string;
  capturedAt: string;
}

export interface ClaudeTokenTotals {
  messages: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface ClaudeModelUsage extends ClaudeTokenTotals {
  model: string;
}

export interface ClaudePlan {
  loggedIn: boolean;
  authMethod: string | null;
  email: string | null;
  subscriptionType: string | null;
}

export interface ClaudeUsageView {
  plan: ClaudePlan | null;
  quota: ClaudeQuotaWindow[];
  today: ClaudeModelUsage[];
  last7Days: ClaudeModelUsage[];
}

function dataDir(): string {
  return process.env.AICLI_DATA_DIR || path.join(os.homedir(), '.aiclistudio');
}

function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function rateLimitsFile(): string {
  return path.join(dataDir(), 'claude_rate_limits.json');
}

function readJson(file: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * Writes the settings file that routes Claude's status line through our wrapper.
 * Returns null when tracking must stay out of the way, so Claude launches as usual.
 */
export function prepareClaudeStatusLineSettings(cwd: string): string | null {
  // `--settings` outranks project settings. Leave a project's own status line alone, and never run
  // its command ourselves: Claude only does that after the user trusts the workspace.
  for (const name of ['settings.json', 'settings.local.json']) {
    if (readJson(path.join(cwd, '.claude', name))?.statusLine) return null;
  }
  try {
    const userStatusLine = readJson(path.join(claudeConfigDir(), 'settings.json'))?.statusLine;
    const command = [process.execPath, STATUSLINE_SCRIPT, rateLimitsFile()]
      .map((part) => `"${part.replace(/\\/g, '/')}"`)
      .join(' ');
    const file = path.join(dataDir(), 'claude_statusline_settings.json');
    // Without Git Bash, Claude uses PowerShell, where a quoted path needs the call operator.
    const statusLine = { ...userStatusLine, type: 'command', command: hasGitBash() ? command : `& ${command}` };
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ statusLine }), 'utf8');
    return file;
  } catch {
    return null;
  }
}

function hasGitBash(): boolean {
  if (process.platform !== 'win32') return true;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']];
  if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, 'Programs'));
  // Covers custom install folders: <git>\cmd is what the Git installer puts on PATH.
  const fromPath = (process.env.PATH || '')
    .split(path.delimiter)
    .filter((dir) => fs.existsSync(path.join(dir, 'git.exe')))
    .map((dir) => path.dirname(dir));
  return [...roots.filter(Boolean).map((root) => path.join(root as string, 'Git')), ...fromPath].some((git) =>
    fs.existsSync(path.join(git, 'bin', 'bash.exe'))
  );
}

export function getClaudeQuota(now = Date.now()): ClaudeQuotaWindow[] {
  const stored = readJson(rateLimitsFile());
  if (!stored?.windows) return [];
  const accountFile = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
  const account = readJson(accountFile)?.oauthAccount?.accountUuid ?? null;
  // Numbers captured for another login would be misleading.
  if (stored.account !== account) return [];

  const quota: ClaudeQuotaWindow[] = [];
  for (const key of ['five_hour', 'seven_day'] as const) {
    const win = stored.windows[key];
    if (!Number.isFinite(win?.usedPercentage) || !Number.isFinite(win?.resetsAt)) continue;
    const resetsAtMs = win.resetsAt * 1000;
    quota.push({
      key,
      usedPercentage: resetsAtMs > now ? win.usedPercentage : null,
      resetsAt: new Date(resetsAtMs).toISOString(),
      capturedAt: new Date(win.capturedAt).toISOString(),
    });
  }
  return quota;
}

interface UsageEntry extends Omit<ClaudeTokenTotals, 'messages'> {
  id: string;
  ts: number;
  model: string;
}

const fileCache = new Map<string, { mtimeMs: number; size: number; entries: UsageEntry[] }>();

async function readUsageEntries(file: string): Promise<UsageEntry[]> {
  const byId = new Map<string, UsageEntry>();
  const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let row: any;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // The last line can be half written while Claude is running.
    }
    const usage = row.message?.usage;
    const id = row.message?.id;
    const ts = Date.parse(row.timestamp);
    if (row.type !== 'assistant' || !usage || !id || Number.isNaN(ts)) continue;
    if (row.message.model === '<synthetic>') continue;
    // One API response is logged once per content block; the last line has the final counts.
    byId.set(id, {
      id,
      ts,
      model: row.message.model || 'unknown',
      input: usage.input_tokens || 0,
      output: usage.output_tokens || 0,
      cacheWrite: usage.cache_creation_input_tokens || 0,
      cacheRead: usage.cache_read_input_tokens || 0,
    });
  }
  return [...byId.values()];
}

function sumByModel(entries: Iterable<UsageEntry>, since: number): ClaudeModelUsage[] {
  const totals = new Map<string, ClaudeModelUsage>();
  for (const e of entries) {
    if (e.ts < since) continue;
    let t = totals.get(e.model);
    if (!t) {
      t = { model: e.model, messages: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
      totals.set(e.model, t);
    }
    t.messages += 1;
    t.input += e.input;
    t.output += e.output;
    t.cacheWrite += e.cacheWrite;
    t.cacheRead += e.cacheRead;
  }
  return [...totals.values()].sort((a, b) => b.output - a.output);
}

export async function getClaudeTokenUsage(
  now = Date.now()
): Promise<Pick<ClaudeUsageView, 'today' | 'last7Days'>> {
  const root = path.join(claudeConfigDir(), 'projects');
  const weekAgo = now - 7 * DAY_MS;
  const names = await fs.promises.readdir(root, { recursive: true }).catch(() => [] as string[]);
  const merged = new Map<string, UsageEntry>();
  const seen = new Set<string>();

  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const file = path.join(root, name);
    try {
      const stat = await fs.promises.stat(file);
      if (stat.mtimeMs < weekAgo) continue;
      seen.add(file);
      let cached = fileCache.get(file);
      if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
        cached = { mtimeMs: stat.mtimeMs, size: stat.size, entries: await readUsageEntries(file) };
        fileCache.set(file, cached);
      }
      // Forked and resumed sessions copy earlier messages, so the same id can appear in several files.
      for (const entry of cached.entries) {
        const other = merged.get(entry.id);
        if (!other || entry.output > other.output) merged.set(entry.id, entry);
      }
    } catch {
      // A session file can disappear while we scan.
    }
  }
  for (const file of fileCache.keys()) {
    if (!seen.has(file)) fileCache.delete(file);
  }

  return {
    today: sumByModel(merged.values(), new Date(now).setHours(0, 0, 0, 0)),
    last7Days: sumByModel(merged.values(), weekAgo),
  };
}

let planCache: { at: number; plan: ClaudePlan } | null = null;

export async function getClaudePlan(claudeExe: string | null, forceRefresh = false): Promise<ClaudePlan | null> {
  if (!forceRefresh && planCache && Date.now() - planCache.at < PLAN_TTL_MS) return planCache.plan;
  if (!claudeExe) return null;
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(claudeExe, ['auth', 'status'], { timeout: 10_000, windowsHide: true }));
  } catch (err) {
    // The command exits with code 1 when logged out but still prints its JSON.
    stdout = String((err as { stdout?: string }).stdout ?? '');
  }
  try {
    const raw = JSON.parse(stdout);
    const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
    const plan: ClaudePlan = {
      loggedIn: raw.loggedIn === true,
      authMethod: text(raw.authMethod),
      email: text(raw.email),
      subscriptionType: text(raw.subscriptionType),
    };
    planCache = { at: Date.now(), plan };
    return plan;
  } catch {
    return null;
  }
}

export async function getClaudeUsage(claudeExe: string | null, forceRefresh = false): Promise<ClaudeUsageView> {
  const [plan, tokens] = await Promise.all([getClaudePlan(claudeExe, forceRefresh), getClaudeTokenUsage()]);
  return { plan, quota: getClaudeQuota(), ...tokens };
}
