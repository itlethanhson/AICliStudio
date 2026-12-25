import { isValidResize, PROTOCOL_LIMITS } from '@aiclistudio/shared';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

export function fitSafeDimensions(
  container: Pick<HTMLElement, 'clientWidth' | 'clientHeight'>,
  fit: Pick<FitAddon, 'proposeDimensions'>,
  term: Pick<Terminal, 'cols' | 'rows' | 'resize'>,
  serverGrid?: { cols: number; rows: number }
) {
  const measurable = container.clientWidth >= 20 && container.clientHeight >= 20;
  const dims = measurable ? fit.proposeDimensions() : undefined;
  if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) {
    // Replay starts immediately after ready, even under display:none. Windows 10
    // won't reflow lines that xterm already wrapped at its default 80 columns.
    if (serverGrid && isValidResize(serverGrid.cols, serverGrid.rows) &&
        (term.cols !== serverGrid.cols || term.rows !== serverGrid.rows)) {
      term.resize(serverGrid.cols, serverGrid.rows);
    }
    return null; // A hidden tab must not resize the server PTY.
  }
  const { COLS_MIN, COLS_MAX, ROWS_MIN, ROWS_MAX } = PROTOCOL_LIMITS;
  const cols = Math.min(COLS_MAX, Math.max(COLS_MIN, dims.cols - 1));
  const rows = Math.min(ROWS_MAX, Math.max(ROWS_MIN, dims.rows));
  if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
  return { cols, rows };
}
