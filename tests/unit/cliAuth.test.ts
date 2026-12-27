import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelCliLogin,
  getCliLogin,
  logoutCli,
  startCliLogin,
  submitCliLoginCode,
} from '../../server/src/services/cliAuthService.js';
import { getClaudePlan } from '../../server/src/services/claudeUsageService.js';
import { getCodexAccount } from '../../server/src/services/codexUsageService.js';

const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 50 });

describe('CLI login and logout', () => {
  let home: string;
  let account: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-auth-'));
    account = path.join(home, 'account');
    for (const name of ['APPDATA', 'USERPROFILE', 'HOME']) vi.stubEnv(name, home);
    vi.stubEnv('AICLI_NO_BROWSER', '1');
  });
  afterEach(async () => {
    cancelCliLogin('claude');
    cancelCliLogin('codex');
    vi.unstubAllEnvs();
    await vi.waitFor(() => fs.rmSync(home, { recursive: true, force: true }), { timeout: 10_000, interval: 200 });
  });

  describe('claude', () => {
    beforeEach(() => {
      const bin = path.join(home, 'npm/node_modules/@anthropic-ai/claude-code/bin');
      fs.mkdirSync(bin, { recursive: true });
      // The fake claude.exe is Node itself: `claude.exe auth ...` runs the script named "auth" in the home folder.
      const exe = path.join(bin, 'claude.exe');
      try { fs.linkSync(process.execPath, exe); } catch { fs.copyFileSync(process.execPath, exe); }
      fs.writeFileSync(path.join(home, 'auth'), `
        const fs = require('node:fs');
        const file = ${JSON.stringify(account)};
        const cmd = process.argv[2];
        if (cmd === 'logout') fs.rmSync(file, { force: true });
        if (cmd === 'status') {
          const loggedIn = fs.existsSync(file);
          console.log(JSON.stringify({ loggedIn, email: loggedIn ? fs.readFileSync(file, 'utf8') : undefined }));
          process.exitCode = loggedIn ? 0 : 1;
        }
        if (cmd === 'login') {
          process.stdout.write('If the browser didn\\'t open, visit:\\nhttps://claude.example/oauth?state=1\\nPaste code > ');
          process.stdin.once('data', (d) => {
            if (String(d) !== 'good#code\\n') { console.error("Couldn't log in: bad code"); process.exit(1); }
            fs.writeFileSync(file, 'new@example.invalid');
            process.exit(0);
          });
        }
      `);
    });

    it('logs in with a pasted code, then logs out', async () => {
      expect((await getClaudePlan(path.join(home, 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'), true))?.loggedIn).toBe(false);
      expect(startCliLogin('claude')).toMatchObject({ status: 'pending', acceptsCode: true });
      await waitFor(() => expect(getCliLogin('claude').url).toBe('https://claude.example/oauth?state=1'));
      expect(() => submitCliLoginCode('claude', 'two\nlines')).toThrow();
      submitCliLoginCode('claude', ' good#code ');
      await waitFor(() => expect(getCliLogin('claude')).toMatchObject({ status: 'success', url: null }));
      // The cached plan was replaced as well.
      expect(await getClaudePlan('unused')).toMatchObject({ loggedIn: true, email: 'new@example.invalid' });
      expect(await logoutCli('claude')).toMatchObject({ loggedIn: false });
      expect(getCliLogin('claude').status).toBe('idle');
    });

    it('keeps the current account when a login fails or is cancelled', async () => {
      fs.writeFileSync(account, 'old@example.invalid');
      startCliLogin('claude');
      submitCliLoginCode('claude', 'wrong');
      await waitFor(() => expect(getCliLogin('claude')).toMatchObject({ status: 'failed', error: "Couldn't log in: bad code" }));
      startCliLogin('claude');
      expect(cancelCliLogin('claude').status).toBe('idle');
      expect(() => submitCliLoginCode('claude', 'good#code')).toThrow();
      expect(fs.readFileSync(account, 'utf8')).toBe('old@example.invalid');
    });
  });

  describe('codex', () => {
    let calls: string;
    const writeFake = (complete: string) => {
      const dir = path.join(home, 'npm/node_modules/@openai/codex/bin');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'codex.js'), `
        const fs = require('node:fs');
        const file = ${JSON.stringify(account)};
        const calls = ${JSON.stringify(calls)};
        const send = (msg) => console.log(JSON.stringify(msg));
        if (process.argv[2] === 'logout') { fs.rmSync(file, { force: true }); process.exit(0); }
        require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
          const { id, method } = JSON.parse(line);
          fs.appendFileSync(calls, method + '\\n');
          if (method === 'initialize') send({ id, result: {} });
          if (method === 'account/read') {
            send({ id, result: { account: fs.existsSync(file) ? { type: 'apiKey' } : null } });
          }
          if (method === 'account/login/start') {
            send({ id, result: { type: 'chatgpt', loginId: 'L1', authUrl: 'https://auth.example/authorize' } });
            ${complete}
          }
        });
      `);
    };
    beforeEach(() => { calls = path.join(home, 'calls'); });

    it('logs in through the app server, then logs out', async () => {
      writeFake(`setTimeout(() => {
        fs.writeFileSync(file, 'x');
        send({ method: 'account/login/completed', params: { loginId: 'L1', success: true, error: null } });
      }, 300);`);
      expect((await getCodexAccount(true)).plan?.loggedIn).toBe(false);
      startCliLogin('codex');
      await waitFor(() => expect(getCliLogin('codex').url).toBe('https://auth.example/authorize'));
      expect(() => submitCliLoginCode('codex', 'code')).toThrow();
      await waitFor(() => expect(getCliLogin('codex').status).toBe('success'));
      expect((await getCodexAccount()).plan?.loggedIn).toBe(true);
      expect(await logoutCli('codex')).toMatchObject({ loggedIn: false });
    });

    it('asks Codex to cancel so its callback port is released', async () => {
      writeFake('');
      startCliLogin('codex');
      await waitFor(() => expect(getCliLogin('codex').url).not.toBeNull());
      cancelCliLogin('codex');
      await waitFor(() => expect(fs.readFileSync(calls, 'utf8')).toContain('account/login/cancel'));
      expect(getCliLogin('codex').status).toBe('idle');
    });

    it('reports a login that Codex rejects', async () => {
      writeFake("send({ method: 'account/login/completed', params: { success: false, error: 'denied' } });");
      startCliLogin('codex');
      await waitFor(() => expect(getCliLogin('codex')).toMatchObject({ status: 'failed', error: 'denied' }));
    });
  });

  it('explains that the CLI is missing', () => {
    expect(() => startCliLogin('claude')).toThrow('chưa được cài đặt');
    expect(() => startCliLogin('codex')).toThrow('chưa được cài đặt');
  });
});
