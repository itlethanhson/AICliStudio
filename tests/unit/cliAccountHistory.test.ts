import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetAccount, listEarlierAccounts, rememberAccount } from '../../server/src/services/cliAccountHistory.js';

describe('CLI account history', () => {
  const now = Date.parse('2026-12-27T08:00:00Z');
  const hour = 3_600_000;
  const quota = (used: number) => [{
    key: 'five_hour' as const, usedPercentage: used,
    resetsAt: new Date(now + hour).toISOString(), capturedAt: new Date(now).toISOString(),
  }];
  const plan = (email: string) => ({ loggedIn: true, authMethod: null, email, subscriptionType: null });
  const emails = () => listEarlierAccounts('codex', null, now).map(a => a.email);
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-accounts-'));
    file = path.join(dir, 'cli_accounts.json');
    vi.stubEnv('AICLI_DATA_DIR', dir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists earlier accounts per CLI, and drops the percentage once the window has reset', () => {
    rememberAccount('codex', { email: 'a@x.invalid', subscriptionType: 'plus', quota: quota(97) }, now);
    rememberAccount('codex', { email: 'b@x.invalid', quota: quota(5) }, now + 1);
    rememberAccount('claude', { email: 'c@x.invalid' }, now);
    expect(listEarlierAccounts('codex', plan('b@x.invalid'), now)).toEqual([{
      id: 'a@x.invalid', email: 'a@x.invalid', subscriptionType: 'plus',
      lastSeenAt: new Date(now).toISOString(), quota: quota(97),
    }]);
    expect(listEarlierAccounts('codex', plan('b@x.invalid'), now + 2 * hour)[0].quota[0]).toMatchObject({
      usedPercentage: null, resetsAt: new Date(now + hour).toISOString(),
    });
    expect(emails()).toEqual(['b@x.invalid', 'a@x.invalid']);
  });

  it('keeps known details when a later reading lacks them, and merges a new id by email', () => {
    rememberAccount('codex', { email: 'a@x.invalid', subscriptionType: 'plus', quota: quota(40) }, now);
    rememberAccount('codex', { id: 'uuid', email: 'a@x.invalid', quota: [] }, now + hour / 2);
    expect(listEarlierAccounts('codex', null, now)).toEqual([{
      id: 'uuid', email: 'a@x.invalid', subscriptionType: 'plus',
      lastSeenAt: new Date(now + hour / 2).toISOString(), quota: quota(40),
    }]);
  });

  it('does not rewrite the file for an unchanged reading', () => {
    const seen = () => listEarlierAccounts('codex', null, now)[0].lastSeenAt;
    rememberAccount('codex', { email: 'a@x.invalid', quota: quota(40) }, now);
    rememberAccount('codex', { email: 'a@x.invalid', quota: quota(40) }, now + 15_000);
    expect(seen()).toBe(new Date(now).toISOString());
    rememberAccount('codex', { email: 'a@x.invalid', quota: quota(41) }, now + 30_000);
    expect(seen()).toBe(new Date(now + 30_000).toISOString());
  });

  it('keeps 20 accounts, forgets one on request and survives a broken file', () => {
    for (let i = 0; i < 22; i++) rememberAccount('codex', { email: `${i}@x.invalid` }, now + i);
    expect(emails()).toHaveLength(20);
    forgetAccount('codex', '21@x.invalid');
    expect(emails()[0]).toBe('20@x.invalid');
    fs.writeFileSync(file, '{broken');
    expect(emails()).toEqual([]);
    rememberAccount('codex', { email: 'a@x.invalid' }, now);
    expect(emails()).toEqual(['a@x.invalid']);
  });
});
