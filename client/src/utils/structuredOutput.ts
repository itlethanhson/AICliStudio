// Keep only recent rows editable. Older lines have already become log history.
const EDITABLE_ROWS = 80;
const MAX_COLUMN = 4096;
const MAX_ESCAPE = 8192;

export interface OutputTail {
  rows: string[];
  row: number;
  column: number;
  pending: string;
  redraw: boolean;
}

const tokens = /\x1b(?:\[[0-?]*[ -/]*(?:[@-~]|$)|\][^\x07\x1b]*(?:\x07|\x1b\\|\x1b?$)|[ -/]*[0-~]?)|[\r\n\b]|[^\x00-\x08\x0a-\x1f\x7f]+/g;

export function readStructuredOutput(raw: string, previous?: OutputTail) {
  const rows = previous ? [...previous.rows] : [''];
  let row = previous?.row ?? 0;
  let column = previous?.column ?? 0;
  let pending = '';

  let redraw = previous?.redraw ?? false;
  // Clearing the screen must never move the editable boundary back into history.
  let start = 0;

  function moveTo(target: number) {
    redraw = false;
    row = Math.max(start, Math.min(target, rows.length + EDITABLE_ROWS - 1));
    while (rows.length <= row) rows.push('');
    start = Math.max(start, rows.length - EDITABLE_ROWS);
  }

  for (const [token] of ((previous?.pending ?? '') + raw).matchAll(tokens)) {
    if (token === '\n') {
      moveTo(row + 1);
      column = 0;
    } else if (token === '\r') {
      redraw = true;
      column = 0;
    } else if (token === '\b') {
      column = Math.max(0, column - 1);
    } else if (token.startsWith('\x1b')) {
      const osc = token.startsWith('\x1b]');
      const csi = token.startsWith('\x1b[');
      if (token === '\x1b' || (osc && !/(\x07|\x1b\\)$/.test(token)) ||
          (csi && (token.length === 2 || !/[@-~]$/.test(token)))) {
        if (token.length <= MAX_ESCAPE) pending = token;
        continue;
      }
      if (!csi) continue;
      const [arg, second] = token.slice(2, -1).split(';').map(Number);
      const count = arg || 1;
      switch (token.at(-1)) {
        case 'A': moveTo(row - count); break;
        case 'B': moveTo(row + Math.min(count, EDITABLE_ROWS)); break;
        case 'C': column = Math.min(MAX_COLUMN, column + count); break;
        case 'D': column = Math.max(0, column - count); break;
        case 'G': column = Math.min(MAX_COLUMN, count - 1); break;
        case 'H':
        case 'f':
          moveTo(start + Math.min(count, EDITABLE_ROWS) - 1);
          column = Math.min(MAX_COLUMN, (second || 1) - 1);
          break;
        case 'K':
          if (arg === 2) rows[row] = '';
          else if (arg === 1) rows[row] = ' '.repeat(column + 1) + rows[row].slice(column + 1);
          else rows[row] = rows[row].slice(0, column);
          break;
        case 'J':
          if (arg === 2 || arg === 3) {
            row = start;
            rows.length = row + 1;
            rows[row] = '';
            column = 0;
          } else if (!arg) {
            rows[row] = rows[row].slice(0, column);
            rows.length = row + 1;
          }
          break;
      }
    } else {
      const line = rows[row];
      // A progress redraw starts at column zero. Wait for printable text so CRLF keeps its line.
      rows[row] = redraw && column === 0
        ? token
        : line.slice(0, column).padEnd(column) + token + line.slice(column + token.length);
      redraw = false;
      column += token.length;
    }
  }

  const tail: OutputTail = {
    rows: rows.slice(start),
    row: Math.max(0, row - start),
    column,
    pending,
    redraw,
  };
  return { rows, tail };
}
