import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon } from './Icons';

export interface PillSubOption {
  key: string;
  label: string;
  active: boolean;
  onSelect: () => void;
}

export interface PillOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  group?: string;
  icon?: ReactNode;
  toneClass?: string;
  subOptions?: PillSubOption[];
}

interface PillSelectProps<T extends string> {
  icon: ReactNode;
  label: string;
  value: T;
  options: PillOption<T>[];
  disabled?: boolean;
  tone?: 'default' | 'warn';
  variant?: 'boxed' | 'ghost';
  placement?: 'down' | 'up';
  title?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  filterToggle?: {
    label: string;
    active: boolean;
    onToggle: () => void;
  };
  footer?: ReactNode | ((close: () => void) => ReactNode);
  menuMaxHeight?: number | string;
  onOpen?: () => void;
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
  placement = 'down',
  title,
  searchable = false,
  searchPlaceholder = 'Tìm kiếm...',
  filterToggle,
  footer,
  menuMaxHeight,
  onOpen,
  onChange,
}: PillSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hoveredSub, setHoveredSub] = useState<{
    key: string;
    top: number;
    left: number;
    items: PillSubOption[];
  } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const closeSubTimerRef = useRef<number | null>(null);

  const clearSubTimer = () => {
    if (closeSubTimerRef.current !== null) {
      window.clearTimeout(closeSubTimerRef.current);
      closeSubTimerRef.current = null;
    }
  };

  const scheduleCloseSub = () => {
    clearSubTimer();
    closeSubTimerRef.current = window.setTimeout(() => {
      setHoveredSub(null);
    }, 140);
  };

  useEffect(() => {
    if (!open) {
      setQuery('');
      setHoveredSub(null);
      clearSubTimer();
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
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {current?.icon ?? icon}
        <span className="pill-label">{label}:</span>
        <span className="pill-value">{current?.label ?? value}</span>
        <ChevronDownIcon size={12} />
      </button>

      {open && (
        <div
          className={`popover-menu ${placement === 'up' ? 'popover-menu--up' : ''}`}
          style={menuMaxHeight !== undefined ? { maxHeight: menuMaxHeight } : undefined}
          role="menu"
          aria-label={label}
        >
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
              const hasSub = Boolean(opt.subOptions && opt.subOptions.length > 0);
              const active = opt.value === value || Boolean(opt.subOptions?.some((s) => s.active));
              const prevGroup = idx > 0 ? visibleOptions[idx - 1].group : undefined;
              const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
            return (
              <div
                key={`${opt.value}-${opt.label}`}
                onMouseEnter={(e) => {
                  clearSubTimer();
                  if (!hasSub || !opt.subOptions) {
                    setHoveredSub(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const subW = 148;
                  const placeLeft = rect.left >= subW + 12;
                  const left = placeLeft ? rect.left - subW - 6 : rect.right + 6;
                  const maxTop = Math.max(8, window.innerHeight - opt.subOptions.length * 32 - 20);
                  const top = Math.min(rect.top, maxTop);
                  setHoveredSub({ key: opt.value, top, left, items: opt.subOptions });
                }}
                onMouseLeave={scheduleCloseSub}
              >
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
                    setHoveredSub(null);
                    if (opt.value !== value) onChange(opt.value);
                  }}
                >
                  <div className="popover-item-head">
                    <span className={`popover-item-title-wrap ${opt.toneClass || ''}`}>
                      {opt.icon && <span className="popover-item-icon">{opt.icon}</span>}
                      {(() => {
                        const m = opt.toneClass?.startsWith('model-tone-')
                          ? opt.label.match(/^(.*?)(\s*(?:\([^)]+\)|(?:Low|Medium|High|Minimal|Max|Thinking)))$/i)
                          : null;
                        if (m && m[1]) {
                          return (
                            <span>
                              {m[1]}
                              <span className="model-effort-suffix">{m[2]}</span>
                            </span>
                          );
                        }
                        return <span>{opt.label}</span>;
                      })()}
                    </span>
                    <span className="popover-item-right">
                      {active && <CheckIcon size={13} />}
                      {hasSub && <ChevronRightIcon size={12} />}
                    </span>
                  </div>
                  {opt.description && <div className="popover-item-desc">{opt.description}</div>}
                </button>
              </div>
            );
          })
          )}
          {footer && (
            <div className="popover-footer">
              {typeof footer === 'function'
                ? footer(() => {
                    setOpen(false);
                    setHoveredSub(null);
                  })
                : footer}
            </div>
          )}
        </div>
      )}
      {open && hoveredSub && (
        <div
          className="popover-submenu"
          style={{ top: hoveredSub.top, left: hoveredSub.left }}
          role="menu"
          onMouseEnter={clearSubTimer}
          onMouseLeave={scheduleCloseSub}
        >
          <div className="popover-submenu-title">Effort</div>
          {hoveredSub.items.map((sub) => (
            <button
              key={sub.key}
              type="button"
              className={`popover-item popover-subitem ${sub.active ? 'active' : ''}`}
              onClick={() => {
                setOpen(false);
                setHoveredSub(null);
                sub.onSelect();
              }}
            >
              <div className="popover-item-head">
                <span>{sub.label}</span>
                {sub.active && <CheckIcon size={13} />}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
