import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getClaudeQuota,
  getClaudeTokenUsage,
  getClaudeUsage,
  prepareClaudeStatusLineSettings,
} from '../../server/src/services/claudeUsageService.js';

const SCRIPT = path.resolve('server/scripts/claude-statusline.mjs');
const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime();
const RESET = Math.floor(NOW / 1000) + 3600;

describe('Claude usage', () => {
  let tmp: string;
  let claudeDir: string;
  let dataDir: string;
  let limitsFile: string;

  const login = (accountUuid: string) =>
    fs.writeFileSync(path.join(claudeDir, '.claude.json'), JSON.stringify({
      oauthAccount: { accountUuid, emailAddress: `${accountUuid}@example.invalid` },
    }));

  const runStatusLine = (payload: unknown) =>
    execFileSync(process.execPath, [SCRIPT, limitsFile], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      windowsHide: true,
    });

  const limits = (used: number, resetsAt = RESET) => ({
    rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt } },
  });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-usage-'));
    claudeDir = path.join(tmp, 'claude');
    dataDir = path.join(tmp, 'data');
    limitsFile = path.join(dataDir, 'claude_rate_limits.json');
    fs.mkdirSync(claudeDir);
    fs.mkdirSync(dataDir);
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeDir);
    vi.stubEnv('AICLI_DATA_DIR', dataDir);
    login('account-a');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('stores rate limits and ignores older numbers from idle sessions', () => {
    runStatusLine(limits(40));
    runStatusLine(limits(10));
    runStatusLine({ model: {} });
    expect(getClaudeQuota(NOW)).toMatchObject([{ key: 'five_hour', usedPercentage: 40 }]);

    runStatusLine(limits(5, RESET + 18_000));
    expect(getClaudeQuota(NOW)[0].usedPercentage).toBe(5);
  });

  it('hides the percentage after the window resets', () => {
    runStatusLine(limits(90));
    expect(getClaudeQuota(RESET * 1000 + 1)[0].usedPercentage).toBeNull();
  });

  it('does not mix accounts', () => {
    runStatusLine(limits(90));
    login('account-b');
    expect(getClaudeQuota(NOW)).toEqual([]);
    runStatusLine(limits(3));
    expect(getClaudeQuota(NOW)[0].usedPercentage).toBe(3);
  });

  it('keeps the last numbers of an earlier account and restores them after switching back', async () => {
    const both = (used: number, resetsAt: number) => ({ rate_limits: {
      five_hour: { used_percentage: used, resets_at: resetsAt },
      seven_day: { used_percentage: used, resets_at: resetsAt + 86400 },
    } });
    const later = Math.floor(Date.now() / 1000) + 3600;
    runStatusLine(both(90, later));
    getClaudeQuota();
    runStatusLine(both(92, later)); // Nobody has the page open for this one.
    login('account-b');
    // A session that is still open from the first account must not count for the second one.
    runStatusLine(both(88, later));
    expect(getClaudeQuota()).toEqual([]);
    runStatusLine(both(3, later + 60));
    expect(getClaudeQuota().map(q => q.usedPercentage)).toEqual([3, 3]);

    const { accounts } = await getClaudeUsage(null);
    expect(accounts.map(a => a.id)).toEqual(['account-b', 'account-a']);
    expect(accounts[1]).toMatchObject({
      email: 'account-a@example.invalid',
      quota: [{ usedPercentage: 92, resetsAt: new Date(later * 1000).toISOString() }, { usedPercentage: 92 }],
    });

    login('account-a');
    expect(getClaudeQuota().map(q => q.usedPercentage)).toEqual([92, 92]);
    runStatusLine(both(95, later));
    expect(getClaudeQuota().map(q => q.usedPercentage)).toEqual([95, 95]);
  });

  it('keeps both windows usable when one reading is malformed', () => {
    runStatusLine({ rate_limits: {
      five_hour: { used_percentage: 85, resets_at: RESET },
      seven_day: { used_percentage: 10, resets_at: RESET + 86400 },
    } });
    expect(getClaudeQuota(NOW).map(q => q.usedPercentage)).toEqual([85, 10]);
    const saved = JSON.parse(fs.readFileSync(limitsFile, 'utf8'));
    saved.windows.five_hour.capturedAt = 'bad date';
    fs.writeFileSync(limitsFile, JSON.stringify(saved));
    expect(getClaudeQuota(NOW)).toMatchObject([{ key: 'seven_day', usedPercentage: 10 }]);
  });

  it("forwards the payload to the user's own status line and keeps its output", () => {
    const user = path.join(tmp, 'user.mjs').replace(/\\/g, '/');
    fs.writeFileSync(
      user,
      "import fs from 'node:fs'; console.log('user:' + JSON.parse(fs.readFileSync(0, 'utf8')).cwd);"
    );
    const node = process.execPath.replace(/\\/g, '/');
    const call = process.env.SHELL ? '' : '& ';
    fs.writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: `${call}"${node}" "${user}"` } })
    );
    expect(runStatusLine({ cwd: 'xin chào' }).trim()).toBe('user:xin chào');
  });

  it('keeps user status line options and leaves project status lines alone', () => {
    fs.writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'mine', padding: 2 } })
    );
    const file = prepareClaudeStatusLineSettings(tmp);
    const { statusLine } = JSON.parse(fs.readFileSync(file!, 'utf8'));
    expect(statusLine.padding).toBe(2);
    expect(statusLine.command).toContain('claude-statusline.mjs');

    fs.mkdirSync(path.join(tmp, '.claude'));
    fs.writeFileSync(path.join(tmp, '.claude', 'settings.json'), JSON.stringify({ statusLine: { command: 'project' } }));
    expect(prepareClaudeStatusLineSettings(tmp)).toBeNull();
  });

  it('counts each response once across repeated lines, forks and subagents', async () => {
    const line = (id: string, ts: number, output: number, model = 'claude-opus-5-6') =>
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(ts).toISOString(),
        message: { id, model, usage: { input_tokens: 1, output_tokens: output, cache_read_input_tokens: 100 } },
      });
    const project = path.join(claudeDir, 'projects', 'p');
    const subagents = path.join(project, 's1', 'subagents');
    fs.mkdirSync(subagents, { recursive: true });
    const hour = 3_600_000;
    fs.writeFileSync(
      path.join(project, 's1.jsonl'),
      [line('m1', NOW, 5), line('m1', NOW, 20), line('m2', NOW - 48 * hour, 7), line('m0', NOW - 10 * 24 * hour, 99), '{"usage": bro'].join('\n')
    );
    fs.writeFileSync(path.join(project, 'fork.jsonl'), [line('m1', NOW, 20), line('x', NOW, 0, '<synthetic>')].join('\n'));
    fs.writeFileSync(path.join(subagents, 'agent.jsonl'), line('m3', NOW, 3, 'claude-haiku-5-5'));
    for (const f of [path.join(project, 's1.jsonl'), path.join(project, 'fork.jsonl'), path.join(subagents, 'agent.jsonl')]) {
      fs.utimesSync(f, NOW / 1000, NOW / 1000);
    }

    const usage = await getClaudeTokenUsage(NOW);
    expect(usage.today).toEqual([
      { model: 'claude-opus-5-6', messages: 1, input: 1, output: 20, cacheWrite: 0, cacheRead: 100 },
      { model: 'claude-haiku-5-5', messages: 1, input: 1, output: 3, cacheWrite: 0, cacheRead: 100 },
    ]);
    expect(usage.last7Days[0]).toMatchObject({ messages: 2, output: 27 });
  });
});
