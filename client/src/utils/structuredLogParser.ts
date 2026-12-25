import { readStructuredOutput, type OutputTail } from './structuredOutput';

export type StructuredEventKind = 'user' | 'command' | 'file' | 'error' | 'success' | 'info';

export interface StructuredLogCard {
  id: number;
  kind: StructuredEventKind;
  title: string;
  lines: string[];
  timestamp: string;
}

export function stripAnsi(raw: string): string {
  return readStructuredOutput(raw).rows.join('\n');
}

export function classifyStructuredLine(line: string): StructuredEventKind {
  const s = line.trim();
  if (!s) return 'info';

  if (
    /^(error:|fatal:|exception:|command failed|failed:|✗|❌)/i.test(s) ||
    /\b(ENOENT|EACCES|ERR!|TypeError:|SyntaxError:|ReferenceError:)\b/.test(s)
  ) {
    return 'error';
  }

  if (
    /^(✓|✔|done\b|completed\b|passed\b|ok$)/i.test(s) ||
    /\b(tests?\s+passed|built in\s+\d|exited with code 0)\b/i.test(s)
  ) {
    return 'success';
  }

  if (
    /^(\$|>\s|running\b|exec\b|bash\(|shell\(|read\(|edit\(|write\(|search\()/i.test(s) ||
    /^(npm|npx|node|git|vitest|tsc|codex|claude|agy)\s+/i.test(s)
  ) {
    return 'command';
  }

  if (
    /^(diff --git|index [0-9a-f]+\.\.[0-9a-f]+|\+\+\+\s|\-\-\-\s|@@\s|modified:|created:|updated:|deleted:)/i.test(s) ||
    /(?:^|\s)[A-Za-z0-9_./\\-]+\.(?:ts|tsx|js|jsx|json|css|md|php|py|toml)(?::\d+)?(?:\s|$)/.test(s)
  ) {
    return 'file';
  }

  return 'info';
}

function getCardTitle(kind: StructuredEventKind, firstLine: string): string {
  switch (kind) {
    case 'user':
      return 'Bạn';
    case 'command':
      return 'Command / Tool';
    case 'file':
      return 'File Activity';
    case 'error':
      return 'Error';
    case 'success':
      return 'Completed';
    default:
      return firstLine.length > 56 ? `${firstLine.slice(0, 56)}…` : firstLine;
  }
}

export function appendUserPromptCard(
  prevCards: StructuredLogCard[],
  promptText: string,
  nextIdRef: { current: number },
  maxCards = 1000
): StructuredLogCard[] {
  const trimmed = promptText.trim();
  if (!trimmed) return prevCards;
  const now = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  const cards: StructuredLogCard[] = [
    ...prevCards,
    {
      id: nextIdRef.current++,
      kind: 'user',
      title: 'Bạn',
      lines: trimmed.split(/\r?\n/),
      timestamp: now,
    },
  ];
  return cards.length > maxCards ? cards.slice(cards.length - maxCards) : cards;
}

// Each immutable card list owns its continuation, including incomplete ANSI tokens.
// A new prompt or cleared tab starts a fresh stream and cannot be overwritten by cursor-up.
const outputTails = new WeakMap<StructuredLogCard[], OutputTail>();
const boxNoise = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬▀▄█▌▐░▒▓•·⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+$/;

function visibleLines(rows: string[]) {
  return rows
    .map(line => line.replace(/^[│┃║]\s?/, '').replace(/\s?[│┃║]$/, '').trimEnd())
    .filter(line => line.length > 0 && !boxNoise.test(line));
}

export function appendStructuredChunk(
  prevCards: StructuredLogCard[],
  rawChunk: string,
  nextIdRef: { current: number },
  maxCards = 1000
): StructuredLogCard[] {
  const previous = outputTails.get(prevCards);
  const { rows, tail } = readStructuredOutput(rawChunk, previous);
  const before = visibleLines(previous?.rows ?? []);
  const after = visibleLines(rows);
  let common = 0;
  while (common < before.length && before[common] === after[common]) common++;

  const cards = [...prevCards];
  let remove = before.length - common;
  while (remove > 0 && cards.length) {
    const last = cards.at(-1)!;
    if (last.kind === 'user') break;
    if (last.lines.length > remove) {
      cards[cards.length - 1] = { ...last, lines: last.lines.slice(0, -remove) };
      break;
    }
    remove -= last.lines.length;
    cards.pop();
  }
  const rawLines = after.slice(common);
  const now = new Date().toLocaleTimeString('vi-VN', { hour12: false });

  for (const line of rawLines) {
    const kind = classifyStructuredLine(line);
    const last = cards[cards.length - 1];

    // Merge consecutive lines of the same kind (never merge into user cards)
    if (last && last.kind === kind && kind !== 'user' && last.lines.length < 80 && kind !== 'command') {
      cards[cards.length - 1] = {
        ...last,
        lines: [...last.lines, line],
      };
    } else {
      cards.push({
        id: nextIdRef.current++,
        kind,
        title: getCardTitle(kind, line.trim()),
        lines: [line],
        timestamp: now,
      });
    }
  }

  const result = cards.length > maxCards ? cards.slice(-maxCards) : cards;
  outputTails.set(result, tail);
  return result;
}
