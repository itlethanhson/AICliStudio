import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgyAdapter } from '../../server/src/adapters/AgyAdapter.js';
import { buildWhitelistedPtyEnv } from '../../server/src/adapters/envBuilder.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';
import {
  classifyResetState,
  clearAgyCliCaches,
  computeFullRecoveryAt,
  deleteAgyCachedAccount,
  getAgyAccountStatus,
  getAgyCreditsSetting,
  getCliSettingsView,
  loadAgyAccountsCache,
  loadAgyUsageHistory,
  maskSecret,
  parseAgyUsageLines,
  saveAgyCreditsSetting,
  saveClaudeSettings,
  saveCodexSettings,
  selectAgyCachedAccount,
  upsertAgyAccountCache,
} from '../../server/src/services/cliSettingsService.js';

describe('CliSettingsService & AgyAdapter', () => {
  let tmpDir: string;
  let origClaudeDir: string | undefined;
  let origCodexHome: string | undefined;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-cfg-'));
    origClaudeDir = process.env.CLAUDE_CONFIG_DIR;
    origCodexHome = process.env.CODEX_HOME;

    const claudeDir = path.join(tmpDir, 'claude');
    const codexDir = path.join(tmpDir, 'codex');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });

    fs.writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command' }, model: 'opus', env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-secret-9999' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(codexDir, 'config.toml'),
      'model = "gpt-5"\nmodel_provider = "custom"\n\n[model_providers.custom]\nbase_url = "https://old.example"\nenv_key = "CUSTOM_KEY"\n\n[mcp_servers.demo]\ncommand = "node"\n',
      'utf8'
    );

    process.env.CLAUDE_CONFIG_DIR = claudeDir;
    process.env.CODEX_HOME = codexDir;
  });

  afterAll(() => {
    if (origClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = origClaudeDir;
    if (origCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = origCodexHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('masks secrets and preserves unrelated Claude settings keys', () => {
    expect(maskSecret('sk-ant-secret-9999')).toBe('sk-a••••9999');
    const view = getCliSettingsView();
    expect(view.claude.authTokenMasked).toBe('sk-a••••9999');

    const updated = saveClaudeSettings({ baseUrl: 'https://proxy.local', model: 'sonnet' });
    expect(updated.baseUrl).toBe('https://proxy.local');
    expect(updated.model).toBe('sonnet');
    expect(updated.authTokenMasked).toBe('sk-a••••9999');

    const raw = JSON.parse(fs.readFileSync(path.join(tmpDir, 'claude', 'settings.json'), 'utf8'));
    expect(raw.statusLine).toEqual({ type: 'command' });
  });

  it('updates Codex TOML model and provider base_url without wiping other sections', () => {
    const updated = saveCodexSettings({ model: 'gpt-5-codex', providerBaseUrl: 'https://new.example' });
    expect(updated.model).toBe('gpt-5-codex');
    expect(updated.providerBaseUrl).toBe('https://new.example');

    const rawToml = fs.readFileSync(path.join(tmpDir, 'codex', 'config.toml'), 'utf8');
    expect(rawToml).toContain('[mcp_servers.demo]');
  });

  it('builds AgyAdapter launch config with --effort and --conversation', () => {
    const agy = new AgyAdapter(DEFAULT_CONFIG);
    const cfg = agy.buildPtyLaunchConfig({
      cwd: tmpDir,
      permissionMode: 'full-access',
      reasoningEffort: 'high',
      resume: { kind: 'id', id: '97ddb0af-958c-42ee-9375-1917b6bda287' },
    });
    expect(cfg.args).toContain('--dangerously-skip-permissions');
    expect(cfg.args).toContain('--effort');
    expect(cfg.args).toContain('high');
    expect(cfg.args).toContain('--conversation');
  });

  it('parses agy usage lines into structured weekly and 5-hour quotas', () => {
    const quotas = parseAgyUsageLines([
      'Gemini Models\tWeekly Limit Remaining\t62%\t2026-12-08T08:59:59Z',
      'Gemini Models\tFive Hour Limit Remaining\t82%\t2026-12-03T06:16:06Z',
    ]);
    expect(quotas).toHaveLength(2);
    expect(quotas[0].remainingPct).toBe(62);
    expect(quotas[0].resetAt).toBe('2026-12-08T08:59:59Z');
    expect(quotas[1].remainingPct).toBe(82);
  });

  it('auto-passes Codex config.toml env_key from process.env or .codex/.env without leaking unlisted keys', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'codex', '.env'),
      'CUSTOM_KEY="from-dotenv-secret"\nUNLISTED_SECRET="should-not-leak"\n',
      'utf8'
    );
    const env = buildWhitelistedPtyEnv(DEFAULT_CONFIG);
    expect(env.CUSTOM_KEY).toBe('from-dotenv-secret');
    expect(env.UNLISTED_SECRET).toBeUndefined();
  });

  it('classifies resetState across 1970 epoch, Z, +07:00, past, and invalid timestamps', () => {
    const now = Date.parse('2026-12-08T08:00:00Z');
    expect(classifyResetState(100, '1970-01-01T00:00:00Z', now)).toBe('full');
    expect(classifyResetState(86, '2026-12-08T10:00:00Z', now)).toBe('countdown');
    expect(classifyResetState(61, '2026-12-08T16:00:00+07:00', now)).toBe('countdown');
    expect(classifyResetState(61, '2026-12-08T07:00:00Z', now)).toBe('ready');
    expect(classifyResetState(50, null, now)).toBe('unknown');
    expect(classifyResetState(50, 'not-a-date', now)).toBe('unknown');
  });

  it('returns unavailable with redacted secrets on CLI timeout/error and handles malformed lines', async () => {
    clearAgyCliCaches();
    const historyPath = path.join(tmpDir, 'agy_hist_err.json');
    const creditsPath = path.join(tmpDir, 'agy_credits_err.json');
    const errRes = await getAgyAccountStatus(true, {
      nowMs: 1_000_000,
      historyPath,
      creditsSettingsPath: creditsPath,
      runner: async () => {
        throw new Error('Authorization: Bearer sk-secret-token-123456 timeout');
      },
    });
    expect(errRes.accountState).toBe('unavailable');
    expect(errRes.loggedIn).toBe(false);
    expect(errRes.error).not.toContain('sk-secret-token-123456');

    const malformed = parseAgyUsageLines([
      'Broken line without tabs',
      'Gemini Models\tWeekly Limit Remaining\tinvalid%\t2026-12-08T08:59:59Z',
      'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z',
    ]);
    expect(malformed).toHaveLength(1);
    expect(malformed[0].quotaKey).toBe('claude_gpt_5h');
    expect(malformed[0].resetState).toBe('full');
  });

  it('deduplicates concurrent getAgyAccountStatus calls, enforces 60s TTL, 15s cooldown, and computes deltaPoints', async () => {
    clearAgyCliCaches();
    const historyPath = path.join(tmpDir, 'agy_hist_cache.json');
    const creditsPath = path.join(tmpDir, 'agy_credits_cache.json');
    let calls = 0;
    let currentPct = 86;
    const runner = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return [
        `Gemini Models\tWeekly Limit Remaining\t${currentPct}%\t2026-12-10T08:00:00Z`,
        'Gemini Models\tFive Hour Limit Remaining\t93%\t2026-12-08T12:00:00Z',
      ].join('\n');
    };

    const t0 = 5_000_000;
    const results = await Promise.all([
      getAgyAccountStatus(true, { nowMs: t0, historyPath, creditsSettingsPath: creditsPath, runner }),
      getAgyAccountStatus(true, { nowMs: t0, historyPath, creditsSettingsPath: creditsPath, runner }),
      getAgyAccountStatus(true, { nowMs: t0, historyPath, creditsSettingsPath: creditsPath, runner }),
      getAgyAccountStatus(true, { nowMs: t0, historyPath, creditsSettingsPath: creditsPath, runner }),
      getAgyAccountStatus(true, { nowMs: t0, historyPath, creditsSettingsPath: creditsPath, runner }),
    ]);
    expect(calls).toBe(1);
    expect(results[0].accountState).toBe('authenticated');
    expect(results[0].quotas[0].deltaPoints).toBeNull();

    // Within 60s TTL (refresh=0) -> cache hit
    const cached = await getAgyAccountStatus(false, { nowMs: t0 + 10_000, historyPath, creditsSettingsPath: creditsPath, runner });
    expect(calls).toBe(1);
    expect(cached.fromCache).toBe(true);
    expect(cached.cooldownRemainingSec).toBe(5);

    // Within 15s cooldown (refresh=1) -> blocked by cooldown
    const blocked = await getAgyAccountStatus(true, { nowMs: t0 + 10_000, historyPath, creditsSettingsPath: creditsPath, runner });
    expect(calls).toBe(1);
    expect(blocked.fromCache).toBe(true);
    expect(blocked.cooldownRemainingSec).toBe(5);

    // After 15s cooldown (refresh=1) -> executes runner and computes deltaPoints
    currentPct = 82;
    const refreshed = await getAgyAccountStatus(true, { nowMs: t0 + 16_000, historyPath, creditsSettingsPath: creditsPath, runner });
    expect(calls).toBe(2);
    expect(refreshed.fromCache).toBe(false);
    expect(refreshed.quotas[0].remainingPct).toBe(82);
    expect(refreshed.quotas[0].deltaPoints).toBe(-4);
  });

  it('recovers from corrupt agy_usage_history.json and saves useG1Credits safely', () => {
    const historyPath = path.join(tmpDir, 'agy_corrupt.json');
    fs.writeFileSync(historyPath, '{not valid json', 'utf8');
    const loaded = loadAgyUsageHistory(historyPath);
    expect(loaded).toEqual({ version: 1, entries: [] });
    const files = fs.readdirSync(tmpDir);
    expect(files.some((f) => f.startsWith('agy_corrupt.json.corrupt.'))).toBe(true);

    const creditsPath = path.join(tmpDir, 'agy_settings.json');
    fs.writeFileSync(creditsPath, JSON.stringify({ theme: 'dark', useG1Credits: false }), 'utf8');
    expect(getAgyCreditsSetting(creditsPath)).toBe(false);
    expect(saveAgyCreditsSetting(true, creditsPath)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(creditsPath, 'utf8'));
    expect(saved.theme).toBe('dark');
    expect(saved.useG1Credits).toBe(true);
  });

  it('caches multiple Google accounts, computes fullRecoveryAt, upserts on re-login without duplicates, and deletes safely', () => {
    const cachePath = path.join(tmpDir, 'agy_accounts_cache.json');
    const q1 = parseAgyUsageLines([
      'Gemini Models\tWeekly Limit Remaining\t40%\t2026-12-12T08:00:00Z',
      'Gemini Models\tFive Hour Limit Remaining\t80%\t2026-12-09T12:00:00Z',
      'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z',
    ]);
    expect(computeFullRecoveryAt(q1)).toBe('2026-12-12T08:00:00.000Z');
    expect(
      computeFullRecoveryAt([
        { remainingPct: 100, resetAt: '2026-12-12T08:00:00Z' },
        { remainingPct: 100, resetAt: '1970-01-01T00:00:00Z' },
      ])
    ).toBeNull();

    upsertAgyAccountCache({ displayName: 'dev1@gmail.com', quotas: q1, checkedAt: '2026-12-09T09:00:00Z', filePath: cachePath });
    const q2 = parseAgyUsageLines([
      'Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-10T08:00:00Z',
    ]);
    upsertAgyAccountCache({ displayName: 'dev2@gmail.com', quotas: q2, checkedAt: '2026-12-09T09:05:00Z', filePath: cachePath });

    let store = loadAgyAccountsCache(cachePath);
    expect(store.accounts).toHaveLength(2);
    expect(store.activeAccountId).toBe('dev2@gmail.com');

    // Re-login dev1@gmail.com with updated quotas -> updates existing entry, no duplicate
    const q1Updated = parseAgyUsageLines([
      'Gemini Models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z',
    ]);
    store = selectAgyCachedAccount('DEV1@gmail.com', cachePath, q1Updated, '2026-12-09T09:10:00Z');
    expect(store.accounts).toHaveLength(2);
    expect(store.activeAccountId).toBe('dev1@gmail.com');
    const dev1 = store.accounts.find((a) => a.accountId === 'dev1@gmail.com');
    expect(dev1?.isActive).toBe(true);
    expect(dev1?.fullRecoveryAt).toBeNull();
    expect(store.accounts.find((a) => a.accountId === 'dev2@gmail.com')?.isActive).toBe(false);

    store = deleteAgyCachedAccount('dev2@gmail.com', cachePath);
    expect(store.accounts).toHaveLength(1);
    expect(store.accounts[0].accountId).toBe('dev1@gmail.com');
  });

  it('auto-detects active Google email from antigravity-cli OAuth logs and auto-caches without manual input', async () => {
    clearAgyCliCaches();
    const cliDirPath = path.join(tmpDir, 'mock_agy_cli');
    const logDir = path.join(cliDirPath, 'log');
    fs.mkdirSync(logDir, { recursive: true });
    const cachePath = path.join(tmpDir, 'agy_auto_cache.json');
    const historyPath = path.join(tmpDir, 'agy_auto_hist.json');
    const creditsPath = path.join(tmpDir, 'agy_auto_credits.json');

    const log1 = path.join(logDir, 'cli-20261209_114431.log');
    fs.writeFileSync(
      log1,
      'I1209 11:44:31.000000 1 server_oauth.go:251] applyAuthResult: email=thanhson.nsnqn@gmail.com, authMethod=consumer\n' +
        'I1209 11:44:31.000000 1 server_oauth.go:258] OAuth: authenticated successfully as thanhson.nsnqn@gmail.com\n',
      'utf8'
    );

    const status1 = await getAgyAccountStatus(true, {
      nowMs: 10_000_000,
      cliDirPath,
      accountsCachePath: cachePath,
      historyPath,
      creditsSettingsPath: creditsPath,
      runner: async () => 'Gemini Models\tWeekly Limit Remaining\t60%\t2026-12-15T02:59:43Z',
    });
    expect(status1.accountEmail).toBe('thanhson.nsnqn@gmail.com');
    let cache = loadAgyAccountsCache(cachePath);
    expect(cache.accounts).toHaveLength(1);
    expect(cache.accounts[0].accountId).toBe('thanhson.nsnqn@gmail.com');
    expect(cache.accounts[0].isActive).toBe(true);

    // Switch active account in CLI log to lethanhson.nina@gmail.com
    const cliRootLog = path.join(cliDirPath, 'cli.log');
    fs.writeFileSync(
      cliRootLog,
      'I1209 11:53:02.455270 1 server_oauth.go:258] OAuth: authenticated successfully as lethanhson.nina@gmail.com\n',
      'utf8'
    );
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(cliRootLog, futureTime, futureTime);

    const status2 = await getAgyAccountStatus(true, {
      nowMs: 10_020_000,
      cliDirPath,
      accountsCachePath: cachePath,
      historyPath,
      creditsSettingsPath: creditsPath,
      runner: async () => 'Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-15T14:20:27Z',
    });
    expect(status2.accountEmail).toBe('lethanhson.nina@gmail.com');

    // Switch back to thanhson.nsnqn@gmail.com -> updates existing entry without duplicate
    fs.writeFileSync(
      cliRootLog,
      'I1209 11:59:00.000000 1 server_oauth.go:258] OAuth: authenticated successfully as thanhson.nsnqn@gmail.com\n',
      'utf8'
    );
    const futureTime2 = new Date(Date.now() + 10000);
    fs.utimesSync(cliRootLog, futureTime2, futureTime2);

    await getAgyAccountStatus(true, {
      nowMs: 10_040_000,
      cliDirPath,
      accountsCachePath: cachePath,
      historyPath,
      creditsSettingsPath: creditsPath,
      runner: async () => 'Gemini Models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z',
    });
    cache = loadAgyAccountsCache(cachePath);
    expect(cache.accounts).toHaveLength(2);
    expect(cache.activeAccountId).toBe('thanhson.nsnqn@gmail.com');
    expect(cache.accounts.find((a) => a.accountId === 'thanhson.nsnqn@gmail.com')?.fullRecoveryAt).toBeNull();
  });
});
