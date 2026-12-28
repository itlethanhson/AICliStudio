import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodexAdapter } from '../../server/src/adapters/CodexAdapter.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';

let appData: string;

beforeEach(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-codex-'));
  const bin = path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex.js'), '');
  vi.stubEnv('APPDATA', appData);
  vi.stubEnv('CODEX_HOME', path.join(appData, 'codex'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(appData, { recursive: true, force: true });
});

it('resumes the chosen chat and keeps the other options', () => {
  const id = '01a2bad6-f1a9-7d52-ba0f-3ca772eed524';
  const build = (resume?: { kind: 'id'; id: string }) =>
    new CodexAdapter(DEFAULT_CONFIG).buildPtyLaunchConfig({ cwd: appData, model: 'gpt-test', resume }).args.slice(1);
  expect(build({ kind: 'id', id })).toEqual(['resume', '--no-alt-screen', '--model', 'gpt-test', id]);
  expect(build()).toEqual(['--no-alt-screen', '--model', 'gpt-test']);
});
