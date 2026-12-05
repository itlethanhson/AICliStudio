import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { WS_CLOSE_CODES } from '../../shared/src/protocol.js';
import type { PtyCliAdapter } from '../../server/src/adapters/PtyCliAdapter.js';
import { ProcessRegistry } from '../../server/src/pty/processRegistry.js';
import { PtySessionManager } from '../../server/src/pty/PtySessionManager.js';
import { AuthService } from '../../server/src/security/auth.js';
import { WsGateway } from '../../server/src/ws/WsGateway.js';

describe('WsGateway & PtySessionManager Lifecycle', () => {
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
    sessions = new PtySessionManager(new ProcessRegistry(), 2);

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
    sessions.killAll();
    gateway.close();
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
    ws2.close();
    sessions.killSession(info.sessionId);
  });
});
