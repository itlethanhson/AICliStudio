import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import { getWindowsProcessStartTime, killWindowsProcessTree } from '../../server/src/pty/windowsSpawn.js';

vi.mock('../../server/src/pty/windowsSpawn.js', () => ({
  getWindowsProcessStartTime: vi.fn(),
  isProcessAlive: () => false,
  killWindowsProcessTree: vi.fn(),
}));

const tempDirs: string[] = [];
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-reg-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'sessions.json');
  fs.writeFileSync(file, '[]');
  return { file, registry: new ProcessRegistry(file) };
}
afterEach(() => {
  vi.resetAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it('ignores late PID lookups after exit and failed lookups', async () => {
  const { file, registry } = fixture();
  let resolve!: (value: string) => void;
  vi.mocked(getWindowsProcessStartTime).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const pending = registry.register('a', 5);
  registry.unregister('a');
  resolve('old');
  await pending;
  vi.mocked(getWindowsProcessStartTime).mockResolvedValueOnce(null);
  await registry.register('b', 6);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([]);
});

it('checks process creation time before cleaning orphaned children', async () => {
  const { file } = fixture();
  fs.writeFileSync(file, JSON.stringify([5, 6].map(childPid => ({
    childPid, serverPid: -1, childStartTime: 'old', sessionId: String(childPid),
  }))));
  vi.mocked(getWindowsProcessStartTime).mockResolvedValueOnce('new').mockResolvedValueOnce('old');
  vi.mocked(killWindowsProcessTree).mockResolvedValue(true);
  expect(await new ProcessRegistry(file).sweepOrphans()).toBe(1);
  expect(killWindowsProcessTree).toHaveBeenCalledTimes(1);
  expect(killWindowsProcessTree).toHaveBeenCalledWith(6);
});
