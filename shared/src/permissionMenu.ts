export interface PermissionMenu {
  kind: 'yn' | 'numbered' | 'unknown';
  choices: { key: string; label: string; action?: 'once' | 'deny' }[];
  approve?: string;
  deny?: string;
}

// Read the rendered viewport, never the scrollback or a partial ANSI chunk.
export function visibleTerminalText(term: {
  rows: number;
  buffer: { active: { baseY: number; getLine(row: number): { translateToString(trim: boolean): string } | undefined } };
}): string {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < term.rows; i++) lines.push(buf.getLine(buf.baseY + i)?.translateToString(true) ?? '');
  return lines.join('\n').trimEnd();
}

const option = /^[›❯>]?\s*([1-9])[.)]\s+(.+)$/;
const once = /^(?:yes(?:,? (?:proceed|allow|allow once|once|just this once|for this action))?|allow once|đồng ý(?: một lần)?|cho phép một lần)(?: \(y\))?$/i;
const no = /^(?:no(?:, skip|, and tell codex what to do differently)?|deny|reject|cancel|từ chối|không)(?: \(esc\))?$/i;
const footer = /^(?:press enter to confirm or |(?:tab to amend|enter to confirm)\s*·\s*)?esc to cancel$/i;

export function permissionMenu(screen: string): PermissionMenu | null {
  const lines = screen.normalize('NFC').split('\n').map(s => s.trim()).filter(Boolean).slice(-24);
  const last = lines.at(-1) ?? '';
  const unknown: PermissionMenu = { kind: 'unknown', choices: [] };
  if (/(?:\(\s*(?:y\s*\/\s*n|yes\s*\/\s*no)\s*\)|\[\s*y\s*\/\s*n\s*\])\s*[:?]?$/i.test(last)) {
    return { kind: 'yn', choices: [], approve: 'y\r', deny: 'n\r' };
  }
  if (footer.test(last)) lines.pop();
  // A new input prompt or divider ends the preceding output block.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[─━]{3}|^[›❯>](?!\s*\d+[.)])/.test(lines[i])) {
      lines.splice(0, i + 1);
      break;
    }
  }
  let start = lines.length - 1;
  while (start >= 0 && option.exec(lines[start])?.[1] !== '1') start--;
  if (start < 0) return lines.some(l => /^[›❯>]\s*\d+[.)]/.test(l)) || footer.test(last) || /(?:\[|\()y\s*\/\s*$/i.test(last) ? unknown : null;
  const choices: PermissionMenu['choices'] = [];
  let sequential = true;
  for (const line of lines.slice(start)) {
    const match = option.exec(line);
    if (match) {
      if (+match[1] !== choices.length + 1) sequential = false;
      choices.push({ key: match[1], label: match[2] });
    } else {
      if (/^[›❯>]|^[─━]{3}/.test(line)) return null;
      choices[choices.length - 1].label += ' ' + line;
    }
  }
  const selected = lines.slice(start).some(line => /^[›❯>]\s*\d+[.)]/.test(line));
  const yes = choices.filter(c => once.test(c.label));
  const reject = choices.filter(c => no.test(c.label));
  if (!selected && !footer.test(last) && !(yes.length && reject.length)) return null;
  // Broken numbering alone is common in output and is not a permission signal.
  if (!sequential) return unknown;
  if (choices.some(c => !once.test(c.label) && !no.test(c.label) &&
      !/^(?:yes, (?:always|allow always|and don['’]t ask again)|allow always|luôn cho phép)/i.test(c.label))) return unknown;
  if (yes.length !== 1 || reject.length !== 1) return unknown;
  yes[0].action = 'once';
  reject[0].action = 'deny';
  return {
    kind: 'numbered', choices,
    approve: /\(y\)$/i.test(yes[0].label) ? 'y' : yes[0].key,
    deny: footer.test(last) || /\(esc\)$/i.test(reject[0].label) ? '\x1b' : reject[0].key,
  };
}
