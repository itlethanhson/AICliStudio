import { describe, expect, it } from 'vitest';
import { HeadlessScreenBuffer, WINDOWS_BUILD } from '../../server/src/pty/HeadlessScreenBuffer.js';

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

  it.runIf(WINDOWS_BUILD !== undefined && WINDOWS_BUILD < 21376)(
    'keeps old output intact when the terminal narrows and widens again on Windows 10',
    async () => {
      const buf = new HeadlessScreenBuffer(40, 5);
      const lines = Array.from({ length: 20 }, (_, i) => `row-${i} `.padEnd(36, 'x'));
      buf.write(lines.join('\r\n'));
      await buf.snapshotAsync();
      buf.resize(20, 5);
      buf.resize(40, 5);
      const snap = (await buf.snapshotAsync()).toString('utf8');
      for (const line of lines) expect(snap.split(line).length - 1).toBe(1);
      buf.dispose();
    }
  );
});

it('does not expose an old permission dialog during redraw or from scrollback', async () => {
  const buf = new HeadlessScreenBuffer(80, 6);
  try {
    buf.write('❯ 1. Yes\r\n2. No');
    await buf.snapshotAsync();
    expect(buf.visibleScreen()).toContain('Yes');
    buf.write('\r\n'.repeat(10) + 'Done');
    expect(buf.visibleScreen()).toBeNull();
    await buf.snapshotAsync();
    expect(buf.visibleScreen()).not.toContain('Yes');
  } finally { buf.dispose(); }
});
