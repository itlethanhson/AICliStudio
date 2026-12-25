import http from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { createServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import { expect, it } from 'vitest';
import config from '../../client/vite.config.js';
import { AuthService } from '../../server/src/security/auth.js';

it('proxies HTTP and one-time WebSocket tickets while preserving Origin', async () => {
  const app = express();
  const backend = http.createServer(app);
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const port = (backend.address() as { port: number }).port;
  const auth = new AuthService(port, 'dev-test', true);
  const origin = 'http://127.0.0.1:5173';
  app.post('/api/ws-ticket', auth.requireHttpAuth, (req, res) => {
    res.json({ ticket: auth.issueWsTicket('test'), host: req.headers.host, origin: req.headers.origin });
  });
  const sockets = new WebSocketServer({ noServer: true });
  backend.on('upgrade', (req, socket, head) => {
    if (!auth.validateWsUpgrade(req).ok) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => ws.send(req.headers.origin!));
  });

  // Use the application's proxy options with ephemeral ports for parallel test runs.
  const proxy = Object.fromEntries(Object.entries(config.server!.proxy!).map(([route, value]) => {
    const options = typeof value === 'string' ? { target: value } : value;
    return [route, { ...options, target: String(options.target).replace(':3456', ':' + port) }];
  }));
  const vite = await createServer({
    configFile: false, logLevel: 'silent', appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, hmr: false, proxy },
  });
  try {
    await vite.listen();
    const frontPort = (vite.httpServer!.address() as { port: number }).port;
    const post = (from: string, token = 'dev-test') => fetch(`http://127.0.0.1:${frontPort}/api/ws-ticket`, {
      method: 'POST', headers: { Origin: from, ...(token ? { 'X-AICli-Token': token } : {}) },
    });
    const response = await post(origin);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.host).toBe('127.0.0.1:' + port);
    expect(data.origin).toBe(origin);
    expect((await post(origin, '')).status).toBe(401);
    expect((await post('https://evil.com')).status).toBe(403);
    const connect = (from: string) => new WebSocket(
      `ws://127.0.0.1:${frontPort}/ws?sessionId=test&ticket=${data.ticket}`, { origin: from }
    );
    await expect(once(connect('https://evil.com'), 'open')).rejects.toThrow();
    const socket = connect(origin);
    const [message] = await once(socket, 'message');
    socket.close();
    expect(String(message)).toBe(origin);
    await expect(once(connect(origin), 'open')).rejects.toThrow();
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await vite.close();
    backend.close();
  }
}, 15000);
