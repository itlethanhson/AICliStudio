import { StringDecoder } from 'node:string_decoder';
import type { CliId } from '@aiclistudio/shared';

export interface PtyInputWriter {
  write(buf: Buffer): void;
  dispose(): void;
}

interface QueuedChunk {
  text: string;
  delayMs: number;
}

// ConPTY and TUIs read an Esc that is directly followed by more input as one sequence,
// so the key press is lost. TUIs wait about 50 ms before they accept a lone Esc.
const ESC_PACE_MS = 60;

const BACKSPACE_END_RE = /[\x7f\b]$/;
const STARTS_NON_ASCII_RE = /^[^\x00-\x7f]/;
const HAS_BACKSPACE_RE = /[\x7f\b]/;
const HAS_NON_ASCII_RE = /[^\x00-\x7f]/;

/**
 * Decodes incoming UTF-8 binary frames safely across chunk boundaries and,
 * for Claude Code CLI on Windows ConPTY, paces Backspace + non-ASCII sequences
 * (e.g. Unikey/EVKey Telex/VNI) so Ink TUI does not drop or scramble Vietnamese diacritics.
 * For every CLI, input after a lone Esc waits so that Esc stays a key press of its own.
 */
export function createPtyInputWriter(
  cli: CliId,
  writeRaw: (text: string) => void,
  paceMs = 15
): PtyInputWriter {
  const decoder = new StringDecoder('utf8');
  const queue: QueuedChunk[] = [];
  let timer: NodeJS.Timeout | null = null;
  let lastBackspaceAt = 0;
  let lastEscAt = 0;

  const emitNow = (text: string) => {
    if (!text) return;
    writeRaw(text);
    lastEscAt = text === '\x1b' ? Date.now() : 0;
    if (BACKSPACE_END_RE.test(text)) {
      lastBackspaceAt = Date.now();
    } else {
      lastBackspaceAt = 0;
    }
  };

  const scheduleNext = () => {
    if (timer || queue.length === 0) return;
    const next = queue[0];
    if (next.delayMs <= 0) {
      queue.shift();
      emitNow(next.text);
      scheduleNext();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      const item = queue.shift();
      if (item) {
        emitNow(item.text);
      }
      scheduleNext();
    }, next.delayMs);
  };

  const enqueue = (text: string, delayMs: number) => {
    if (!text) return;
    const last = queue.at(-1);
    const afterEsc = last ? last.text === '\x1b' : Date.now() - lastEscAt < ESC_PACE_MS;
    if (afterEsc) delayMs = Math.max(delayMs, ESC_PACE_MS);
    if (queue.length === 0 && !timer && delayMs <= 0) {
      emitNow(text);
      return;
    }
    queue.push({ text, delayMs });
    scheduleNext();
  };

  return {
    write(buf: Buffer): void {
      const text = decoder.write(buf);
      if (!text) return;

      if (cli !== 'claude' || text.startsWith('\x1b[200~')) {
        enqueue(text, 0);
        return;
      }

      if (HAS_BACKSPACE_RE.test(text) && HAS_NON_ASCII_RE.test(text)) {
        // Split runs of Backspace (\x7f or \b) from following text when non-ASCII is present
        const parts = text.split(/([\x7f\b]+)/).filter(Boolean);
        let prevWasBackspace = false;
        for (const part of parts) {
          const isBs = /^[\x7f\b]+$/.test(part);
          if (isBs) {
            enqueue(part, 0);
            prevWasBackspace = true;
          } else {
            const delay = prevWasBackspace && STARTS_NON_ASCII_RE.test(part) ? paceMs : 0;
            enqueue(part, delay);
            prevWasBackspace = false;
          }
        }
        return;
      }

      const recentlyBackspaced =
        lastBackspaceAt > 0 && Date.now() - lastBackspaceAt < Math.max(25, paceMs * 2);
      if (recentlyBackspaced && STARTS_NON_ASCII_RE.test(text)) {
        enqueue(text, paceMs);
        return;
      }

      enqueue(text, 0);
    },

    dispose(): void {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      queue.length = 0;
      decoder.end();
    },
  };
}
