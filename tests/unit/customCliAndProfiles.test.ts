import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CustomCliAdapter } from '../../server/src/adapters/CustomCliAdapter.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';
import { probeModelsEndpoint, testCliConnection } from '../../server/src/services/cliSettingsService.js';
import {
  deleteCustomCli,
  listCustomClis,
  saveCustomCli,
  validateCustomCliId,
} from '../../server/src/services/customCliService.js';
import {
  deleteModelProfile,
  getModelProfileSecret,
  listModelProfilesView,
  saveModelProfile,
} from '../../server/src/services/modelProfileService.js';

describe('customCliService & modelProfileService', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('validates custom CLI IDs, blocks reserved/unsafe commands, and builds PTY config', () => {
    expect(() => validateCustomCliId('codex')).toThrow(/RESERVED_CLI_ID/);
    expect(() => validateCustomCliId('bad id!')).toThrow(/INVALID_CLI_ID/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-custom-cli-'));
    tempDirs.push(tmpDir);
    const cliFile = path.join(tmpDir, 'custom_clis.json');

    expect(() =>
      saveCustomCli({ id: 'gemini', name: 'Gemini', command: 'gemini && calc' }, cliFile)
    ).toThrow(/INVALID_CLI_COMMAND/);

    const saved = saveCustomCli(
      {
        id: 'gemini',
        name: 'Gemini CLI',
        command: 'gemini',
        args: ['--sandbox'],
        modelFlag: '--model',
        defaultModel: 'gemini-2.5-pro',
        envVars: { GEMINI_API_KEY: 'secret-123' },
      },
      cliFile
    );

    expect(listCustomClis(cliFile)).toHaveLength(1);
    const adapter = new CustomCliAdapter(saved, DEFAULT_CONFIG);
    const launch = adapter.buildPtyLaunchConfig({ cwd: tmpDir, model: 'gemini-2.5-flash' });
    expect(launch.args).toEqual(['--sandbox', '--model', 'gemini-2.5-flash']);
    expect(launch.env.GEMINI_API_KEY).toBe('secret-123');

    expect(deleteCustomCli('gemini', cliFile)).toBe(true);
    expect(listCustomClis(cliFile)).toHaveLength(0);
  });

  it('persists model profiles with masked apiKey and preserves secret on partial update', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-profiles-'));
    tempDirs.push(tmpDir);
    const profFile = path.join(tmpDir, 'model_profiles.json');

    const created = saveModelProfile(
      {
        name: 'OpenRouter DeepSeek',
        targetCli: 'codex',
        provider: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-v1-supersecretkey9999',
        model: 'deepseek/deepseek-chat',
      },
      profFile
    );

    expect(created.apiKeyConfigured).toBe(true);
    expect(created.apiKeyMasked).toBe('sk-o...9999');
    expect(listModelProfilesView(profFile)[0].apiKeyMasked).toBe('sk-o...9999');

    // Update model without re-sending apiKey -> secret preserved
    saveModelProfile(
      {
        id: created.id,
        name: 'OpenRouter DeepSeek R1',
        targetCli: 'codex',
        provider: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'deepseek/deepseek-r1',
      },
      profFile
    );
    expect(getModelProfileSecret(created.id, profFile)?.apiKey).toBe('sk-or-v1-supersecretkey9999');

    expect(deleteModelProfile(created.id, profFile)).toBe(true);
    expect(listModelProfilesView(profFile)).toHaveLength(0);

    const invalidProbe = await probeModelsEndpoint({ baseUrl: 'not-a-url' });
    expect(invalidProbe.ok).toBe(false);

    const ssrfProbe = await probeModelsEndpoint({ baseUrl: 'http://169.254.169.254/latest/meta-data' });
    expect(ssrfProbe.ok).toBe(false);
    expect(ssrfProbe.error).toMatch(/bảo mật/i);
  });

  it('tests custom CLI commands including .cmd wrappers and customEnvVars', async () => {
    const missing = await testCliConnection('raon-claude', undefined, {
      customCommand: 'definitely-nonexistent-custom-cli-xyz',
    });
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/Không tìm thấy lệnh/);

    if (process.platform === 'win32') {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-cmd-test-'));
      tempDirs.push(tmpDir);
      const cmdFile = path.join(tmpDir, 'mock-cli.cmd');
      fs.writeFileSync(cmdFile, '@echo off\r\necho MOCK_OK:%CUSTOM_TEST_TOKEN%:%1\r\n', 'utf8');

      const res = await testCliConnection('raon-claude', undefined, {
        customCommand: cmdFile,
        customTestArgs: ['--version'],
        customEnvVars: { CUSTOM_TEST_TOKEN: 'raon-env-ok' },
      });
      expect(res.ok).toBe(true);
      expect(res.output).toContain('MOCK_OK:raon-env-ok:--version');
    }
  });
});
