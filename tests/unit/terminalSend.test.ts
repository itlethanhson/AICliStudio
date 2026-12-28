import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTerminalSender } from '../../client/src/terminal/terminalSend.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function fixture(cli = 'agy') {
  const socket = { readyState: 1, send: vi.fn() };
  const sender = createTerminalSender(text => sender.input(text), cli);
  return { sender, socket };
}

it('blocks until ready and after takeover', async () => {
  const { sender, socket } = fixture();
  expect(await sender.prompt('a')).toBe('blocked');
  sender.setController(socket);
  socket.readyState = 0;
  expect(await sender.prompt('b')).toBe('blocked');
  socket.readyState = 1;
  sender.setController(null);
  expect(await sender.prompt('c')).toBe('blocked');
  expect(socket.send).not.toHaveBeenCalled();
});

it('sends UTF-8 and one delayed Enter, blocking overlapping prompts', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  const result = sender.prompt('tiếng Việt');
  expect(await sender.prompt('duplicate')).toBe('blocked');
  expect(socket.send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(120);
  expect(await result).toBe('sent');
  expect(socket.send.mock.calls.map(([data]) => new TextDecoder().decode(data))).toEqual(['tiếng Việt', '\r']);
});

it('cancels pending Enter across controller changes or disposal', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  const result = sender.prompt('first');
  sender.setController(null);
  const next = { readyState: 1, send: vi.fn() };
  sender.setController(next);
  expect(vi.getTimerCount()).toBe(0);
  expect(await result).toBe('uncertain');
  expect(next.send).not.toHaveBeenCalled();
});

it('stops when the socket closes during a paste', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  socket.send.mockImplementationOnce(() => { socket.readyState = 3; });
  const result = sender.prompt('ế'.repeat(100000));
  vi.advanceTimersByTime(120);
  expect(await result).toBe('uncertain');
  expect(socket.send).toHaveBeenCalledOnce();
});

it('never submits a truncated paste when a later frame fails', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  socket.send.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('send failed'); });
  const result = sender.prompt('ế'.repeat(100000));
  vi.advanceTimersByTime(120);
  expect(await result).toBe('uncertain');
  expect(socket.send).toHaveBeenCalledTimes(2);
});

it('waits for a slower checkpoint before Enter in a plain shell', async () => {
  const { sender, socket } = fixture('my-shell');
  sender.setController(socket);
  let finish!: () => void;
  const result = sender.prompt('first', () => new Promise<void>(resolve => { finish = resolve; }));
  expect(socket.send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(500);
  expect(socket.send).toHaveBeenCalledOnce();
  expect(await sender.prompt('duplicate')).toBe('blocked');
  finish();
  expect(await result).toBe('sent');
  expect(socket.send.mock.calls.map(([data]) => new TextDecoder().decode(data))).toEqual(['first', '\r']);
});

it('never sends Enter after takeover even when a pending checkpoint finishes', async () => {
  const { sender, socket } = fixture('my-shell');
  sender.setController(socket);
  let finish!: () => void;
  const result = sender.prompt('first', () => new Promise<void>(resolve => { finish = resolve; }));
  const next = { readyState: 1, send: vi.fn() };
  sender.setController(next);
  finish();
  vi.runAllTimers();
  expect(await result).toBe('uncertain');
  expect(socket.send).toHaveBeenCalledOnce();
  expect(next.send).not.toHaveBeenCalled();
});

it('retries a failed checkpoint without pasting a second copy', async () => {
  const { sender, socket } = fixture('my-shell');
  sender.setController(socket);
  await expect(sender.prompt('first', async () => { throw new Error('checkpoint'); })).rejects.toThrow('checkpoint');
  vi.runAllTimers();
  expect(socket.send).toHaveBeenCalledOnce();
  expect(await sender.prompt('different', async () => {})).toBe('pending-edit');
  const retry = sender.prompt('first', async () => {});
  await vi.runAllTimersAsync();
  expect(await retry).toBe('sent');
  expect(socket.send.mock.calls.map(([data]) => new TextDecoder().decode(data))).toEqual(['first', '\r']);
});

it('does not paste multiline input before checkpoint if the CLI cannot bracket it', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  await expect(sender.prompt('line\nnext', async () => { throw new Error('checkpoint'); })).rejects.toThrow();
  expect(socket.send).not.toHaveBeenCalled();
});

it('starts the paste timer immediately for bracketed multiline prompts and guards manual Enter', async () => {
  const socket = { readyState: 1, send: vi.fn() };
  const sender = createTerminalSender(text => sender.input(text), 'codex', () => true);
  sender.setController(socket);
  const result = sender.prompt('line\nnext', () => new Promise(resolve => setTimeout(resolve, 250)));
  expect(socket.send).toHaveBeenCalledOnce();
  expect(sender.input('\r')).toBe(false);
  sender.output();
  await vi.advanceTimersByTimeAsync(202);
  expect(socket.send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toBe('sent');
  expect(socket.send).toHaveBeenCalledTimes(2);
});

it.each(['codex', 'claude'])('keeps Enter outside the %s paste burst', async cli => {
  const frames: string[] = [];
  const sender = createTerminalSender(text => sender.input('\x1b[200~' + text + '\x1b[201~'), cli);
  sender.setController({ readyState: 1, send: data => frames.push(new TextDecoder().decode(data as Uint8Array)) });
  const result = sender.prompt('Dòng 1\rDòng 2');
  vi.advanceTimersByTime(150);
  expect(frames).toEqual(['\x1b[200~Dòng 1\rDòng 2\x1b[201~']);
  vi.runAllTimers();
  expect(await result).toBe('sent');
  expect(frames.slice(1)).toEqual(['\r']);
});

it('cancels Codex Enter if control changes during the post-paste wait', async () => {
  const socket = { readyState: 1, send: vi.fn() };
  const sender = createTerminalSender(text => sender.input(text), 'codex');
  sender.setController(socket);
  const result = sender.prompt('xin chào');
  vi.advanceTimersByTime(200);
  sender.setController(null);
  vi.runAllTimers();
  expect(await result).toBe('uncertain');
  expect(socket.send).toHaveBeenCalledOnce();
});

it('cancels the automatic Enter on a terminal interrupt, but not on focus reports', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  const result = sender.prompt('first');
  sender.input('\x1b[I');
  await vi.advanceTimersByTimeAsync(10);
  expect(await sender.prompt('second')).toBe('blocked');
  sender.input('\x03');
  expect(await result).toBe('uncertain');
  await vi.runAllTimersAsync();
  expect(socket.send.mock.calls.map(([data]) => new TextDecoder().decode(data))).toEqual(['first', '\x1b[I', '\x03']);
});

function quickFixture(cli: 'codex' | 'claude' | 'agy') {
  const frames: string[] = [];
  const sender = createTerminalSender(vi.fn(), cli);
  sender.setController({ readyState: 1, send: bytes => frames.push(new TextDecoder().decode(bytes as Uint8Array)) });
  return { sender, frames };
}

it.each(['codex', 'claude'] as const)('separates chat replies from Enter on %s', async cli => {
  const { sender, frames } = quickFixture(cli);
  for (const key of 'yn123') {
    sender.quickReply(key + '\r', 'qr-' + key, () => '› 1. Yes\nEsc to cancel\n› New chat');
    sender.quickReply(key + '\r', 'qr-' + key, () => '');
    expect(frames.splice(0)).toEqual([key]);
    await vi.advanceTimersByTimeAsync(350);
    expect(frames.splice(0)).toEqual(['\r']);
  }
  sender.quickReply('y\r', 'qr-y', () => '');
  sender.input('\x03');
  await vi.runAllTimersAsync();
  expect(frames).toEqual(['y', '\x03']);
});

it.each(['codex', 'claude'] as const)('sends just the selected shortcut in %s approval menus', async cli => {
  const { sender, frames } = quickFixture(cli);
  const menu = () => cli === 'codex'
    ? '  1. Yes, proceed (y)\n› 2. Yes, always\n  3. No (esc)\n Press enter to confirm or esc to cancel\n'
    : ' ❯ 1. Yes\n   2. No\n tab to amend · esc to cancel\n';
  const keys = cli === 'codex' ? 'yn123' : 'yn12';
  for (const key of keys) {
    const next = quickFixture(cli);
    expect(await next.sender.quickReply(key + '\r', 'qr-' + key, menu)).toBe('sent');
    frames.push(...next.frames);
  }
  await vi.runAllTimersAsync();
  expect(frames).toEqual(cli === 'codex' ? ['y', '\x1b', 'y', '2', '\x1b'] : ['1', '\x1b', '1', '\x1b']);
});

it.each(['agy', 'codex', 'claude'] as const)('keeps custom and control sequences literal on %s', cli => {
  const { sender, frames } = quickFixture(cli);
  const screen = () => { throw Error('unexpected screen read'); };
  sender.quickReply('n\r', 'qr-custom', screen);
  sender.quickReply('ok\r', 'qr-y', screen);
  for (const key of ['\r', '\x15', '\x1b', '\x03']) sender.quickReply(key, undefined, screen);
  expect(frames).toEqual(['n\r', 'ok\r', '\r', '\x15', '\x1b', '\x03']);
  if (cli === 'agy') {
    sender.quickReply('y\r', 'qr-y', () => '');
    expect(frames.at(-1)).toBe('y\r');
  }
});

it.each(['codex','claude','agy'] as const)('protects %s against stale and duplicate menu clicks', async cli => {
  const { sender, frames } = quickFixture(cli);
  const text = '❯ 1. Yes, always\n  2. Từ chối\n  3. Đồng ý một lần';
  expect(await sender.quickReply('y\r', 'qr-y', () => 'new', text)).toBe('stale');
  expect(await sender.quickReply('y\r', 'qr-y', () => '❯ 1. Yes\n2. Unknown')).toBe('stale');
  expect(await sender.quickReply('y\r', 'qr-y', () => text, text)).toBe('sent');
  expect(await sender.quickReply('y\r', 'qr-y', () => text, text)).toBe('busy');
  expect(frames).toEqual(['3']);
  sender.setController(null);
  expect(await sender.quickReply('\x15', undefined, () => '')).toBe('blocked');
});

it('still blocks a second answer after the same menu moved on resize', async () => {
  const { sender, frames } = quickFixture('codex');
  const before = 'old line\n❯ 1. Yes\n  2. No\nesc to cancel', after = before.slice(9);
  expect(await sender.quickReply('y\r', 'qr-y', () => before, before)).toBe('sent');
  sender.moveAnswer(before, after);
  await vi.advanceTimersByTimeAsync(400);
  expect(await sender.quickReply('y\r', 'qr-y', () => after, after)).toBe('busy');
  sender.resetAnswer();
  expect(await sender.quickReply('y\r', 'qr-y', () => after, after)).toBe('sent');
  expect(frames).toEqual(['1', '1']);
});

it('reports busy, cancellation and lost control instead of claiming a reply was sent', async () => {
  const { sender, frames } = quickFixture('codex');
  const result = sender.quickReply('y\r', 'qr-y', () => '');
  expect(await sender.quickReply('n\r', 'qr-n', () => '')).toBe('busy');
  sender.setController(null);
  expect(await result).toBe('uncertain');
  expect(frames).toEqual(['y']);
});

it('does not send a delayed Enter to a newly opened permission dialog', async () => {
  const { sender, frames } = quickFixture('codex');
  let screen = '';
  const result = sender.quickReply('y\r', 'qr-y', () => screen);
  screen = '❯ 1. Yes\n2. No';
  await vi.advanceTimersByTimeAsync(400);
  expect(await result).toBe('uncertain');
  expect(frames).toEqual(['y']);
});

it('guards prompt paste and the final Enter when a menu appears', async () => {
  const { sender, socket } = fixture();
  sender.setController(socket);
  const frames = socket.send.mock.calls;
  const ready = { value: false };
  const guard = () => ready.value;
  expect(await sender.prompt('danger', undefined, guard)).toBe('blocked');
  expect(frames).toEqual([]);
  ready.value = true;
  const result = sender.prompt('example', undefined, guard);
  ready.value = false;
  await vi.runAllTimersAsync();
  expect(await result).toBe('uncertain');
  expect(frames).toHaveLength(1);
});

it.each(['codex', 'claude', 'agy'])('does not hold Enter for the checkpoint on %s', async cli => {
  const socket = { readyState: 1, send: vi.fn() };
  const sender = createTerminalSender(text => sender.input(text), cli, () => true);
  sender.setController(socket);
  let finish!: () => void;
  const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const result = sender.prompt('first', save);
  sender.output();
  await vi.advanceTimersByTimeAsync(cli === 'claude' ? 40 : 250);
  expect(await result).toBe('sent');
  expect(save).toHaveBeenCalledOnce();
  finish();
  // A failure is left to the caller and does not block the next prompt.
  const next = sender.prompt('second', async () => { throw new Error('checkpoint'); });
  sender.output();
  await vi.advanceTimersByTimeAsync(250);
  expect(await next).toBe('sent');
  expect(socket.send).toHaveBeenCalledTimes(4);
});

it('gives Codex time to read a long paste, then waits for its redraw', async () => {
  const socket = { readyState: 1, send: vi.fn() };
  const sender = createTerminalSender(text => sender.input(text), 'codex', () => true);
  sender.setController(socket);
  const result = sender.prompt('x'.repeat(2000));
  sender.output(); // A spinner of a busy Codex is not the redraw.
  await vi.advanceTimersByTimeAsync(799);
  expect(socket.send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toBe('sent');

  const slow = sender.prompt('short');
  await vi.advanceTimersByTimeAsync(1000);
  sender.output();
  await vi.advanceTimersByTimeAsync(149);
  expect(socket.send).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(await slow).toBe('sent');

  const silent = sender.prompt('short');
  await vi.runAllTimersAsync();
  expect(await silent).toBe('sent');
});

it('waits for a screen that is still being drawn instead of giving up', async () => {
  const { sender, socket } = fixture('claude');
  sender.setController(socket);
  let state: boolean | 'busy' = 'busy';
  const result = sender.prompt('first', undefined, () => state);
  expect(socket.send).not.toHaveBeenCalled();
  expect(await sender.prompt('second')).toBe('blocked');
  state = true;
  await vi.advanceTimersByTimeAsync(15);
  expect(socket.send).toHaveBeenCalledOnce();
  state = 'busy';
  await vi.advanceTimersByTimeAsync(230);
  expect(socket.send).toHaveBeenCalledOnce();
  state = true;
  await vi.advanceTimersByTimeAsync(15);
  expect(await result).toBe('sent');
  state = 'busy';
  const stuck = sender.prompt('third', undefined, () => state);
  await vi.runAllTimersAsync();
  expect(await stuck).toBe('blocked');
  expect(socket.send).toHaveBeenCalledTimes(2);
});
