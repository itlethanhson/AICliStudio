import type { CliId } from '@aiclistudio/shared';
import type { IBuffer } from '@xterm/xterm';

type ScrollBuffer = Pick<IBuffer, 'type' | 'baseY' | 'viewportY'>;

export function scrollEdgeKey(cli: CliId, buffer: ScrollBuffer, edge: 'top' | 'bottom') {
  if (cli !== 'agy' || buffer.type !== 'alternate') return null;
  return edge === 'top' ? '\x1b[1;5H' : '\x1b[1;5F';
}

// Existing Agy sessions and Agent View may still use a separate full-screen buffer.
export function wheelAction(buffer: ScrollBuffer, mouseTracking: boolean, deltaY: number) {
  if (!deltaY) return null;
  if (buffer.type === 'alternate') {
    if (mouseTracking) return null;
    return deltaY > 0 ? '\x1b[6~' : '\x1b[5~';
  }
  return mouseTracking && buffer.baseY > 0 ? 'local' : null;
}

// xterm 5.5 subtracts a canvas height from scrollback when output arrives under
// display:none (viewport.offsetHeight is zero). A same-size resize is a no-op.
// Recalculate from the active buffer's viewportY, preserving history readers.
export function syncVisibleScrollArea(term: { element?: Pick<HTMLElement, 'clientHeight'> }) {
  if (!term.element?.clientHeight) return;
  // No public scroll-area sync in xterm 5.5. Keep this optional across upgrades.
  const internal = term as {
    buffer?: { active: { viewportY: number } };
    _core?: { viewport?: {
      syncScrollArea?: (immediate: boolean) => void;
      _viewportElement?: Pick<HTMLElement, 'scrollTop'>;
      _currentRowHeight?: number;
      _ignoreNextScrollEvent?: boolean;
    } };
  };
  const viewport = internal._core?.viewport;
  if (!viewport?.syncScrollArea) return;
  viewport.syncScrollArea(true);

  // At fractional zoom, assigning the same rounded scrollTop emits no event.
  // When both positions already match, the next scroll is safe to process.
  const height = viewport._currentRowHeight;
  const top = viewport._viewportElement?.scrollTop;
  if (viewport._ignoreNextScrollEvent && height && top !== undefined &&
      Math.round(top / height) === internal.buffer?.active.viewportY) {
    viewport._ignoreNextScrollEvent = false;
  }
}
