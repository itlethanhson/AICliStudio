import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexWindows, getCodexAccount, getCodexTokenUsage } from '../../server/src/services/codexUsageService.js';

describe('Codex usage', () => {
  const now = Date.now();
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-codex-usage-'));
    vi.stubEnv('CODEX_HOME', home);
    vi.stubEnv('APPDATA', home);
    vi.stubEnv('AICLI_DATA_DIR', path.join(home, 'data'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('matches by duration and expires old readings without inventing quota', () => {
    const resetsAt = Math.floor(now / 1000) + 3600;
    const primary = { usedPercent: 85, windowDurationMins: 10080, resetsAt };
    const secondary = { usedPercent: 0, windowDurationMins: 300, resetsAt: resetsAt - 7200 };
    expect(codexWindows({ primary, secondary }, now)).toMatchObject([
      { key: 'seven_day', usedPercentage: 85 },
      { key: 'five_hour', usedPercentage: null },
    ]);
    expect(codexWindows({ primary: { ...primary, windowDurationMins: 15 }, secondary: null })).toEqual([]);
    expect(codexWindows({ primary: { ...primary, resetsAt: Infinity } })).toEqual([]);
  });

  it('uses one stdio process for concurrent reads and returns only public fields', async () => {
    const dir = path.join(home, 'npm/node_modules/@openai/codex/bin');
    fs.mkdirSync(dir, { recursive: true });
    const entry = path.join(dir, 'codex.js');
    fs.writeFileSync(entry, `
      const fs = require('node:fs');
      const rl = require('node:readline').createInterface({ input: process.stdin });
      rl.on('line', line => {
        const { id, method } = JSON.parse(line);
        fs.appendFileSync(__filename+'.calls', method+'\\n');
        if (method === 'initialized') return;
        const result = id === 1 ? {} : id === 2
          ? { account: { type:'chatgpt', planType:'team', email:'test@example.invalid', other:'private' } }
          : { rateLimitsByLimitId: { codex: { primary: { usedPercent: 33, windowDurationMins: 300, resetsAt: Date.now()/1000 + 600 } } } };
        console.log(JSON.stringify({id, result}));
      });
    `);
    const [account, second] = await Promise.all([getCodexAccount(true), getCodexAccount()]);
    expect(account).toEqual(second);
    expect(account.plan).toEqual({ loggedIn: true, authMethod: 'chatgpt', email: 'test@example.invalid', subscriptionType: 'team' });
    expect(account.quota[0]).toMatchObject({ usedPercentage: 33 });
    expect(await getCodexAccount()).toEqual(account);
    expect(fs.readFileSync(entry + '.calls', 'utf8').trim().split('\n')).toEqual([
      'initialize', 'initialized', 'account/read', 'account/rateLimits/read',
    ]);
    fs.writeFileSync(entry, "process.exit(1)");
    expect(await getCodexAccount(true)).toEqual({ plan: null, quota: [] });
  });

  it('uses per-response totals, drops duplicates, and separates models, archives and dates', async () => {
    const turn = (model: string) => JSON.stringify({ type: 'turn_context', payload: { model, turn_id: model } });
    const usage = (ts: number, total: number) => JSON.stringify({
      type: 'event_msg', timestamp: new Date(ts).toISOString(),
      payload: { type: 'token_count', info: {
        total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: 18, cached_input_tokens: 13, output_tokens: 2, reasoning_output_tokens: 1 },
      } },
    });
    const file = path.join(home, 'sessions', 'test.jsonl');
    const archive = path.join(home, 'archived_sessions', 'test.jsonl');
    for (const name of [file, archive]) fs.mkdirSync(path.dirname(name));
    const first = [turn('astra'), usage(now, 20), usage(now, 20)];
    fs.writeFileSync(file, [...first, usage(now, 40), '{"token_count":'].join('\n'));
    fs.writeFileSync(archive, [...first, turn('sol'), usage(now - 172800000, 60), usage(now - 864000000, 80)].join('\n'));
    const data = await getCodexTokenUsage(now);
    expect(data.today).toEqual([{ model: 'astra', messages: 2, input: 36, cacheRead: 26, cacheWrite: 0, output: 4 }]);
    expect(data.last7Days).toMatchObject([{ model: 'astra', messages: 2 }, { model: 'sol', messages: 1 }]);
    fs.appendFileSync(file, '\n' + usage(now, 60));
    expect((await getCodexTokenUsage(now)).today[0].messages).toBe(3);
  });
});
