import { visibleTerminalText } from '@aiclistudio/shared';
import os from 'node:os';
import xtermHeadless from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';

const { Terminal: HeadlessTerminal } = xtermHeadless;

/** e.g. 19045 from "10.0.19045". Before 21376, ConPTY needs reflow off and its own wrap detection. */
export const WINDOWS_BUILD =
  process.platform === 'win32' ? Number(os.release().split('.')[2]) || undefined : undefined;

export class HeadlessScreenBuffer {
  private readonly term: InstanceType<typeof HeadlessTerminal>;
  private readonly serializeAddon: SerializeAddon;
  private pending = 0;
  private disposed = false;

  constructor(cols: number, rows: number, scrollback = 20000) {
    this.term = new HeadlessTerminal({
      cols,
      rows,
      scrollback,
      allowProposedApi: true,
      windowsPty: { backend: 'conpty', buildNumber: WINDOWS_BUILD },
    });
    this.serializeAddon = new SerializeAddon();
    const unicode11Addon = new Unicode11Addon();
    this.term.loadAddon(this.serializeAddon as unknown as Parameters<typeof this.term.loadAddon>[0]);
    this.term.loadAddon(unicode11Addon as unknown as Parameters<typeof this.term.loadAddon>[0]);
    this.term.unicode.activeVersion = '11';
  }

  write(data: string | Uint8Array): void {
    if (this.disposed) return;
    this.pending++;
    this.term.write(data, () => { this.pending--; });
  }

  visibleScreen(): string | null {
    return this.disposed || this.pending ? null : visibleTerminalText(this.term);
  }

  /** The last rendered lines, scrollback included, with soft-wrapped rows joined. */
  recentText(maxRows: number): Promise<string> {
    if (this.disposed) return Promise.resolve('');
    return new Promise((resolve) => {
      this.term.write('', () => {
        const buf = this.term.buffer.active;
        const lines: string[] = [];
        for (let i = Math.max(0, buf.length - maxRows); i < buf.length; i++) {
          const line = buf.getLine(i);
          if (!line) continue;
          const wrapped = buf.getLine(i + 1)?.isWrapped ?? false;
          const text = line.translateToString(!wrapped);
          if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
          else lines.push(text);
        }
        resolve(lines.map((l) => l.trimEnd()).join('\n').trimEnd());
      });
    });
  }

  /** True when the CLI asked for pasted text to be marked, so its newlines do not act as Enter. */
  get bracketedPaste(): boolean {
    return !this.disposed && this.term.modes.bracketedPasteMode;
  }

  resize(cols: number, rows: number): void {
    if (this.disposed) return;
    try {
      this.term.resize(cols, rows);
    } catch {
      // Ignore invalid resize
    }
  }

  snapshot(): Buffer {
    if (this.disposed) return Buffer.alloc(0);
    const serialized = this.serializeAddon.serialize({ scrollback: 20000 });
    return Buffer.from(serialized, 'utf8');
  }

  snapshotAsync(): Promise<Buffer> {
    if (this.disposed) return Promise.resolve(Buffer.alloc(0));
    return new Promise((resolve) => {
      this.term.write('', () => {
        resolve(this.snapshot());
      });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.term.dispose();
    } catch {
      // Ignore
    }
  }
}
