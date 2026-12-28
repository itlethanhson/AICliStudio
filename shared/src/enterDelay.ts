import type { CliId } from './protocol.js';

/** Chat CLIs need seconds before they change a file. Any other command line may run what it gets at once. */
export function isAiCli(cli: CliId): boolean {
  return cli === 'codex' || cli === 'claude' || cli === 'agy';
}

/**
 * Shortest safe wait between pasted text and Enter. Measured on Windows ConPTY with the real CLIs:
 * Claude takes Enter at once after a bracketed paste. Codex 0.180.0 reads a paste at about 3 characters
 * per ms, and an Enter that arrives before it is done, or up to about 120 ms after, becomes a new line.
 */
export function enterDelayMs(cli: CliId, length: number, bracketed: boolean): number {
  if (cli === 'codex') return 200 + Math.ceil(length * 0.3);
  if (cli === 'claude') return bracketed ? 40 : 200;
  return Math.min(120, 20 + Math.ceil(length / 80));
}

/** Codex redraws once it has read the paste. Enter is safe this long after that. */
export const CODEX_ENTER_GAP_MS = 150;
