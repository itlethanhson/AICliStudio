import { describe, expect, it } from 'vitest';
import { HeadlessScreenBuffer } from '../../server/src/pty/HeadlessScreenBuffer.js';
import { formatCliQuota, formatDuration, formatReset, lastReply, menuIdentity, tidyScreen } from '../../server/src/services/telegramFormat.js';

describe('telegramFormat', () => {
  it('reads the drawn screen, not the raw stream, and joins wrapped rows', async () => {
    const buf = new HeadlessScreenBuffer(20, 6);
    for (let i = 1; i <= 5; i++) buf.write(`\x1b[1;1H\x1b[KThinking ${i}s`);
    buf.write('\x1b[1;1H\x1b[KFixed\x1b[1Ctwo\x1b[1Cfiles\r\n' + 'x'.repeat(30) + '\r\n');
    expect(await buf.recentText(50)).toBe(`Fixed two files\n${'x'.repeat(30)}`);
    expect(buf.bracketedPaste).toBe(false);
    buf.write('\x1b[?2004h');
    await buf.recentText(1);
    expect(buf.bracketedPaste).toBe(true);
    for (let i = 0; i < 20; i++) buf.write(`row ${i}\r\n`);
    expect(await buf.recentText(30)).toContain('row 3\n');
    buf.dispose();
    expect(await buf.recentText(5)).toBe('');
  });

  it('takes the answer between the last prompt and the input box', () => {
    expect(lastReply('❯ first\nold answer\n❯ second\n● new\n> quoted\n─────\n❯ \n─────\n ? for shortcuts')).toBe('● new\n> quoted');
    expect(lastReply('> ask\nanswer\n> ')).toBe('answer');
    expect(lastReply('no marker here')).toBe('no marker here');
    expect(tidyScreen('╭────╮\na\n\n\n\nb\n╰────╯')).toBe('a\n\nb');
  });

  it('ignores timers in status lines but not a different command', () => {
    const menu = (status: string, cmd: string) => `${status}\n${cmd}\n❯ 1. Yes\n  2. No`;
    expect(menuIdentity(menu('✻ Working (5s)', 'rm a'))).toBe(menuIdentity(menu('✶ Working (1m 6s)', 'rm a')));
    expect(menuIdentity(menu('', 'sleep 5s'))).not.toBe(menuIdentity(menu('', 'sleep 50s')));
    expect(menuIdentity(menu('', 'rm a'))).not.toBe(menuIdentity(menu('', 'rm b')));
  });

  it('formats quota, reset times and durations', () => {
    const now = Date.parse('2026-12-27T00:00:00Z');
    const quota = [
      { key: 'five_hour' as const, usedPercentage: 12.4, resetsAt: '2026-12-27T02:30:00Z', capturedAt: '2026-12-27T00:00:00Z' },
      { key: 'seven_day' as const, usedPercentage: null, resetsAt: '2026-12-26T00:00:00Z', capturedAt: '2026-12-25T00:00:00Z' },
    ];
    const text = formatCliQuota('Codex', { plan: null, quota, accounts: [] }, now);
    expect(text).toContain('đã dùng <code>12%</code>, hồi sau 2g 30p');
    expect(text).toContain('7 ngày: đã hồi');
    expect(formatReset('2026-12-26T00:00:00Z', now)).toBe('đã tới giờ hồi');
    expect([formatDuration(9_400), formatDuration(65_000), formatDuration(3_720_000)]).toEqual(['9 giây', '1 phút 5 giây', '1 giờ 2 phút']);
  });
});
