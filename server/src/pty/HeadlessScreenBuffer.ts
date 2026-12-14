import xtermHeadless from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';

const { Terminal: HeadlessTerminal } = xtermHeadless;

export class HeadlessScreenBuffer {
  private readonly term: InstanceType<typeof HeadlessTerminal>;
  private readonly serializeAddon: SerializeAddon;
  private disposed = false;

  constructor(cols: number, rows: number, scrollback = 20000) {
    this.term = new HeadlessTerminal({
      cols,
      rows,
      scrollback,
      allowProposedApi: true,
      windowsPty: { backend: 'conpty' },
    });
    this.serializeAddon = new SerializeAddon();
    const unicode11Addon = new Unicode11Addon();
    this.term.loadAddon(this.serializeAddon as unknown as Parameters<typeof this.term.loadAddon>[0]);
    this.term.loadAddon(unicode11Addon as unknown as Parameters<typeof this.term.loadAddon>[0]);
    this.term.unicode.activeVersion = '11';
  }

  write(data: string | Uint8Array): void {
    if (this.disposed) return;
    this.term.write(data);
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
