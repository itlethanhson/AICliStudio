import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgyAdapter } from '../../server/src/adapters/AgyAdapter.js';
import { buildWhitelistedPtyEnv } from '../../server/src/adapters/envBuilder.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';
import { createApiRouter } from '../../server/src/http/routes.js';
import {
  classifyResetState,
  clearAgyCliCaches,
  computeFullRecoveryAt,
  deleteAgyCachedAccount,
  deleteAgyConversation,
  deleteAgyConversationsBatch,
  emptyAgyConversationTrash,
  getAgyAccountStatus,
  getAgyCreditsSetting,
  getCliSettingsView,
  listCodexModels,
  listAgyConversations,
  listTrashedAgyConversations,
  loadAgyAccountsCache,
  loadAgyUsageHistory,
  maskSecret,
  parseAgyUsageLines,
  purgeExpiredConversationTrash,
  restoreTrashedAgyConversation,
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
    const settings = cfg.args.indexOf('--settings');
    expect(settings).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(cfg.args[settings + 1])).toEqual({ altScreenMode: 'never' });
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

  it('moves deleted conversations to 30-day trash, restores them, and purges expired items', () => {
    const baseDir = path.join(tmpDir, 'agy_trash_base');
    const trashDir = path.join(tmpDir, 'agy_trash_store');
    const convId = '11111111-2222-3333-4444-555555555555';
    const pbPath = path.join(baseDir, 'conversations', `${convId}.pb`);
    const brainPath = path.join(baseDir, 'brain', convId);
    fs.mkdirSync(path.dirname(pbPath), { recursive: true });
    fs.mkdirSync(brainPath, { recursive: true });
    fs.writeFileSync(pbPath, 'pb-binary-content', 'utf8');
    fs.writeFileSync(path.join(brainPath, 'task.md'), '# Test task', 'utf8');

    const del = deleteAgyConversation(convId, { baseDir, trashDir });
    expect(del.deleted).toBe(true);
    expect(fs.existsSync(pbPath)).toBe(false);
    expect(fs.existsSync(brainPath)).toBe(false);

    const trashed = listTrashedAgyConversations(trashDir);
    expect(trashed).toHaveLength(1);
    expect(trashed[0].id).toBe(convId);
    expect(trashed[0].daysLeft).toBeGreaterThanOrEqual(29);

    const restored = restoreTrashedAgyConversation(convId, { baseDir, trashDir });
    expect(restored.restored).toBe(true);
    expect(fs.existsSync(pbPath)).toBe(true);
    expect(fs.existsSync(path.join(brainPath, 'task.md'))).toBe(true);
    expect(listTrashedAgyConversations(trashDir)).toHaveLength(0);

    // Move to trash again, then purge with future timestamp (> 30 days)
    deleteAgyConversation(convId, { baseDir, trashDir });
    const purged = purgeExpiredConversationTrash(trashDir, Date.now() + 31 * 86_400_000);
    expect(purged).toBe(1);
    expect(listTrashedAgyConversations(trashDir)).toHaveLength(0);
    expect(emptyAgyConversationTrash(undefined, trashDir).removedCount).toBe(0);
  });

  it('batch-deletes multiple conversations and routes DELETE /cli/agy/conversations/trash before /:id', async () => {
    const baseDir = path.join(tmpDir, 'agy_batch_base');
    const trashDir = path.join(tmpDir, 'agy_batch_trash');
    const id1 = 'aaaaaaaa-1111-2222-3333-444444444444';
    const id2 = 'bbbbbbbb-1111-2222-3333-444444444444';
    const missingId = 'cccccccc-1111-2222-3333-444444444444';

    for (const id of [id1, id2]) {
      const pbPath = path.join(baseDir, 'conversations', `${id}.pb`);
      fs.mkdirSync(path.dirname(pbPath), { recursive: true });
      fs.writeFileSync(pbPath, `pb-${id}`, 'utf8');
    }

    const batchRes = deleteAgyConversationsBatch([id1, id2, missingId, 'invalid-id'], {
      baseDir,
      trashDir,
    });
    expect(batchRes.count).toBe(2);
    expect(batchRes.deletedIds).toEqual([id1, id2]);
    expect(listTrashedAgyConversations(trashDir)).toHaveLength(2);

    // Verify Express router does not shadow DELETE /cli/agy/conversations/trash with /:id
    const app = express();
    const router = createApiRouter({
      auth: {
        requireHttpAuth: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      } as never,
      guard: {} as never,
      sessions: { getAdapter: () => undefined } as never,
      onShutdownRequested: () => {},
    });
    app.use('/api', router);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/cli/agy/conversations/trash`, {
        method: 'DELETE',
      });
      const body = (await res.json()) as { removedCount?: number; error?: string };
      expect(res.status).toBe(200);
      expect(typeof body.removedCount).toBe('number');
      expect(body.error).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);

  it('hides trashed and permanently-deleted conversations from listAgyConversations even when still in conversation_summaries.db', async () => {
    const baseDir = path.join(tmpDir, 'agy_db_trash_base');
    const trashDir = path.join(tmpDir, 'agy_db_trash_store');
    const deletedFile = path.join(tmpDir, 'agy_db_deleted.json');
    const idWithPb = 'dddddddd-1111-2222-3333-444444444444';
    const idDbOnly = 'eeeeeeee-1111-2222-3333-444444444444';

    const pbPath = path.join(baseDir, 'conversations', `${idWithPb}.pb`);
    fs.mkdirSync(path.dirname(pbPath), { recursive: true });
    fs.writeFileSync(pbPath, 'pb-content', 'utf8');

    const req = createRequire(import.meta.url);
    const sqlite = req('node:sqlite') as {
      DatabaseSync: new (p: string) => { exec: (s: string) => void; prepare: (s: string) => { run: (...a: unknown[]) => void }; close: () => void };
    };
    const db = new sqlite.DatabaseSync(path.join(baseDir, 'conversation_summaries.db'));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT "",
        preview TEXT NOT NULL DEFAULT "",
        step_count INTEGER NOT NULL DEFAULT 0,
        last_modified_time DATETIME NOT NULL,
        workspace_uris TEXT NOT NULL
      );
    `);
    const ins = db.prepare(
      'INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris) VALUES (?, ?, ?, ?, ?, ?)'
    );
    ins.run(idWithPb, 'With PB', '', 2, '2026-12-03 08:00:00+00:00', JSON.stringify(['file:///D:/work/Proj']));
    ins.run(idDbOnly, 'DB Only', '', 1, '2026-12-03 09:00:00+00:00', JSON.stringify(['file:///D:/work/Proj']));
    db.close();

    // Initially both appear
    let active = await listAgyConversations({ baseDir, skipCli: true, includeAll: true, trashDir, deletedFile });
    expect(active.map((c) => c.id)).toEqual([idDbOnly, idWithPb]);

    // Batch-delete both -> both move to trash and disappear from listAgyConversations
    const batchRes = deleteAgyConversationsBatch([idWithPb, idDbOnly], { baseDir, trashDir, deletedFile });
    expect(batchRes.count).toBe(2);
    expect(listTrashedAgyConversations(trashDir)).toHaveLength(2);

    active = await listAgyConversations({ baseDir, skipCli: true, includeAll: true, trashDir, deletedFile });
    expect(active).toEqual([]);

    // Restore idWithPb -> reappears in active list
    const restored = restoreTrashedAgyConversation(idWithPb, { baseDir, trashDir, deletedFile });
    expect(restored.restored).toBe(true);
    active = await listAgyConversations({ baseDir, skipCli: true, includeAll: true, trashDir, deletedFile });
    expect(active.map((c) => c.id)).toEqual([idWithPb]);

    // Permanently delete idDbOnly from trash -> stays hidden even though still in conversation_summaries.db
    const emptied = emptyAgyConversationTrash(idDbOnly, trashDir, deletedFile);
    expect(emptied.removedCount).toBe(1);
    active = await listAgyConversations({ baseDir, skipCli: true, includeAll: true, trashDir, deletedFile });
    expect(active.map((c) => c.id)).toEqual([idWithPb]);
  });
});

it('keeps timers responsive while listing a conversation with nested brain files', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-brain-'));
  const id = '12345678-0000-0000-0000-123456789abc';
  try {
    fs.mkdirSync(path.join(base, 'conversations'));
    fs.mkdirSync(path.join(base, 'brain', id, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(base, 'conversations', id + '.pb'), 'abc');
    fs.writeFileSync(path.join(base, 'brain', id, 'sub', 'example.txt'), Buffer.alloc(2048));
    let ticked = false;
    setImmediate(() => { ticked = true; });
    const items = await listAgyConversations({ baseDir: base, skipCli: true, includeAll: true });
    expect(ticked).toBe(true);
    expect(items.find(item => item.id === id)?.size).toBe('2 KB');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

describe('Codex model catalog', () => {
  it('reads visible slugs in CLI order and picks up a changed cache', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
    const cache = path.join(dir, 'models_cache.json');
    try {
      fs.writeFileSync(cache, JSON.stringify({ models: [
        { slug: 'gpt-6.3-astra', visibility: 'list', instructions: 'not for the UI' },
        { slug: 'reserved', visibility: 'hide' },
        null, { slug: 42 }, { slug: '  ' }, { slug: 'gpt-6.3-astra' },
        { slug: 'gpt-6.2-sol', visibility: 'list' },
      ] }));
      expect(await listCodexModels(dir)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol']);
      fs.writeFileSync(cache, JSON.stringify({ models: [{ slug: 'new-model' }] }));
      expect(await listCodexModels(dir)).toEqual(['new-model']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows CLI settings to load with a missing or partially written cache', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
    try {
      expect(await listCodexModels(dir)).toEqual([]);
      fs.writeFileSync(path.join(dir, 'models_cache.json'), '{"models":');
      expect(await listCodexModels(dir)).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
