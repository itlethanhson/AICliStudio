import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { PROTOCOL_LIMITS, WS_CLOSE_CODES, parseClientMsg } from '@aiclistudio/shared';
import { logger } from '../logger/logger.js';
import type { PtySessionManager } from '../pty/PtySessionManager.js';
import type { AuthService } from '../security/auth.js';

export class WsGateway {
  private readonly wss: WebSocketServer;
  private readonly connections = new Set<WebSocket>();

  constructor(
    server: Server,
    private readonly auth: AuthService,
    private readonly sessions: PtySessionManager,
    private readonly maxConcurrentWs: number
  ) {
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: PROTOCOL_LIMITS.MAX_WS_PAYLOAD_BYTES,
    });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      if (this.connections.size >= this.maxConcurrentWs) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        socket.destroy();
        return;
      }

      const authRes = this.auth.validateWsUpgrade(req);
      if (!authRes.ok) {
        const status = authRes.code === WS_CLOSE_CODES.UNAUTHORIZED ? '401 Unauthorized' : '403 Forbidden';
        socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
        socket.destroy();
        return;
      }

      const session = this.sessions.getSession(authRes.sessionId);
      if (!session) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws, authRes.sessionId);
      });
    });
  }

  private handleConnection(ws: WebSocket, sessionId: string): void {
    const session = this.sessions.getSession(sessionId);
    if (!session) {
      ws.close(1008, 'SESSION_NOT_FOUND');
      return;
    }

    this.connections.add(ws);
    void session.attach(ws);

    let lastPongAt = Date.now();
    let controlCount = 0;
    let controlWindowStart = Date.now();

    let lastTickAt = Date.now();
    const heartbeatTimer = setInterval(() => {
      const now = Date.now();
      if (now - lastTickAt > PROTOCOL_LIMITS.HEARTBEAT_INTERVAL_MS * 2) {
        // This process was suspended (machine sleep), so the missing pongs are not the client's fault
        lastPongAt = now;
      }
      lastTickAt = now;
      if (Date.now() - lastPongAt > PROTOCOL_LIMITS.HEARTBEAT_TIMEOUT_MS) {
        logger.warn('WS heartbeat timeout', { sessionId });
        ws.close(WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, 'HEARTBEAT_TIMEOUT');
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, PROTOCOL_LIMITS.HEARTBEAT_INTERVAL_MS);

    ws.on('pong', () => {
      lastPongAt = Date.now();
    });

    ws.on('message', (data, isBinary) => {
      if (!session.isController(ws)) return;
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        session.writeInput(buf);
        return;
      }

      const now = Date.now();
      if (now - controlWindowStart >= 1000) {
        controlWindowStart = now;
        controlCount = 0;
      }
      controlCount++;
      if (controlCount > PROTOCOL_LIMITS.MAX_CONTROL_MSG_PER_SEC) {
        logger.warn('WS control message rate limit exceeded', { sessionId });
        return;
      }

      const msg = parseClientMsg(data.toString());
      if (!msg) {
        logger.warn('Ignored invalid WS control message', { sessionId });
        return;
      }

      switch (msg.type) {
        case 'resize':
          session.resize(msg.cols, msg.rows);
          break;
        case 'flow':
          session.setClientPaused(msg.action === 'pause');
          break;
        case 'ping':
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
          }
          break;
        case 'kill':
          session.kill();
          break;
      }
    });

    ws.on('close', () => {
      clearInterval(heartbeatTimer);
      this.connections.delete(ws);
      session.detach(ws);
    });

    ws.on('error', () => {
      clearInterval(heartbeatTimer);
      this.connections.delete(ws);
      session.detach(ws);
    });
  }

  close(): void {
    for (const ws of this.connections) {
      ws.close(1001, 'SERVER_SHUTDOWN');
    }
    this.wss.close();
  }
}
