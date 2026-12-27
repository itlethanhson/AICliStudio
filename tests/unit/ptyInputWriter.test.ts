import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPtyInputWriter } from '../../server/src/pty/ptyInputWriter.js';

describe('createPtyInputWriter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('decodes multi-byte Vietnamese UTF-8 split across Buffer chunks without corruption', () => {
    const written: string[] = [];
    const writer = createPtyInputWriter('claude', (text) => written.push(text), 15);

    const full = Buffer.from('Xin chào tiếng Việt được hỗ trợ', 'utf8');
    // Split right in the middle of a 3-byte UTF-8 character
    const splitAt = full.indexOf('ế') + 1;
    writer.write(full.subarray(0, splitAt));
    writer.write(full.subarray(splitAt));

    expect(written.join('')).toBe('Xin chào tiếng Việt được hỗ trợ');
    expect(written.join('')).not.toContain('\uFFFD');
    writer.dispose();
  });

  it('paces Backspace + non-ASCII Vietnamese sequences for claude while preserving FIFO order', () => {
    vi.useFakeTimers();
    const written: string[] = [];
    const writer = createPtyInputWriter('claude', (text) => written.push(text), 15);

    writer.write(Buffer.from('\x7f\x7f\x7fếng', 'utf8'));
    writer.write(Buffer.from(' Việt', 'utf8'));

    // Backspaces flush immediately; non-ASCII replacement waits 15ms; trailing text stays in FIFO order
    expect(written).toEqual(['\x7f\x7f\x7f']);

    vi.advanceTimersByTime(15);
    expect(written).toEqual(['\x7f\x7f\x7f', 'ếng', ' Việt']);
    writer.dispose();
  });

  it('paces Backspace followed closely by a separate non-ASCII frame for claude', () => {
    vi.useFakeTimers();
    const written: string[] = [];
    const writer = createPtyInputWriter('claude', (text) => written.push(text), 15);

    writer.write(Buffer.from('\x7f\x7f', 'utf8'));
    writer.write(Buffer.from('ư', 'utf8'));

    expect(written).toEqual(['\x7f\x7f']);
    vi.advanceTimersByTime(15);
    expect(written).toEqual(['\x7f\x7f', 'ư']);
    writer.dispose();
  });

  it('writes Backspace + Vietnamese immediately without pacing for codex and agy', () => {
    const written: string[] = [];
    const writer = createPtyInputWriter('codex', (text) => written.push(text), 15);

    writer.write(Buffer.from('\x7f\x7f\x7fếng', 'utf8'));
    expect(written).toEqual(['\x7f\x7f\x7fếng']);
    writer.dispose();
  });

  it.each(['codex', 'claude', 'agy'] as const)('keeps a lone Esc apart from the input that follows on %s', (cli) => {
    vi.useFakeTimers();
    const written: string[] = [];
    const writer = createPtyInputWriter(cli, (text) => written.push(text));

    writer.write(Buffer.from('\x1b'));
    writer.write(Buffer.from('\x1b[I'));
    writer.write(Buffer.from('a'));
    expect(written).toEqual(['\x1b']);
    vi.advanceTimersByTime(60);
    expect(written).toEqual(['\x1b', '\x1b[I', 'a']);

    // Two Esc presses stay two presses; whole sequences and later input are not delayed.
    writer.write(Buffer.from('\x1b'));
    writer.write(Buffer.from('\x1b'));
    writer.write(Buffer.from('b'));
    vi.advanceTimersByTime(60);
    expect(written.slice(3)).toEqual(['\x1b', '\x1b']);
    vi.advanceTimersByTime(60);
    expect(written.slice(5)).toEqual(['b']);
    writer.write(Buffer.from('\x1b[A'));
    writer.write(Buffer.from('c'));
    expect(written.slice(6)).toEqual(['\x1b[A', 'c']);
    writer.dispose();
  });

  it('cancels pending paced writes when disposed', () => {
    vi.useFakeTimers();
    const written: string[] = [];
    const writer = createPtyInputWriter('claude', (text) => written.push(text), 15);

    writer.write(Buffer.from('\x7fá', 'utf8'));
    expect(written).toEqual(['\x7f']);

    writer.dispose();
    vi.advanceTimersByTime(50);
    expect(written).toEqual(['\x7f']);
  });
});
