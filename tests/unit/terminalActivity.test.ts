import { expect, it, vi } from 'vitest';
import { TerminalActivity, unreadRows } from '../../client/src/terminal/terminalActivity.js';

it('does not assume silence, history, menu dismissal or partial output means completion', () => {
  const a = new TerminalActivity();
  const ready = '› Ask Codex to do anything\n? for shortcuts';
  a.observe(ready, false);
  expect(a.canDispatch(ready)).toBe(false);
  a.start();
  a.observe(ready, false);
  expect(a.canDispatch(ready)).toBe(false);
  a.observe('Working (esc to interrupt)\n' + ready, false);
  expect(a.canDispatch(ready)).toBe(false);
  a.observe('1. Yes\n2. No', true);
  expect(a.get().phase).toBe('permission');
  a.observe(ready, false);
  expect(a.canDispatch(ready)).toBe(false);
  a.observe('Working (esc to interrupt)', false);
  a.observe(ready, false);
  expect(a.canDispatch(ready)).toBe(true);
  expect(a.canDispatch(ready.replace('Ask Codex to do anything','draft'))).toBe(false);
  a.reset();
  expect(a.canDispatch(ready)).toBe(false);
});

it('does not send over a newer draft below an old ready prompt', () => {
  const a = new TerminalActivity();
  a.observe('Working (esc to interrupt)', false);
  const screen = '› \n? for shortcuts\n› my draft\n? for shortcuts';
  a.observe(screen, false);
  expect(a.canDispatch(screen)).toBe(false);
  a.observe('API Error: offline', false);
  a.observe('› \n? for shortcuts', false);
  expect(a.get().phase).toBe('error');
});

it('returns to idle at the Agy prompt without authorizing the queue if busy was missed', () => {
  const a = new TerminalActivity();
  const ready = 'Đã hoàn tất\n────────────\n❯ \n────────────\n? for shortcuts';
  a.start();
  a.observe('Ran cleanup', false);
  expect(a.get().phase).toBe('unknown');
  a.observe(ready, false);
  expect(a.get()).toEqual({ phase: 'idle', start: 0, end: 0 });
  expect(a.canDispatch(ready)).toBe(false);
  a.observe('1. Yes\n2. No', true);
  a.observe(ready, false);
  expect(a.get().phase).toBe('idle');
  expect(a.canDispatch(ready)).toBe(false);
});

it('only notifies on transitions and tracks each turn separately', () => {
  const a = new TerminalActivity();
  const fn = vi.fn();
  const off = a.subscribe(fn);
  a.observe('esc to interrupt', false);
  const start = a.get().start;
  a.observe('other output\nesc to interrupt', false);
  expect(a.get().start).toBe(start);
  expect(fn).toHaveBeenCalledTimes(1);
  a.observe('❯ \n? for shortcuts', false);
  expect(a.get().phase).toBe('done');
  off();
  a.reset();
  expect(fn).toHaveBeenCalledTimes(2);
});

it('only counts new rows while reading and clears at the bottom', () => {
  expect(unreadRows(0, 0, 50)).toBe(0);
  expect(unreadRows(0, 12, 50)).toBe(12);
  expect(unreadRows(12, 2, 6)).toBe(6);
  expect(unreadRows(12, 0, 0)).toBe(0);
});
