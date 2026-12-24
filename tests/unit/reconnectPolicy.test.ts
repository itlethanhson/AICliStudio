import { describe, expect, it } from 'vitest';
import { reconnectDelayMs, shouldReconnect } from '../../client/src/terminal/reconnectPolicy.js';
import { PROTOCOL_LIMITS, WS_CLOSE_CODES } from '../../shared/src/protocol.js';

describe('terminal reconnect policy', () => {
  it('backs off exponentially and caps the delay', () => {
    expect([0, 1, 2, 3, 4, 5, 500].map(reconnectDelayMs)).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
  });

  it('retries unexpected drops only', () => {
    expect(shouldReconnect(1006, false)).toBe(true);
    expect(shouldReconnect(WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, false)).toBe(true);
    for (const code of [1000, 1001, 1008, WS_CLOSE_CODES.TAKEN_OVER]) {
      expect(shouldReconnect(code, false)).toBe(false);
    }
    expect(shouldReconnect(1006, true)).toBe(false);
  });

  it('keeps a detached session alive much longer than the slowest retry', () => {
    expect(PROTOCOL_LIMITS.GRACE_PERIOD_MS).toBeGreaterThan(reconnectDelayMs(500) * 10);
  });
});
