import { useEffect, useMemo, useRef, useState } from 'react';
import type { StructuredEventKind, StructuredLogCard } from '../utils/structuredLogParser';
import {
  AlertIcon,
  CheckIcon,
  FileTextIcon,
  SearchIcon,
  TerminalIcon,
  TrashIcon,
} from './Icons';

interface StructuredLogPanelProps {
  cards: StructuredLogCard[];
  cliName: string;
  onClear: () => void;
  onSwitchToTerminal: () => void;
}

const KIND_LABELS: Record<StructuredEventKind, string> = {
  command: 'Command',
  file: 'File',
  error: 'Error',
  success: 'Success',
  info: 'Output',
};

export function StructuredLogPanel({
  cards,
  cliName,
  onClear,
  onSwitchToTerminal,
}: StructuredLogPanelProps) {
  const [filter, setFilter] = useState<'all' | StructuredEventKind>('all');
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const visibleCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (filter !== 'all' && card.kind !== filter) return false;
      if (!q) return true;
      return (
        card.title.toLowerCase().includes(q) ||
        card.lines.some((line) => line.toLowerCase().includes(q))
      );
    });
  }, [cards, filter, query]);

  useEffect(() => {
    if (autoScroll) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [visibleCards.length, autoScroll]);

  const counts = useMemo(() => {
    let command = 0;
    let file = 0;
    let error = 0;
    for (const c of cards) {
      if (c.kind === 'command') command++;
      else if (c.kind === 'file') file++;
      else if (c.kind === 'error') error++;
    }
    return { command, file, error };
  }, [cards]);

  const renderKindIcon = (kind: StructuredEventKind) => {
    switch (kind) {
      case 'command':
        return <TerminalIcon size={13} />;
      case 'file':
        return <FileTextIcon size={13} />;
      case 'error':
        return <AlertIcon size={13} />;
      case 'success':
        return <CheckIcon size={13} />;
      default:
        return <TerminalIcon size={13} />;
    }
  };

  return (
    <div className="structured-panel">
      <div className="structured-toolbar">
        <div className="structured-filters">
          <button
            type="button"
            className={`structured-filter-btn ${filter === 'all' ? 'active' : ''}`}
            onClick={() => setFilter('all')}
          >
            Tất cả ({cards.length})
          </button>
          <button
            type="button"
            className={`structured-filter-btn ${filter === 'command' ? 'active' : ''}`}
            onClick={() => setFilter('command')}
          >
            Commands ({counts.command})
          </button>
          <button
            type="button"
            className={`structured-filter-btn ${filter === 'file' ? 'active' : ''}`}
            onClick={() => setFilter('file')}
          >
            Files ({counts.file})
          </button>
          <button
            type="button"
            className={`structured-filter-btn ${filter === 'error' ? 'active' : ''}`}
            onClick={() => setFilter('error')}
          >
            Errors ({counts.error})
          </button>
        </div>

        <div className="structured-actions">
          <div className="structured-search-box">
            <SearchIcon size={13} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Lọc log..."
            />
          </div>
          <label className="structured-autoscroll">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
            />
            <span>Auto-scroll</span>
          </label>
          <button
            type="button"
            className="btn btn-icon-mini"
            style={{ height: 28, padding: '0 8px', fontSize: 11.5 }}
            onClick={onClear}
            title="Xóa danh sách thẻ hiện tại"
          >
            <TrashIcon size={12} />
            <span>Clear</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            style={{ height: 28, padding: '0 8px', fontSize: 11.5 }}
            onClick={onSwitchToTerminal}
            title="Quay lại giao diện Terminal thô"
          >
            <TerminalIcon size={12} />
            <span>Raw Terminal</span>
          </button>
        </div>
      </div>

      <div className="structured-list">
        {visibleCards.length === 0 ? (
          <div className="structured-empty">
            <TerminalIcon size={24} />
            <div>
              {cards.length === 0
                ? `Chưa có sự kiện nào từ ${cliName}. Hãy gửi prompt hoặc chạy lệnh để xem thẻ cấu trúc.`
                : 'Không có thẻ nào khớp với bộ lọc hiện tại.'}
            </div>
          </div>
        ) : (
          visibleCards.map((card) => (
            <article key={card.id} className={`structured-card structured-card-${card.kind}`}>
              <header className="structured-card-header">
                <span className={`structured-badge structured-badge-${card.kind}`}>
                  {renderKindIcon(card.kind)}
                  <span>{KIND_LABELS[card.kind]}</span>
                </span>
                <span className="structured-card-title">{card.title}</span>
                <span className="structured-card-time">{card.timestamp}</span>
              </header>
              <pre className="structured-card-body">{card.lines.join('\n')}</pre>
            </article>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
