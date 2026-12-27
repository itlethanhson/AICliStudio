import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('server port', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-port-'));
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('AICLI_PORT', '');
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const loadWithFilePort = async (port: number) => {
    const config = await import('../../server/src/config/config.js');
    expect(config.CONFIG_FILE.startsWith(home)).toBe(true);
    fs.mkdirSync(path.dirname(config.CONFIG_FILE), { recursive: true });
    fs.writeFileSync(config.CONFIG_FILE, JSON.stringify({ port, defaultCli: 'claude' }), 'utf8');
    return config.loadConfig();
  };

  it('ignores the port another copy saved in the shared config.json', async () => {
    expect(await loadWithFilePort(9999)).toMatchObject({ port: 3456, defaultCli: 'claude' });
  });

  it('uses AICLI_PORT when it is set', async () => {
    vi.stubEnv('AICLI_PORT', '4567');
    expect((await loadWithFilePort(9999)).port).toBe(4567);
  });
});