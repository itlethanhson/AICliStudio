import { HeadlessScreenBuffer } from '../../server/src/pty/HeadlessScreenBuffer.js';
import { WebSocket } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import { PtySessionManager } from '../../server/src/pty/PtySessionManager.js';
import { spawnWindowsPty } from '../../server/src/pty/windowsSpawn.js';
import type { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import type { PtyCliAdapter } from '../../server/src/adapters/PtyCliAdapter.js';

vi.mock('../../server/src/pty/windowsSpawn.js', () => ({
  spawnWindowsPty: vi.fn(),
  killWindowsProcessTree: vi.fn(),
}));

function fixture() {
  vi.useFakeTimers();
  const registry = { register: vi.fn(), unregister: vi.fn() };
  const manager = new PtySessionManager(registry as unknown as ProcessRegistry);
  const launch = vi.fn(() => ({}));
  manager.registerAdapter({ id: 'codex', buildPtyLaunchConfig: launch } as unknown as PtyCliAdapter);
  const proc = { pid: 123, pause: vi.fn(), resume: vi.fn(), onData: vi.fn(), onExit: vi.fn(), kill: vi.fn() };
  vi.mocked(spawnWindowsPty).mockReturnValue(proc as unknown as ReturnType<typeof spawnWindowsPty>);
  const cleanup = vi.fn();
  const open = () => manager.createSession('codex', '.', 80, 24, { onTunnelCleanup: cleanup, waitForBrowser: true });
  return { manager, launch, open, registry, proc, cleanup };
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('leaves no session behind after launch or spawn fails, then opens any number', () => {
  const { manager, launch, open } = fixture();
  for (const mock of [launch, spawnWindowsPty, launch, spawnWindowsPty]) {
    vi.mocked(mock).mockImplementationOnce(() => { throw new Error('launch failed'); });
    expect(open).toThrow('launch failed');
    expect(manager.activeSessionCount()).toBe(0);
    expect(manager.listSessions()).toEqual([]);
  }
  for (let i = 0; i < 20; i++) open();
  expect(manager.activeSessionCount()).toBe(20);
  manager.killAll();
});

it('rolls back a spawned PTY if registration fails', () => {
  const { registry, proc, open, manager, cleanup } = fixture();
  registry.register.mockImplementationOnce(() => { throw new Error('registry failed'); });
  expect(open).toThrow('registry failed');
  expect(proc.kill).toHaveBeenCalledOnce();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(manager.listSessions()).toEqual([]);
});

it('releases an unattached PTY after one minute', () => {
  const { open, manager, proc, cleanup } = fixture();
  open();
  vi.advanceTimersByTime(60_000);
  expect(manager.activeSessionCount()).toBe(0);
  expect(proc.kill).toHaveBeenCalledOnce();
  expect(cleanup).toHaveBeenCalledOnce();
});

it('keeps non-browser sessions alive without a first connection', () => {
  const { manager, proc } = fixture();
  manager.createSession('codex', '.', 80, 24);
  vi.advanceTimersByTime(60_000);
  expect(proc.kill).not.toHaveBeenCalled();
  manager.killAll();
});

it('applies backpressure during snapshot and resumes after delivering queued bytes', async () => {
  const { manager, proc, open } = fixture();
  const session = manager.getSession(open().sessionId)!;
  const socket = { readyState: WebSocket.OPEN, bufferedAmount: 0, send: vi.fn() };
  const snapshot = vi.spyOn(HeadlessScreenBuffer.prototype, 'snapshotAsync').mockResolvedValue(Buffer.alloc(0));
  try {
    const attaching = session.attach(socket as unknown as WebSocket);
    const data = 'x'.repeat(256 * 1024);
    proc.onData.mock.calls[0][0](data);
    expect(proc.pause).toHaveBeenCalledOnce();
    await attaching;
    expect(proc.resume).toHaveBeenCalledOnce();
    expect(socket.send.mock.calls[1][0].toString()).toBe(data);
    vi.advanceTimersByTime(60_000);
    expect(manager.activeSessionCount()).toBe(1);
  } finally {
    snapshot.mockRestore();
    manager.killAll();
  }
});
