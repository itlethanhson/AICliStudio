import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { CliPlan, CliQuotaWindow, CliUsageView } from '@aiclistudio/shared';
import { resolveCodexEntry } from '../adapters/CodexAdapter.js';
import { listEarlierAccounts, rememberAccount } from './cliAccountHistory.js';
import { getTokenUsage, type UsageEntry } from './tokenUsageService.js';

type Snapshot = Pick<CliUsageView, 'plan' | 'quota'>;
type Limit = { usedPercent: number; windowDurationMins: number; resetsAt: number };
type Limits = { primary?: Limit | null; secondary?: Limit | null };

export function codexWindows(limits?: Limits, now = Date.now()): CliQuotaWindow[] {
  const windows: CliQuotaWindow[] = [];
  for (const win of [limits?.primary, limits?.secondary]) {
    if (!win || !Number.isFinite(win.usedPercent) || win.usedPercent < 0 || !Number.isFinite(win.resetsAt)) continue;
    const key = win.windowDurationMins === 300 ? 'five_hour' : win.windowDurationMins === 10080 ? 'seven_day' : null;
    const reset = new Date(win.resetsAt * 1000);
    if (!key || !Number.isFinite(reset.getTime()) || windows.some(q => q.key === key)) continue;
    windows.push({
      key, usedPercentage: reset.getTime() > now ? win.usedPercent : null,
      resetsAt: reset.toISOString(), capturedAt: new Date(now).toISOString(),
    });
  }
  return windows;
}

/** Runs the installed Codex CLI in the background, without a console window. */
export function codexCommand(args: string[]): { file: string; args: string[] } | null {
  const entry = resolveCodexEntry();
  if (!entry) return null;
  if (entry.mode === 'node-js') return { file: process.execPath, args: [entry.targetPath, ...args] };
  return {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-NonInteractive', '-File', entry.targetPath, ...args],
  };
}

// Only ask the installed CLI for its public account summary and limits. No chat thread is opened.
async function readAccount(): Promise<Snapshot> {
  const command = codexCommand(['app-server', '--listen', 'stdio://']);
  if (!command) return { plan: null, quota: [] };
  const child = spawn(command.file, command.args, {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: os.homedir(),
  });
  return new Promise(resolve => {
    let plan: CliPlan | null = null;
    let done = false;
    let stop: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => finish(), 12_000);
    const lines = readline.createInterface({ input: child.stdout });
    function finish(quota: CliQuotaWindow[] = []) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        stop = setTimeout(() => child.kill(), 2000);
        stop.unref();
      }
      resolve({ plan, quota });
    }
    child.once('error', () => finish());
    child.once('close', () => {
      finish();
      clearTimeout(stop);
    });
    child.stdin.on('error', () => finish());
    lines.on('error', () => finish());
    const send = (method: string, id?: number, params?: object) =>
      child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
    lines.on('line', line => {
      if (done) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.id === 1 && msg.result) {
        send('initialized');
        send('account/read', 2, { refreshToken: false });
      } else if (msg?.id === 2 && msg.result) {
        const a = msg.result.account;
        plan = {
          loggedIn: !!a, authMethod: typeof a?.type === 'string' ? a.type : null,
          email: typeof a?.email === 'string' ? a.email : null,
          subscriptionType: typeof a?.planType === 'string' ? a.planType : null,
        };
        if (a?.type !== 'chatgpt') return finish();
        send('account/rateLimits/read', 3);
      } else if (msg?.id === 3) {
        finish(codexWindows(msg.result?.rateLimitsByLimitId?.codex ?? msg.result?.rateLimits));
      } else if (msg?.error && msg.id != null) finish();
    });
    send('initialize', 1, { clientInfo: { name: 'aiclistudio', version: '0.1.0' } });
  });
}

let cached: { at: number; data: Snapshot } | undefined;
let pending: Promise<Snapshot> | undefined;

export async function getCodexAccount(refresh = false): Promise<Snapshot> {
  if (pending) return pending;
  if (!refresh && cached && Date.now() - cached.at < 55_000 &&
      !cached.data.quota.some(q => q.usedPercentage !== null && Date.parse(q.resetsAt) <= Date.now())) {
    return cached.data;
  }
  pending = readAccount().catch((): Snapshot => ({ plan: null, quota: [] })).then(data => {
    cached = { at: Date.now(), data };
    const { plan, quota } = data;
    if (plan?.loggedIn && plan.email) {
      rememberAccount('codex', { email: plan.email, subscriptionType: plan.subscriptionType, quota });
    }
    return data;
  }).finally(() => { pending = undefined; });
  return pending;
}

async function readCodexEntries(file: string): Promise<UsageEntry[]> {
  const entries = new Map<string, UsageEntry>();
  let model = 'unknown';
  let turn = '';
  const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"turn_context"') && !line.includes('"token_count"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const p = row?.payload;
    if (row?.type === 'turn_context') {
      model = typeof p?.model === 'string' ? p.model : 'unknown';
      turn = typeof p?.turn_id === 'string' ? p.turn_id : '';
      continue;
    }
    if (row?.type !== 'event_msg' || p?.type !== 'token_count') continue;
    const usage = p.info?.last_token_usage;
    const ts = Date.parse(row.timestamp);
    if (!usage || !Number.isFinite(ts)) continue;
    const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
    const input = count(usage.input_tokens);
    const output = count(usage.output_tokens);
    if (!input && !output) continue;
    // A quota update can repeat the preceding usage. Forks can also copy entire turns.
    const total = count(p.info?.total_token_usage?.total_tokens);
    const id = JSON.stringify([turn || path.basename(file), total || ts, input, output]);
    if (!entries.has(id)) entries.set(id, {
      id, model, ts, input, output,
      cacheRead: count(usage.cached_input_tokens), cacheWrite: count(usage.cache_write_input_tokens),
    });
  }
  return [...entries.values()];
}

export function getCodexTokenUsage(now = Date.now()) {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return getTokenUsage([path.join(home, 'sessions'), path.join(home, 'archived_sessions')], readCodexEntries, now);
}

export async function getCodexUsage(refresh = false): Promise<CliUsageView> {
  const [account, tokens] = await Promise.all([getCodexAccount(refresh), getCodexTokenUsage()]);
  return { ...account, accounts: listEarlierAccounts('codex', account.plan), ...tokens };
}
