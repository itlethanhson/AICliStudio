import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import { logger } from '../logger/logger.js';

interface WsTicketRecord {
  sessionId: string;
  expiresAt: number;
}

export class AuthService {
  readonly sessionToken: string;
  private readonly port: number;
  private readonly tickets = new Map<string, WsTicketRecord>();

  constructor(port: number, tokenOverride?: string, private readonly viteDev = false) {
    this.port = port;
    this.sessionToken = tokenOverride ?? crypto.randomBytes(32).toString('hex');
  }

  isValidHost(hostHeader: string | undefined): boolean {
    if (!hostHeader) return false;
    const normalized = hostHeader.toLowerCase();
    return normalized === `127.0.0.1:${this.port}` || normalized === `localhost:${this.port}`;
  }

  isValidOrigin(originHeader: string | undefined, requireOrigin: boolean): boolean {
    if (!originHeader) return !requireOrigin;
    const normalized = originHeader.toLowerCase();
    if (this.viteDev && normalized === 'http://127.0.0.1:5173') return true;
    return normalized === `http://127.0.0.1:${this.port}` || normalized === `http://localhost:${this.port}`;
  }

  private constantTimeTokenEqual(candidate: string | undefined): boolean {
    if (!candidate) return false;
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(this.sessionToken, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  requireHttpAuth = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.isValidHost(req.headers.host)) {
      logger.security('Rejected HTTP request with invalid Host header', { host: req.headers.host });
      res.status(403).json({ error: 'FORBIDDEN_HOST' });
      return;
    }

    const origin = req.headers.origin;
    if (origin && !this.isValidOrigin(origin, true)) {
      logger.security('Rejected HTTP request with invalid Origin header', { origin });
      res.status(403).json({ error: 'FORBIDDEN_ORIGIN' });
      return;
    }

    const token = req.header('X-AICli-Token');
    if (!this.constantTimeTokenEqual(token)) {
      logger.security('Rejected HTTP request with invalid or missing X-AICli-Token');
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const contentType = req.headers['content-type'] ?? '';
      if (req.headers['content-length'] && req.headers['content-length'] !== '0' && !contentType.includes('application/json')) {
        res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE' });
        return;
      }
    }

    next();
  };

  issueWsTicket(sessionId: string): string {
    this.pruneExpiredTickets();
    const ticket = crypto.randomBytes(24).toString('hex');
    this.tickets.set(ticket, {
      sessionId,
      expiresAt: Date.now() + 30_000,
    });
    return ticket;
  }

  consumeWsTicket(ticket: string | null, sessionId: string | null): boolean {
    this.pruneExpiredTickets();
    if (!ticket || !sessionId) return false;
    const record = this.tickets.get(ticket);
    if (!record) return false;
    this.tickets.delete(ticket); // One-time use
    if (record.expiresAt < Date.now()) return false;
    return record.sessionId === sessionId;
  }

  validateWsUpgrade(req: IncomingMessage): { ok: true; sessionId: string } | { ok: false; code: number; reason: string } {
    if (!this.isValidHost(req.headers.host)) {
      logger.security('Rejected WS upgrade with invalid Host', { host: req.headers.host });
      return { ok: false, code: 4403, reason: 'FORBIDDEN_HOST' };
    }
    if (!this.isValidOrigin(req.headers.origin, true)) {
      logger.security('Rejected WS upgrade with invalid Origin', { origin: req.headers.origin });
      return { ok: false, code: 4403, reason: 'FORBIDDEN_ORIGIN' };
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const ticket = url.searchParams.get('ticket');
    const sessionId = url.searchParams.get('sessionId');
    if (!this.consumeWsTicket(ticket, sessionId)) {
      logger.security('Rejected WS upgrade with invalid/expired ticket', { sessionId });
      return { ok: false, code: 4401, reason: 'UNAUTHORIZED' };
    }

    return { ok: true, sessionId: sessionId! };
  }

  private pruneExpiredTickets(): void {
    const now = Date.now();
    for (const [k, v] of this.tickets.entries()) {
      if (v.expiresAt < now) this.tickets.delete(k);
    }
  }
}
