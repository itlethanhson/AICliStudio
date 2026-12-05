import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, ChevronDownIcon, SearchIcon } from './Icons';

export interface PillOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  group?: string;
}

interface PillSelectProps<T extends string> {
  icon: ReactNode;
  label: string;
  value: T;
  options: PillOption<T>[];
  disabled?: boolean;
  tone?: 'default' | 'warn';
  variant?: 'boxed' | 'ghost';
  title?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  filterToggle?: {
    label: string;
    active: boolean;
    onToggle: () => void;
  };
  onChange: (next: T) => void;
}

export function PillSelect<T extends string>({
  icon,
  label,
  value,
  options,
  disabled,
  tone = 'default',
  variant = 'boxed',
  title,
  searchable = false,
  searchPlaceholder = 'Tìm kiếm...',
  filterToggle,
  onChange,
}: PillSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (searchable) {
      window.setTimeout(() => searchRef.current?.focus(), 0);
    }
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  const visibleOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searchable || !q) return options;
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.description ?? ''} ${opt.group ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query, searchable]);

  return (
    <div ref={rootRef} className="pill-select-wrap">
      <button
        type="button"
        className={`btn pill-trigger ${variant === 'ghost' ? 'ghost' : ''} ${tone === 'warn' ? 'warn' : ''}`}
        disabled={disabled}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {icon}
        <span className="pill-label">{label}:</span>
        <span className="pill-value">{current?.label ?? value}</span>
        <ChevronDownIcon size={12} />
      </button>

      {open && (
        <div className="popover-menu" role="menu" aria-label={label}>
          {searchable && (
            <div className="popover-search-row">
              <SearchIcon size={12} />
              <input
                ref={searchRef}
                type="text"
                className="popover-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
              />
              {filterToggle && (
                <button
                  type="button"
                  className={`popover-filter-chip ${filterToggle.active ? 'active' : ''}`}
                  onClick={filterToggle.onToggle}
                  title={`Lọc theo ${filterToggle.label}`}
                >
                  {filterToggle.label}
                </button>
              )}
            </div>
          )}
          {visibleOptions.length === 0 ? (
            <div className="popover-empty">Không tìm thấy kết quả phù hợp</div>
          ) : (
            visibleOptions.map((opt, idx) => {
              const active = opt.value === value;
              const prevGroup = idx > 0 ? visibleOptions[idx - 1].group : undefined;
              const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
            return (
              <div key={opt.value}>
                {showGroupHeader && (
                  <div className={`popover-group-label ${idx > 0 ? 'has-sep' : ''}`}>
                    {opt.group}
                  </div>
                )}
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`popover-item ${active ? 'active' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    if (opt.value !== value) onChange(opt.value);
                  }}
                >
                  <div className="popover-item-head">
                    <span>{opt.label}</span>
                    {active && <CheckIcon size={13} />}
                  </div>
                  {opt.description && <div className="popover-item-desc">{opt.description}</div>}
                </button>
              </div>
            );
          })
          )}
        </div>
      )}
    </div>
  );
}
