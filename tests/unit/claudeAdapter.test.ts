import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeAdapter } from '../../server/src/adapters/ClaudeAdapter.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';

describe('ClaudeAdapter scrollback', () => {
  let appData: string;

  beforeEach(() => {
    appData = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-claude-'));
    const bin = path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'claude.exe'), '');
    vi.stubEnv('APPDATA', appData);
    vi.stubEnv('AICLI_DATA_DIR', path.join(appData, 'data'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(appData, 'claude'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(appData, { recursive: true, force: true });
  });

  it('uses the classic renderer by default so the web terminal keeps scrollback', () => {
    vi.stubEnv('CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN', undefined);
    const launch = new ClaudeAdapter(DEFAULT_CONFIG).buildPtyLaunchConfig({ cwd: appData });
    expect(launch.env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN).toBe('1');
  });

  it('resumes the chosen chat', () => {
    const id = '271140ee-8b19-4ed9-bb4a-35fce4d34e23';
    const build = (resume?: { kind: 'id'; id: string }) =>
      new ClaudeAdapter(DEFAULT_CONFIG).buildPtyLaunchConfig({ cwd: appData, resume }).args;
    expect(build({ kind: 'id', id }).slice(0, 2)).toEqual(['--resume', id]);
    expect(build()).not.toContain('--resume');
  });

  it('respects an explicit user override', () => {
    vi.stubEnv('CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN', '0');
    const launch = new ClaudeAdapter(DEFAULT_CONFIG).buildPtyLaunchConfig({ cwd: appData });
    expect(launch.env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN).toBe('0');
  });
});
