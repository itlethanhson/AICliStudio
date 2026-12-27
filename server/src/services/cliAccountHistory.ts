import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AuthCli, CliPlan, CliQuotaWindow, CliSavedAccount } from '@aiclistudio/shared';

const MAX_ACCOUNTS = 20;
const SEEN_STEP_MS = 5 * 60_000;

export function dataDir(): string {
  return process.env.AICLI_DATA_DIR || path.join(os.homedir(), '.aiclistudio');
}

function historyFile(): string {
  return path.join(dataDir(), 'cli_accounts.json');
}

function load(): Record<AuthCli, CliSavedAccount[]> {
  let raw: any = null;
  try {
    raw = JSON.parse(fs.readFileSync(historyFile(), 'utf8'));
  } catch {
    // No history yet, or an unreadable file: start again.
  }
  const list = (value: unknown): CliSavedAccount[] => (Array.isArray(value) ? value : []).filter(
    (a) => typeof a?.id === 'string' && typeof a.email === 'string' && Array.isArray(a.quota) &&
      Number.isFinite(Date.parse(a.lastSeenAt))
  );
  return { claude: list(raw?.claude), codex: list(raw?.codex) };
}

export function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Remembers who is logged in and their limits. Only public account details are kept, never tokens. */
export function rememberAccount(
  cli: AuthCli,
  account: { id?: string; email: string; subscriptionType?: string | null; quota?: CliQuotaWindow[] },
  now = Date.now()
): void {
  try {
    const store = load();
    const id = account.id ?? account.email;
    const same = (a: CliSavedAccount) => a.id === id || a.email === account.email;
    const old = store[cli].find(same);
    const next: CliSavedAccount = {
      id,
      email: account.email,
      subscriptionType: account.subscriptionType ?? old?.subscriptionType ?? null,
      lastSeenAt: new Date(now).toISOString(),
      quota: account.quota?.length ? account.quota : old?.quota ?? [],
    };
    // The status bar asks every few seconds, so skip writes that only move the time a little.
    if (old && old === store[cli][0] && now - Date.parse(old.lastSeenAt) < SEEN_STEP_MS &&
        JSON.stringify({ ...next, lastSeenAt: old.lastSeenAt }) === JSON.stringify(old)) return;
    store[cli] = [next, ...store[cli].filter((a) => !same(a))].slice(0, MAX_ACCOUNTS);
    writeJsonAtomic(historyFile(), store);
  } catch {
    // The history is optional: reading the current usage must still work.
  }
}

/** Accounts seen before, newest first, without the one that is logged in now. */
export function listEarlierAccounts(cli: AuthCli, plan: CliPlan | null, now = Date.now()): CliSavedAccount[] {
  return load()[cli]
    .filter((a) => !plan?.loggedIn || a.email !== plan.email)
    .map((a) => ({
      ...a,
      quota: a.quota.map((q) => (Date.parse(q.resetsAt) > now ? q : { ...q, usedPercentage: null })),
    }));
}

export function forgetAccount(cli: AuthCli, id: string): void {
  const store = load();
  store[cli] = store[cli].filter((a) => a.id !== id);
  writeJsonAtomic(historyFile(), store);
}
