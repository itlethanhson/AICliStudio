import { expect, it, vi } from 'vitest';
import { scrollEdgeKey, wheelAction, syncVisibleScrollArea } from '../../client/src/terminal/terminalScroll.js';

const normal = { type: 'normal', baseY: 100, viewportY: 65 } as const;
const alternate = { type: 'alternate', baseY: 0, viewportY: 0 } as const;

it('sends Ctrl+Home and Ctrl+End only to Agy in the alternate buffer', () => {
  expect(scrollEdgeKey('agy', alternate, 'top')).toBe('\x1b[1;5H');
  expect(scrollEdgeKey('agy', alternate, 'bottom')).toBe('\x1b[1;5F');
  for (const edge of ['top', 'bottom'] as const) {
    expect(scrollEdgeKey('agy', normal, edge)).toBeNull();
    expect(scrollEdgeKey('claude', alternate, edge)).toBeNull();
    expect(scrollEdgeKey('codex', alternate, edge)).toBeNull();
  }
});

it('uses local scrollback when Agy captures the mouse on the normal screen', () => {
  expect(wheelAction(normal, true, 1)).toBe('local');
  expect(wheelAction(normal, true, -1)).toBe('local');
  expect(wheelAction(normal, false, 1)).toBeNull();
  expect(wheelAction({ ...normal, baseY: 0 }, true, 1)).toBeNull();
});

it('lets mouse-aware alternate screens scroll themselves, otherwise pages without typing arrow keys', () => {
  expect(wheelAction(alternate, true, 1)).toBeNull();
  expect(wheelAction(alternate, false, 1)).toBe('\x1b[6~');
  expect(wheelAction(alternate, false, -1)).toBe('\x1b[5~');
  expect(wheelAction(alternate, false, 0)).toBeNull();
});

it('remeasures the scroll area after a hidden pane receives output without changing the grid', () => {
  const viewport = { syncScrollArea: vi.fn() };
  const term = { _core: { viewport }, element: { clientHeight: 0 }, buffer: { active: normal } };
  syncVisibleScrollArea(term);
  expect(viewport.syncScrollArea).not.toHaveBeenCalled();
  term.element.clientHeight = 408;
  syncVisibleScrollArea(term);
  expect(viewport.syncScrollArea).toHaveBeenCalledOnce();
  expect(viewport.syncScrollArea).toHaveBeenCalledWith(true);
  expect(normal.viewportY).toBe(65);
  expect(() => syncVisibleScrollArea({ element: term.element })).not.toThrow();
});

it('does not swallow the first user scroll when fractional zoom rounds the same position', () => {
  const viewport = {
    _viewportElement: { scrollTop: 3849 }, _currentRowHeight: 16.31, _ignoreNextScrollEvent: false,
    syncScrollArea() { this._ignoreNextScrollEvent = true; },
  };
  const term = { element: { clientHeight: 408 }, buffer: { active: { viewportY: 236 } }, _core: { viewport } };
  syncVisibleScrollArea(term);
  expect(viewport._ignoreNextScrollEvent).toBe(false);
});
