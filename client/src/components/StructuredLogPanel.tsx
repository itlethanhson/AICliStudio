import { PermissionButtons } from './PermissionButtons';
import type { QuickSender, ActiveMenu } from '../terminal/terminalSend';
import type { TerminalActivity } from '@aiclistudio/shared';
import { useSyncExternalStore, useMemo, useState } from 'react';
import type { StructuredEventKind, StructuredLogCard } from '../utils/structuredLogParser';
import {
  AlertIcon,
  CheckIcon,
  FileTextIcon,
  SearchIcon,
  TerminalIcon,
  TrashIcon,
  UserIcon,
} from './Icons';

import { useStructuredChatList } from './useStructuredChatList';

interface StructuredLogPanelProps {
  visible: boolean;
  cards: StructuredLogCard[];
  cliName: string;
  activity: TerminalActivity;
  menu?: ActiveMenu | null;
  onQuickConfirm?: QuickSender;
  onClear: () => void;
  onSwitchToTerminal: () => void;
}

const KIND_LABELS: Record<StructuredEventKind, string> = {
  user: 'Bạn',
  command: 'Command',
  file: 'File',
  error: 'Error',
  success: 'Success',
  info: 'Assistant',
};

interface MessageSegment {
  type: 'text' | 'code';
  lang?: string;
  content: string;
}

function splitCodeFences(rawText: string): MessageSegment[] {
  const segments: MessageSegment[] = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(rawText)) !== null) {
    if (match.index > lastIndex) {
      const before = rawText.slice(lastIndex, match.index).trim();
      if (before) segments.push({ type: 'text', content: before });
    }
    segments.push({
      type: 'code',
      lang: match[1] || 'code',
      content: match[2].replace(/\n$/, ''),
    });
    lastIndex = fenceRe.lastIndex;
  }
  if (lastIndex < rawText.length) {
    const rest = rawText.slice(lastIndex).trim();
    if (rest) segments.push({ type: 'text', content: rest });
  }
  if (segments.length === 0) {
    segments.push({ type: 'text', content: rawText });
  }
  return segments;
}

export function StructuredLogPanel(props: StructuredLogPanelProps) {
  const [hasOpened, setHasOpened] = useState(props.visible);
  if (props.visible && !hasOpened) setHasOpened(true);
  return hasOpened ? <StructuredLogContent {...props} /> : null;
}

function StructuredLogContent({
  visible,
  cards,
  cliName,
  activity,
  menu,
  onQuickConfirm,
  onClear,
  onSwitchToTerminal,
}: StructuredLogPanelProps) {
  const isStreaming = useSyncExternalStore(activity.subscribe, activity.get).phase === 'running';
  const [filter, setFilter] = useState<'all' | 'chat' | StructuredEventKind>('all');
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Record<number, boolean>>({});
  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('aicli_structured_font_size'));
      if (Number.isFinite(saved) && saved >= 12 && saved <= 20) return saved;
    } catch {
      // Ignore storage errors
    }
    return 14;
  });

  const updateFontSize = (next: number) => {
    const clamped = Math.max(12, Math.min(20, next));
    setFontSize(clamped);
    try {
      localStorage.setItem('aicli_structured_font_size', String(clamped));
    } catch {
      // Ignore storage errors
    }
  };

  const visibleCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (filter === 'chat') {
        if (card.kind === 'command' || card.kind === 'file') return false;
      } else if (filter !== 'all' && card.kind !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        card.title.toLowerCase().includes(q) ||
        card.lines.some((line) => line.toLowerCase().includes(q))
      );
    });
  }, [cards, filter, query]);

  const chatList = useStructuredChatList(visibleCards, visible, autoScroll, isStreaming, fontSize);

  const counts = useMemo(() => {
    let chat = 0;
    let command = 0;
    let file = 0;
    let error = 0;
    for (const c of cards) {
      if (c.kind === 'command') command++;
      else if (c.kind === 'file') file++;
      else {
        chat++;
        if (c.kind === 'error') error++;
      }
    }
    return { chat, command, file, error };
  }, [cards]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
  };

  const renderKindIcon = (kind: StructuredEventKind) => {
    switch (kind) {
      case 'user':
        return <UserIcon size={13} />;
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
    <div className="structured-panel" hidden={!visible}>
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
            className={`structured-filter-btn ${filter === 'chat' ? 'active' : ''}`}
            onClick={() => setFilter('chat')}
          >
            Chat ({counts.chat})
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
              placeholder="Lọc tin nhắn / log..."
            />
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <button
              type="button"
              className="btn btn-icon-mini"
              style={{ height: 28, padding: '0 7px', fontSize: 11.5 }}
              disabled={fontSize <= 12}
              onClick={() => updateFontSize(fontSize - 1)}
              title="Giảm cỡ chữ"
            >
              A-
            </button>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', minWidth: 28, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
              {fontSize}px
            </span>
            <button
              type="button"
              className="btn btn-icon-mini"
              style={{ height: 28, padding: '0 7px', fontSize: 11.5 }}
              disabled={fontSize >= 20}
              onClick={() => updateFontSize(fontSize + 1)}
              title="Tăng cỡ chữ"
            >
              A+
            </button>
          </div>
          <label className="structured-autoscroll">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => {
                if (e.target.checked) chatList.followEnd();
                setAutoScroll(e.target.checked);
              }}
            />
            <span>Auto-scroll</span>
          </label>
          <button
            type="button"
            className="btn btn-icon-mini"
            style={{ height: 28, padding: '0 8px', fontSize: 11.5 }}
            onClick={onClear}
            title="Xóa lịch sử hiển thị hiện tại"
          >
            <TrashIcon size={12} />
            <span>Clear</span>
          </button>
          <button
            type="button"
            className="btn btn-primary btn-icon-mini"
            style={{ height: 28, padding: '0 10px', fontSize: 11.5 }}
            onClick={onSwitchToTerminal}
            title="Chuyển sang giao diện Terminal gốc (giữ nguyên ngữ cảnh)"
          >
            <TerminalIcon size={12} />
            <span>Terminal</span>
          </button>
        </div>
      </div>

      {menu && onQuickConfirm && (
        <div className="chat-confirm-bar">
          <span>{cliName} đang chờ lựa chọn</span>
          <div className="composer-quick-group">
            <PermissionButtons menu={menu} send={onQuickConfirm} />
            <button type="button" className="composer-chip" onClick={onSwitchToTerminal}>Mở TUI</button>
          </div>
        </div>
      )}

      <div className="structured-list" ref={chatList.listRef} onScroll={chatList.onScroll}>
        {visibleCards.length === 0 ? (
          <div className="structured-empty">
            <TerminalIcon size={24} />
            <div>
              {cards.length === 0
                ? `Chưa có nội dung chat từ ${cliName}. Hãy gửi prompt ở ô bên dưới hoặc chuyển sang Terminal.`
                : 'Không có mục nào khớp với bộ lọc hiện tại.'}
            </div>
          </div>
        ) : null}
        <div
          className="structured-rows"
          ref={chatList.rowsRef}
          style={{ height: chatList.totalHeight }}
          hidden={visibleCards.length === 0}
        >
          {chatList.indices.map((index) => {
            const card = visibleCards[index];
            const isCollapsible = card.kind === 'command' || card.kind === 'file';
            const defaultCollapsed = isCollapsible && card.lines.length > 6;
            const isCollapsed = collapsedIds[card.id] ?? defaultCollapsed;
            const bodyText = card.lines.join('\n');
            const segments = card.kind === 'info' ? splitCodeFences(bodyText) : null;

            return (
              <article
                key={card.id}
                data-card-id={card.id}
                className={`structured-card structured-card-${card.kind}`}
                style={{ top: chatList.offsets[index] }}
                onFocus={() => chatList.setFocusedId(card.id)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) chatList.setFocusedId(null);
                }}
              >
                <header
                  className="structured-card-header"
                  style={isCollapsible ? { cursor: 'pointer' } : undefined}
                  onClick={
                    isCollapsible
                      ? () =>
                          setCollapsedIds((prev) => ({
                            ...prev,
                            [card.id]: !(prev[card.id] ?? defaultCollapsed),
                          }))
                      : undefined
                  }
                >
                  <span className={`structured-badge structured-badge-${card.kind}`}>
                    {renderKindIcon(card.kind)}
                    <span>{card.kind === 'info' ? cliName : KIND_LABELS[card.kind]}</span>
                  </span>
                  <span className="structured-card-title">
                    {isCollapsible
                      ? `${card.title} (${card.lines.length} dòng · ${isCollapsed ? 'mở' : 'thu gọn'})`
                      : card.kind === 'user'
                        ? 'Prompt đã gửi'
                        : card.title}
                  </span>
                  <span className="structured-card-time">{card.timestamp}</span>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      copyText(`card-${card.id}`, bodyText);
                    }}
                    title="Copy nội dung"
                  >
                    {copiedKey === `card-${card.id}` ? 'Đã copy' : 'Copy'}
                  </button>
                </header>

                {!isCollapsed && (
                  segments ? (
                    <div className="chat-rich-body" style={{ fontSize: `${fontSize}px` }}>
                      {segments.map((seg, idx) =>
                        seg.type === 'code' ? (
                          <div key={idx} className="chat-code-block">
                            <div className="chat-code-head">
                              <span>{seg.lang}</span>
                              <button
                                type="button"
                                className="btn btn-icon-mini"
                                style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                                onClick={() => copyText(`code-${card.id}-${idx}`, seg.content)}
                              >
                                {copiedKey === `code-${card.id}-${idx}` ? 'Đã copy' : 'Copy'}
                              </button>
                            </div>
                            <pre style={{ fontSize: `${Math.max(12, fontSize - 1)}px` }}>{seg.content}</pre>
                          </div>
                        ) : (
                          <pre key={idx} className="structured-card-body" style={{ fontSize: `${fontSize}px`, padding: 0 }}>
                            {seg.content}
                          </pre>
                        )
                      )}
                    </div>
                  ) : (
                    <pre className="structured-card-body" style={{ fontSize: `${fontSize}px` }}>
                      {bodyText}
                    </pre>
                  )
                )}
              </article>
            );
          })}
        </div>

        {isStreaming && (
          <div className="chat-streaming-indicator">
            <span className="status-dot pulse green" />
            <span>{cliName} đang xử lý...</span>
          </div>
        )}

      </div>
    </div>
  );
}
