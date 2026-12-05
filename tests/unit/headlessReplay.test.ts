import { describe, expect, it } from 'vitest';
import { HeadlessScreenBuffer } from '../../server/src/pty/HeadlessScreenBuffer.js';

describe('HeadlessScreenBuffer (@xterm/headless replay)', () => {
  it('collapses carriage-return spinner updates into final clean screen state', async () => {
    const buf = new HeadlessScreenBuffer(80, 24);
    buf.write('Loading 10%\rLoading 50%\rLoading 100% — Hoàn tất!\r\n');
    const snap = (await buf.snapshotAsync()).toString('utf8');
    expect(snap).toContain('Loading 100% — Hoàn tất!');
    expect(snap).not.toContain('Loading 10%');
    expect(snap).not.toContain('Loading 50%');
    buf.dispose();
  });

  it('preserves ANSI colors and alternate screen buffer state across resize', async () => {
    const buf = new HeadlessScreenBuffer(80, 24);
    buf.write('\x1b[?1049h\x1b[2J\x1b[1;1H\x1b[32mCodex TUI Ready\x1b[0m');
    buf.resize(100, 30);
    const snap = (await buf.snapshotAsync()).toString('utf8');
    expect(snap).toContain('Codex TUI Ready');
    expect(snap).toContain('\x1b[?1049h');
    buf.dispose();
  });
});
