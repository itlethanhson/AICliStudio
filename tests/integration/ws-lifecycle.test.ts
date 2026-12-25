import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { WS_CLOSE_CODES } from '../../shared/src/protocol.js';
import type { PtyCliAdapter } from '../../server/src/adapters/PtyCliAdapter.js';
import { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import { PtySessionManager } from '../../server/src/pty/PtySessionManager.js';
import { AuthService } from '../../server/src/security/auth.js';
import { WsGateway } from '../../server/src/ws/WsGateway.js';

function temporaryRegistry() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ws-'));
  const file = path.join(dir, 'sessions.json');
  const registry = new ProcessRegistry(file);
  return {
    registry,
    dispose() {
      try {
        if (fs.existsSync(file)) expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

describe('WsGateway & PtySessionManager Lifecycle', () => {
  const fixture = temporaryRegistry();
  let server: http.Server;
  let port: number;
  let auth: AuthService;
  let sessions: PtySessionManager;
  let gateway: WsGateway;

  beforeAll(async () => {
    server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
    auth = new AuthService(port, 'integration-token');
    sessions = new PtySessionManager(fixture.registry, 2);

    const mockAdapter: PtyCliAdapter = {
      id: 'codex',
      supportsModelFlag: false,
      supportsResume: false,
      detectAvailability: async () => ({ available: true, version: 'mock' }),
      buildPtyLaunchConfig: ({ cwd }) => ({
        command: process.execPath,
        args: ['-e', 'console.log("HELLO_PTY"); setTimeout(() => process.exit(0), 2000);'],
        cwd,
        env: { ...process.env } as Record<string, string>,
      }),
    };
    sessions.registerAdapter(mockAdapter);
    gateway = new WsGateway(server, auth, sessions, 4);
  });

  afterAll(async () => {
    await sessions.killAll();
    gateway.close();
    fixture.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects WS upgrade without valid ticket or Origin', async () => {
    await expect(
      new Promise((_resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=none&ticket=bad`, {
          origin: `http://127.0.0.1:${port}`,
        });
        ws.on('error', reject);
      })
    ).rejects.toThrow();
  });

  it('supports attach, replay, and takeover (4409)', async () => {
    const info = sessions.createSession('codex', process.cwd(), 80, 24);
    const ticket1 = auth.issueWsTicket(info.sessionId);

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=${info.sessionId}&ticket=${ticket1}`, {
      origin: `http://127.0.0.1:${port}`,
    });

    await new Promise<void>((resolve) => {
      ws1.on('message', (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'ready') resolve();
        }
      });
    });

    const ws1Closed = new Promise<number>((resolve) => {
      ws1.on('close', (code) => resolve(code));
    });

    // Second connection takes over
    const ticket2 = auth.issueWsTicket(info.sessionId);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=${info.sessionId}&ticket=${ticket2}`, {
      origin: `http://127.0.0.1:${port}`,
    });

    await new Promise<void>((resolve) => {
      ws2.on('message', (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'ready') resolve();
        }
      });
    });

    expect(await ws1Closed).toBe(WS_CLOSE_CODES.TAKEN_OVER);
    ws2.send(JSON.stringify({ type: 'resize', cols: 97, rows: 26 }));
    await expect.poll(() => sessions.getSession(info.sessionId)?.info().cols).toBe(97);
    ws2.close();
    sessions.killSession(info.sessionId);
  });

  it('delivers ready before any binary replay or live PTY output during concurrent streaming', async () => {
    const noisyAdapter: PtyCliAdapter = {
      id: 'claude',
      supportsModelFlag: false,
      supportsResume: false,
      detectAvailability: async () => ({ available: true, version: 'mock' }),
      buildPtyLaunchConfig: ({ cwd }) => ({
        command: process.execPath,
        args: [
          '-e',
          'let i = 0; const t = setInterval(() => { process.stdout.write("LINE_" + (++i) + "\\r\\n"); if (i >= 20) { clearInterval(t); setTimeout(() => process.exit(0), 200); } }, 5);',
        ],
        cwd,
        env: { ...process.env } as Record<string, string>,
      }),
    };
    sessions.registerAdapter(noisyAdapter);
    const info = sessions.createSession('claude', process.cwd(), 80, 24);
    const ticket = auth.issueWsTicket(info.sessionId);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=${info.sessionId}&ticket=${ticket}`, {
      origin: `http://127.0.0.1:${port}`,
    });

    const events: Array<{ kind: 'json'; type: string } | { kind: 'binary'; text: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for PTY output')), 5000);
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const text = Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
          events.push({ kind: 'binary', text });
          const combined = events
            .filter((e): e is { kind: 'binary'; text: string } => e.kind === 'binary')
            .map((e) => e.text)
            .join('');
          if (combined.includes('LINE_20')) {
            clearTimeout(timeout);
            resolve();
          }
        } else {
          const msg = JSON.parse(data.toString()) as { type: string };
          events.push({ kind: 'json', type: msg.type });
        }
      });
    });

    const firstReadyIdx = events.findIndex((e) => e.kind === 'json' && e.type === 'ready');
    const firstBinaryIdx = events.findIndex((e) => e.kind === 'binary');
    expect(firstReadyIdx).toBe(0);
    expect(firstBinaryIdx).toBeGreaterThan(firstReadyIdx);

    const combinedText = events
      .filter((e): e is { kind: 'binary'; text: string } => e.kind === 'binary')
      .map((e) => e.text)
      .join('');
    expect(combinedText).toContain('LINE_1');
    expect(combinedText).toContain('LINE_20');

    ws.close();
    sessions.killSession(info.sessionId);
  });

  it('handles ws2 takeover cleanly while ws1 is mid-attach (snapshotAsync)', async () => {
    const streamingAdapter: PtyCliAdapter = {
      id: 'claude',
      supportsModelFlag: false,
      supportsResume: false,
      detectAvailability: async () => ({ available: true, version: 'mock' }),
      buildPtyLaunchConfig: ({ cwd }) => ({
        command: process.execPath,
        args: [
          '-e',
          'let i = 0; const t = setInterval(() => { process.stdout.write("TAKEOVER_LINE_" + (++i) + "\\r\\n"); if (i >= 15) { clearInterval(t); setTimeout(() => process.exit(0), 300); } }, 10);',
        ],
        cwd,
        env: { ...process.env } as Record<string, string>,
      }),
    };
    sessions.registerAdapter(streamingAdapter);
    const info = sessions.createSession('claude', process.cwd(), 80, 24);

    const ticket1 = auth.issueWsTicket(info.sessionId);
    const ticket2 = auth.issueWsTicket(info.sessionId);

    // Open ws1 and immediately open ws2 as soon as ws1 upgrades (mid-snapshotAsync)
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=${info.sessionId}&ticket=${ticket1}`, {
      origin: `http://127.0.0.1:${port}`,
    });

    const ws1Closed = new Promise<number>((resolve) => {
      ws1.on('close', (code) => resolve(code));
    });

    const ws2 = await new Promise<WebSocket>((resolve) => {
      ws1.once('open', () => {
        const second = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=${info.sessionId}&ticket=${ticket2}`, {
          origin: `http://127.0.0.1:${port}`,
        });
        resolve(second);
      });
    });

    const ws2Events: Array<{ kind: 'json'; type: string } | { kind: 'binary'; text: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for ws2 output')), 5000);
      ws2.on('message', (data, isBinary) => {
        if (isBinary) {
          const text = Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
          ws2Events.push({ kind: 'binary', text });
          const combined = ws2Events
            .filter((e): e is { kind: 'binary'; text: string } => e.kind === 'binary')
            .map((e) => e.text)
            .join('');
          if (combined.includes('TAKEOVER_LINE_15')) {
            clearTimeout(timeout);
            resolve();
          }
        } else {
          const msg = JSON.parse(data.toString()) as { type: string };
          ws2Events.push({ kind: 'json', type: msg.type });
        }
      });
    });

    expect(await ws1Closed).toBe(WS_CLOSE_CODES.TAKEN_OVER);
    const readyIdx = ws2Events.findIndex((e) => e.kind === 'json' && e.type === 'ready');
    const firstBinIdx = ws2Events.findIndex((e) => e.kind === 'binary');
    expect(readyIdx).toBe(0);
    expect(firstBinIdx).toBeGreaterThan(readyIdx);

    const combinedText = ws2Events
      .filter((e): e is { kind: 'binary'; text: string } => e.kind === 'binary')
      .map((e) => e.text)
      .join('');
    expect(combinedText).toContain('TAKEOVER_LINE_15');

    ws2.close();
    sessions.killSession(info.sessionId);
  });

  it('keeps the session alive after an abrupt drop and replays the screen on reconnect', async () => {
    sessions.registerAdapter({
      id: 'claude',
      supportsModelFlag: false,
      supportsResume: false,
      detectAvailability: async () => ({ available: true, version: 'mock' }),
      buildPtyLaunchConfig: ({ cwd }) => ({
        command: process.execPath,
        args: ['-e', 'console.log("BEFORE_DROP"); setTimeout(() => console.log("DURING_DROP"), 1200); setTimeout(() => {}, 10000);'],
        cwd,
        env: { ...process.env } as Record<string, string>,
      }),
    });
    const info = sessions.createSession('claude', process.cwd(), 80, 24);
    const open = () =>
      new WebSocket(
        `ws://127.0.0.1:${port}/ws?sessionId=${info.sessionId}&ticket=${auth.issueWsTicket(info.sessionId)}`,
        { origin: `http://127.0.0.1:${port}` }
      );
    const waitFor = (ws: WebSocket, text: string) =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${text}`)), 5000);
        let seen = '';
        ws.on('message', (data, isBinary) => {
          if (!isBinary) return;
          seen += data.toString();
          if (seen.includes(text)) {
            clearTimeout(timeout);
            resolve();
          }
        });
      });

    const ws1 = open();
    await waitFor(ws1, 'BEFORE_DROP');
    ws1.terminate();
    await expect.poll(() => sessions.getSession(info.sessionId)?.state).toBe('detached');
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const ws2 = open();
    await Promise.all([waitFor(ws2, 'BEFORE_DROP'), waitFor(ws2, 'DURING_DROP')]);
    expect(sessions.getSession(info.sessionId)?.state).toBe('running');
    ws2.close();
    sessions.killSession(info.sessionId);
  });
});

it('handles a fast exit, an immediate double close and four PTYs with children at shutdown', async () => {
  const fixture = temporaryRegistry();
  const { registry } = fixture;
  const manager = new PtySessionManager(registry, 4);
  const children = new Set<number>();
  const output = new Map<string, string>();
  const stopListening = manager.onSessionData((info, data) => {
    const text = (output.get(info.sessionId) || '') + data;
    output.set(info.sessionId, text);
    const match = text.match(/CHILD=(\d+)/);
    if (match) children.add(Number(match[1]));
  });
  const parents: number[] = [];
  const record = registry.register.bind(registry);
  registry.register = (id, pid) => {
    parents.push(pid);
    return record(id, pid);
  };
  const create = (script: string) => {
    manager.registerAdapter({
      id: 'codex', supportsModelFlag: false, supportsResume: false,
      detectAvailability: async () => ({ available: true }),
      buildPtyLaunchConfig: ({ cwd }) => ({
        command: process.execPath, args: ['-e', script], cwd, env: { ...process.env } as Record<string, string>,
      }),
    });
    return manager.createSession('codex', process.cwd(), 80, 24);
  };
  try {
    const fast = create('process.exit(0)');
    const closed = create('setTimeout(() => {}, 15000)');
    manager.killSession(closed.sessionId);
    manager.killSession(closed.sessionId);
    for (const item of [fast, closed]) {
      await expect.poll(() => manager.getSession(item.sessionId)?.state, { timeout: 5000 }).toBe('exited');
    }
    const script = `const child = require('node:child_process').spawn(process.execPath,
      ['-e', 'setTimeout(() => {}, 15000)'], { windowsHide: true, stdio: 'inherit' });
      console.log('CHILD=' + child.pid);`.replace(/\s+/g, ' ');
    for (let i = 0; i < 4; i++) create(script);
    await expect.poll(() => children.size, { timeout: 6000 }).toBe(4);
    await manager.killAll();
    expect(manager.listSessions().every(item => item.state === 'exited')).toBe(true);
    for (const pid of [...parents, ...children]) expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    stopListening();
    await manager.killAll();
    fixture.dispose();
  }
}, 20_000);
