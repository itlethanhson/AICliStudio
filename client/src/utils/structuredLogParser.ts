export type StructuredEventKind = 'user' | 'command' | 'file' | 'error' | 'success' | 'info';

export interface StructuredLogCard {
  id: number;
  kind: StructuredEventKind;
  title: string;
  lines: string[];
  timestamp: string;
}

const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_ESC_RE = /\x1b[@-Z\\-_]/g;
const CONTROL_CHARS_RE = /[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g;

export function stripAnsi(raw: string): string {
  return raw
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_ESC_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(CONTROL_CHARS_RE, '');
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

export function appendStructuredChunk(
  prevCards: StructuredLogCard[],
  rawChunk: string,
  nextIdRef: { current: number },
  maxCards = 1000
): StructuredLogCard[] {
  const clean = stripAnsi(rawChunk);
  const boxNoiseRe = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬▀▄█▌▐░▒▓•·⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+$/;
  const rawLines = clean
    .split('\n')
    .map((l) => l.replace(/^[│┃║]\s?/, '').replace(/\s?[│┃║]$/, '').trimEnd())
    .filter((l) => {
      const t = l.trim();
      return t.length > 0 && !boxNoiseRe.test(t);
    });

  if (rawLines.length === 0) return prevCards;

  const cards = [...prevCards];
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

  if (cards.length > maxCards) {
    return cards.slice(cards.length - maxCards);
  }
  return cards;
}
