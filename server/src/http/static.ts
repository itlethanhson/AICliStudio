import path from 'node:path';
import express, { type Express } from 'express';
import type { AuthService } from '../security/auth.js';

export function mountStaticClient(app: Express, clientDistDir: string, port: number, auth: AuthService): void {
  app.use((req, res, next) => {
    if (!auth.isValidHost(req.headers.host)) {
      res.status(403).send('Forbidden Host');
      return;
    }
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}; frame-ancestors 'none'`
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.use(express.static(clientDistDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}
