import { expect, it, vi } from 'vitest';
import { fitSafeDimensions } from '../../client/src/terminal/terminalDimensions.js';

it('skips hidden containers and applies exactly one bounded resize per change', () => {
  const term = { cols: 80, rows: 24, resize: vi.fn((cols: number, rows: number) => Object.assign(term, { cols, rows })) };
  const fit = { proposeDimensions: vi.fn(() => ({ cols: 81, rows: 24 })) };
  const box = { clientWidth: 0, clientHeight: 400 };
  expect(fitSafeDimensions(box, fit, term)).toBeNull();
  expect(fit.proposeDimensions).not.toHaveBeenCalled();
  box.clientWidth = 720;
  expect(fitSafeDimensions(box, fit, term)).toEqual({ cols: 80, rows: 24 });
  expect(term.resize).not.toHaveBeenCalled();
  fit.proposeDimensions.mockReturnValue({ cols: 1, rows: 1 });
  fitSafeDimensions(box, fit, term);
  fitSafeDimensions(box, fit, term);
  expect(term.resize).toHaveBeenCalledTimes(1);
  expect(term.resize).toHaveBeenCalledWith(20, 5);
  fit.proposeDimensions.mockReturnValue({ cols: 800, rows: 300 });
  fitSafeDimensions(box, fit, term);
  expect(term.resize).toHaveBeenLastCalledWith(500, 200);
});

it('uses the exact server grid before replay in an unmeasurable tab without resizing the PTY', () => {
  const term = { cols: 80, rows: 24, resize: vi.fn((cols: number, rows: number) => Object.assign(term, { cols, rows })) };
  const fit = { proposeDimensions: vi.fn(() => ({ cols: 226, rows: 34 })) };
  const box = { clientWidth: 0, clientHeight: 0 };
  const ready = { cols: 200, rows: 32 };
  expect(fitSafeDimensions(box, fit, term, ready)).toBeNull();
  expect(fit.proposeDimensions).not.toHaveBeenCalled();
  expect(term.resize).toHaveBeenCalledWith(200, 32);
  fitSafeDimensions(box, fit, term, ready);
  fitSafeDimensions(box, fit, term, { cols: 0, rows: 0 });
  expect(term.resize).toHaveBeenCalledOnce();

  box.clientWidth = 1825;
  box.clientHeight = 580;
  expect(fitSafeDimensions(box, fit, term)).toEqual({ cols: 225, rows: 34 });
  expect(term.resize).toHaveBeenCalledTimes(2);
});

it('handles a reconnect before fonts can be measured and prefers a visible grid once ready', () => {
  const term = { cols: 80, rows: 24, resize: vi.fn() };
  const box = { clientWidth: 1825, clientHeight: 580 };
  const ready = { cols: 200, rows: 32 };
  expect(fitSafeDimensions(box, { proposeDimensions: () => undefined }, term, ready)).toBeNull();
  expect(term.resize).toHaveBeenCalledWith(200, 32);
  const fit = { proposeDimensions: () => ({ cols: 226, rows: 34 }) };
  expect(fitSafeDimensions(box, fit, term, ready)).toEqual({ cols: 225, rows: 34 });
  expect(term.resize).toHaveBeenLastCalledWith(225, 34);
});
