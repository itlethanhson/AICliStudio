import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { claudeModelLabel } from '../../client/src/utils/claudeModels.js';
import { getLatestClaudeModels } from '../../server/src/services/claudeUsageService.js';

afterEach(() => vi.unstubAllEnvs());

it('shows the version for aliases and full ids', () => {
  expect(claudeModelLabel('opus')).toBe('Opus 5.6');
  expect(claudeModelLabel('opus', { opus: 'claude-opus-6' })).toBe('Opus 6');
  expect(claudeModelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5');
  expect(claudeModelLabel('sonnet[1m]')).toBe('Sonnet 5.6 (1M)');
  expect(claudeModelLabel('my-proxy-model')).toBe('my-proxy-model');
  expect(claudeModelLabel('')).toBe('');
});

it('picks the newest version of each family from the Claude Code cache', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-models-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  try {
    expect(getLatestClaudeModels()).toEqual({});
    const ids = ['claude-opus-5-10', 'claude-opus-5-6', 'claude-opus-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5', 'other'];
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({
      additionalModelCostsCache: Object.fromEntries(ids.map((id) => [id, {}])),
    }));
    expect(getLatestClaudeModels()).toEqual({ opus: 'claude-opus-5-10', haiku: 'claude-haiku-5' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
