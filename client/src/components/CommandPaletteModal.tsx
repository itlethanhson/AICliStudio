import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SearchIcon, XIcon } from './Icons';

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  keywords?: string;
  disabled?: boolean;
  icon?: ReactNode;
  run: () => void;
}

interface CommandPaletteModalProps {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}

export function CommandPaletteModal({ open, commands, onClose }: CommandPaletteModalProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((cmd) => {
      const haystack = `${cmd.category} ${cmd.label} ${cmd.keywords || ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [commands, query]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd || cmd.disabled) return;
    onClose();
    cmd.run();
  };

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
    >
      <div
        className="modal-card palette-card"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((idx) =>
              filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            execute(filtered[activeIndex]);
          }
        }}
      >
        <div className="palette-search-row">
          <SearchIcon size={15} />
          <input
            ref={inputRef}
            className="palette-search-input"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Gõ lệnh hoặc tìm tính năng (ví dụ: restart, code, diff, claude, /undo)..."
          />
          <kbd className="palette-kbd">Esc</kbd>
          <button
            type="button"
            className="btn-icon-only"
            onClick={onClose}
            aria-label="Đóng Command Palette"
          >
            <XIcon size={14} />
          </button>
        </div>

        <div className="palette-list">
          {filtered.length === 0 ? (
            <div className="palette-empty">Không tìm thấy lệnh phù hợp với &ldquo;{query}&rdquo;</div>
          ) : (
            filtered.map((cmd, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={cmd.id}
                  type="button"
                  disabled={cmd.disabled}
                  className={`palette-item ${isSelected ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(cmd)}
                >
                  <div className="palette-item-left">
                    {cmd.icon && <span className="palette-item-icon">{cmd.icon}</span>}
                    <span className="palette-item-cat">{cmd.category}</span>
                    <span className="palette-item-label">{cmd.label}</span>
                  </div>
                  {cmd.shortcut && <kbd className="palette-kbd">{cmd.shortcut}</kbd>}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
