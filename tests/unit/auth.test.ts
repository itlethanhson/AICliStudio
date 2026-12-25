import { describe, expect, it } from 'vitest';
import { AuthService } from '../../server/src/security/auth.js';

describe('AuthService', () => {
  const auth = new AuthService(3456, 'test-secret-token-0123456789abcdef');

  it('validates Host header strictly (anti-DNS rebinding)', () => {
    expect(auth.isValidHost('127.0.0.1:3456')).toBe(true);
    expect(auth.isValidHost('localhost:3456')).toBe(true);
    expect(auth.isValidHost('evil.com:3456')).toBe(false);
    expect(auth.isValidHost('127.0.0.1:9999')).toBe(false);
    expect(auth.isValidHost(undefined)).toBe(false);
  });

  it('validates Origin header strictly', () => {
    expect(auth.isValidOrigin('http://127.0.0.1:3456', true)).toBe(true);
    expect(auth.isValidOrigin('http://localhost:3456', true)).toBe(true);
    expect(auth.isValidOrigin('https://evil.com', true)).toBe(false);
    expect(auth.isValidOrigin(undefined, true)).toBe(false);
  });

  it('issues one-time WS ticket bound to sessionId', () => {
    const ticket = auth.issueWsTicket('sess-1');
    expect(auth.consumeWsTicket(ticket, 'sess-2')).toBe(false); // already consumed or wrong session
    const ticket2 = auth.issueWsTicket('sess-1');
    expect(auth.consumeWsTicket(ticket2, 'sess-1')).toBe(true);
    expect(auth.consumeWsTicket(ticket2, 'sess-1')).toBe(false); // one-time use
  });
});

it('allows only the configured loopback Vite origin during development', () => {
  const dev = new AuthService(3456, 'test', true);
  const production = new AuthService(3456, 'test');
  const origin = 'http://127.0.0.1:5173';
  expect(dev.isValidOrigin(origin, true)).toBe(true);
  expect(production.isValidOrigin(origin, true)).toBe(false);
  for (const service of [dev, production]) {
    expect(service.isValidHost('127.0.0.1:5173')).toBe(false);
    expect(service.isValidOrigin('http://localhost:5173', true)).toBe(false);
    expect(service.isValidOrigin('http://127.0.0.1:5174', true)).toBe(false);
    expect(service.isValidOrigin('https://evil.com', true)).toBe(false);
  }
});
