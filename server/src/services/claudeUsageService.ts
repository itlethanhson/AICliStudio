import { execFile } from 'node:child_process';
import type { CliQuotaWindow, CliUsageView, CliPlan } from '@aiclistudio/shared';
import { dataDir, listEarlierAccounts, rememberAccount } from './cliAccountHistory.js';
import { getTokenUsage, type UsageEntry } from './tokenUsageService.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PLAN_TTL_MS = 55_000;
const STATUSLINE_SCRIPT = fileURLToPath(new URL('../../scripts/claude-statusline.mjs', import.meta.url));

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function claudeStateFile(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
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

/** Newest model id per family (opus, sonnet...) in the list Claude Code caches, which its aliases point to. */
export function getLatestClaudeModels(): Record<string, string> {
  const latest: Record<string, { id: string; version: number }> = {};
  for (const id of Object.keys(readJson(claudeStateFile())?.additionalModelCostsCache ?? {})) {
    const m = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/);
    if (!m) continue;
    const version = Number(m[2]) * 100 + Number(m[3] ?? 0);
    if (!latest[m[1]] || version > latest[m[1]].version) latest[m[1]] = { id, version };
  }
  return Object.fromEntries(Object.entries(latest).map(([family, { id }]) => [family, id]));
}

/** The last limits the status line stored for one account. Other accounts' numbers would be misleading. */
function storedQuota(account: string | null, now: number): CliQuotaWindow[] {
  const stored = readJson(rateLimitsFile());
  const windows = stored?.account === account ? stored?.windows : account && stored?.others?.[account];
  if (!windows) return [];

  const quota: CliQuotaWindow[] = [];
  for (const key of ['five_hour', 'seven_day'] as const) {
    const win = windows[key];
    if (!Number.isFinite(win?.usedPercentage) || !Number.isFinite(win?.resetsAt)) continue;
    const resetsAtMs = win.resetsAt * 1000;
    if (win.usedPercentage < 0 || !Number.isFinite(new Date(resetsAtMs).getTime()) ||
        !Number.isFinite(new Date(win.capturedAt).getTime())) continue;
    quota.push({
      key,
      usedPercentage: resetsAtMs > now ? win.usedPercentage : null,
      resetsAt: new Date(resetsAtMs).toISOString(),
      capturedAt: new Date(win.capturedAt).toISOString(),
    });
  }
  return quota;
}

export function getClaudeQuota(now = Date.now()): CliQuotaWindow[] {
  const login = readJson(claudeStateFile())?.oauthAccount;
  const account = login?.accountUuid ?? null;
  const quota = storedQuota(account, now);
  if (account && typeof login.emailAddress === 'string' && quota.length) {
    rememberAccount('claude', { id: account, email: login.emailAddress, quota }, now);
  }
  return quota;
}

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

export function getClaudeTokenUsage(now = Date.now()) {
  return getTokenUsage([path.join(claudeConfigDir(), 'projects')], readUsageEntries, now);
}

let planCache: { at: number; plan: CliPlan } | null = null;

export async function getClaudePlan(claudeExe: string | null, forceRefresh = false): Promise<CliPlan | null> {
  if (!forceRefresh && planCache && Date.now() - planCache.at < PLAN_TTL_MS) return planCache.plan;
  if (!claudeExe) return null;
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(claudeExe, ['auth', 'status'], {
      timeout: 10_000, windowsHide: true, cwd: os.homedir(),
    }));
  } catch (err) {
    // The command exits with code 1 when logged out but still prints its JSON.
    stdout = String((err as { stdout?: string }).stdout ?? '');
  }
  try {
    const raw = JSON.parse(stdout);
    const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
    const plan: CliPlan = {
      loggedIn: raw.loggedIn === true,
      authMethod: text(raw.authMethod),
      email: text(raw.email),
      subscriptionType: text(raw.subscriptionType),
    };
    planCache = { at: Date.now(), plan };
    if (plan.loggedIn && plan.email) {
      const login = readJson(claudeStateFile())?.oauthAccount;
      rememberAccount('claude', {
        id: login?.emailAddress === plan.email ? login?.accountUuid : undefined,
        email: plan.email,
        subscriptionType: plan.subscriptionType,
      });
    }
    return plan;
  } catch {
    return null;
  }
}

export async function getClaudeAccount(
  claudeExe: string | null,
  forceRefresh = false
): Promise<Pick<CliUsageView, 'plan' | 'quota' | 'accounts'>> {
  const plan = await getClaudePlan(claudeExe, forceRefresh);
  const quota = plan?.loggedIn === false ? [] : getClaudeQuota();
  // Sessions keep reporting while no page is open, so the status line file can be newer than the history.
  const accounts = listEarlierAccounts('claude', plan).map((a) => {
    const latest = storedQuota(a.id, Date.now());
    return latest.length ? { ...a, quota: latest } : a;
  });
  return { plan, quota, accounts };
}

export async function getClaudeUsage(claudeExe: string | null, forceRefresh = false): Promise<CliUsageView> {
  const [account, tokens] = await Promise.all([getClaudeAccount(claudeExe, forceRefresh), getClaudeTokenUsage()]);
  return { ...account, ...tokens };
}
