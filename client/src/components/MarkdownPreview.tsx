import { useEffect, useRef, type ReactNode } from 'react';

interface MarkdownPreviewProps {
  content: string;
  emptyText?: string;
  height?: number;
  activeLine?: number | null;
  syncTick?: number;
  onLineClick?: (line: number) => void;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key} className="md-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('[')) {
      const labelEnd = token.indexOf('](');
      const label = token.slice(1, labelEnd);
      const url = match[2];
      nodes.push(
        <a key={key} href={url} target="_blank" rel="noreferrer" className="md-link">
          {label}
        </a>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

export function MarkdownPreview({
  content,
  emptyText = 'Chưa có nội dung.',
  height,
  activeLine,
  syncTick,
  onLineClick,
}: MarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onLineClick) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('a')) return;
    const selectedText = window.getSelection()?.toString();
    if (selectedText && selectedText.length > 0) return;
    const lineEl = target.closest<HTMLElement>('[data-line]');
    if (!lineEl) return;
    const line = Number(lineEl.dataset.line);
    if (Number.isFinite(line) && line >= 1) {
      onLineClick(line);
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !activeLine || activeLine < 1) return;

    const lineNodes = Array.from(container.querySelectorAll<HTMLElement>('[data-line]'));
    if (lineNodes.length === 0) return;

    let bestEl: HTMLElement | null = null;
    let bestLine = -1;
    for (const el of lineNodes) {
      const ln = Number(el.dataset.line);
      if (Number.isFinite(ln) && ln <= activeLine && ln >= bestLine) {
        bestLine = ln;
        bestEl = el;
      }
    }
    if (!bestEl) bestEl = lineNodes[0];

    for (const el of lineNodes) {
      el.classList.remove('md-line-active');
    }
    bestEl.classList.add('md-line-active');

    const containerRect = container.getBoundingClientRect();
    const elRect = bestEl.getBoundingClientRect();
    const offsetInContainer = elRect.top - containerRect.top + container.scrollTop;
    const targetScrollTop = Math.max(0, offsetInContainer - container.clientHeight * 0.25);
    container.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
  }, [activeLine, syncTick]);

  const trimmedAll = content.trim();
  if (!trimmedAll) {
    return (
      <div ref={containerRef} className="md-preview md-preview-empty" style={height ? { height } : undefined}>
        {emptyText}
      </div>
    );
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    const startLine = i + 1;

    if (!trimmed) {
      i++;
      continue;
    }

    // Skip single-line HTML comments like <!-- save-agent:start -->
    if (/^<!--.*-->$/.test(trimmed)) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: { text: string; line: number }[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push({ text: lines[i], line: i + 1 });
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <div key={`code-${blocks.length}`} className="md-code-block" data-line={startLine}>
          {lang && <div className="md-code-lang">{lang}</div>}
          <pre className="md-pre">
            <code>
              {codeLines.map((cl, ci) => (
                <div key={`cl-${ci}`} className="md-code-line" data-line={cl.line}>
                  {cl.text || '\u00A0'}
                </div>
              ))}
            </code>
          </pre>
        </div>
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${blocks.length}`} className="md-hr" data-line={startLine} />);
      i++;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2];
      const key = `h-${blocks.length}`;
      const cls = `md-h${level}`;
      blocks.push(
        <div key={key} className={cls} data-line={startLine}>
          {renderInline(headingText, key)}
        </div>
      );
      i++;
      continue;
    }

    // Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(line);
      const headerLine = startLine;
      i += 2;
      const rows: { cells: string[]; line: number }[] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push({ cells: parseTableRow(lines[i]), line: i + 1 });
        i++;
      }
      const key = `tbl-${blocks.length}`;
      blocks.push(
        <div key={key} className="md-table-wrap" data-line={headerLine}>
          <table className="md-table">
            <thead>
              <tr data-line={headerLine}>
                {headers.map((h, ci) => (
                  <th key={`${key}-th-${ci}`}>{renderInline(h, `${key}-th-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={`${key}-tr-${ri}`} data-line={row.line}>
                  {headers.map((_, ci) => (
                    <td key={`${key}-td-${ri}-${ci}`}>{renderInline(row.cells[ci] ?? '', `${key}-td-${ri}-${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: { text: string; line: number }[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push({ text: lines[i].trim().replace(/^>\s?/, ''), line: i + 1 });
        i++;
      }
      const key = `bq-${blocks.length}`;
      blocks.push(
        <blockquote key={key} className="md-blockquote" data-line={startLine}>
          {quoteLines.map((ql, qi) => (
            <div key={`${key}-${qi}`} data-line={ql.line}>
              {renderInline(ql.text, `${key}-${qi}`)}
            </div>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: { text: string; line: number }[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push({ text: lines[i].replace(/^\s*[-*+]\s+/, ''), line: i + 1 });
        i++;
      }
      const key = `ul-${blocks.length}`;
      blocks.push(
        <ul key={key} className="md-list">
          {items.map((item, li) => {
            const checkMatch = /^\[( |x|X)\]\s+(.*)$/.exec(item.text);
            if (checkMatch) {
              const checked = checkMatch[1].toLowerCase() === 'x';
              return (
                <li key={`${key}-${li}`} className="md-task-item" data-line={item.line}>
                  <span className={`md-checkbox ${checked ? 'checked' : ''}`}>{checked ? '✓' : ''}</span>
                  <span>{renderInline(checkMatch[2], `${key}-${li}`)}</span>
                </li>
              );
            }
            return (
              <li key={`${key}-${li}`} data-line={item.line}>
                {renderInline(item.text, `${key}-${li}`)}
              </li>
            );
          })}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: { text: string; line: number }[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push({ text: lines[i].replace(/^\s*\d+\.\s+/, ''), line: i + 1 });
        i++;
      }
      const key = `ol-${blocks.length}`;
      blocks.push(
        <ol key={key} className="md-list md-list-ordered">
          {items.map((item, li) => (
            <li key={`${key}-${li}`} data-line={item.line}>
              {renderInline(item.text, `${key}-${li}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^<!--.*-->$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    const key = `p-${blocks.length}`;
    blocks.push(
      <p key={key} className="md-p" data-line={startLine}>
        {renderInline(paraLines.join(' '), key)}
      </p>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`md-preview ${onLineClick ? 'md-preview-clickable' : ''}`}
      style={height ? { height } : undefined}
      onClick={handleContainerClick}
    >
      {blocks}
    </div>
  );
}
