import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgyAdapter } from '../../server/src/adapters/AgyAdapter.js';
import { buildWhitelistedPtyEnv } from '../../server/src/adapters/envBuilder.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';
import {
  getCliSettingsView,
  maskSecret,
  parseAgyUsageLines,
  saveClaudeSettings,
  saveCodexSettings,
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
});
