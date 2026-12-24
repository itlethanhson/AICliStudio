import { WS_CLOSE_CODES } from '@aiclistudio/shared';

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 10_000;

/** Exponential backoff: 0.5s, 1s, 2s, 4s, 8s, then every 10s. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(Math.max(0, attempt), 10));
}

/**
 * Only unexpected drops are worth retrying. Normal closes, server shutdown,
 * a missing session (1008) and a takeover by another window are final.
 */
export function shouldReconnect(closeCode: number, sessionExited: boolean): boolean {
  if (sessionExited) return false;
  return (
    closeCode !== 1000 &&
    closeCode !== 1001 &&
    closeCode !== 1008 &&
    closeCode !== WS_CLOSE_CODES.TAKEN_OVER
  );
}
