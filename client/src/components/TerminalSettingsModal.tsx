import { useEffect, useState } from 'react';
import {
  CURSOR_PRESETS,
  DEFAULT_APPEARANCE,
  FONT_OPTIONS,
  TERMINAL_PRESETS,
  type TerminalAppearance,
  type TerminalCursorStyle,
} from '../terminal/terminalSettings';
import { PaletteIcon, XIcon } from './Icons';

interface TerminalSettingsModalProps {
  value: TerminalAppearance;
  onChange: (next: TerminalAppearance) => void;
  onClose: () => void;
}

export function TerminalSettingsModal({ value, onChange, onClose }: TerminalSettingsModalProps) {
  const [draft, setDraft] = useState<TerminalAppearance>(value);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const update = (patch: Partial<TerminalAppearance>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onChange(next);
  };

  return (
    <aside className="floating-drawer-right" role="dialog" aria-label="Tùy chỉnh Giao diện Terminal">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 10, borderBottom: '1px solid var(--border-subtle)' }}>
        <h3 className="modal-title" style={{ margin: 0 }}>
          <PaletteIcon size={16} />
          <span>Tùy chỉnh Terminal</span>
        </h3>
        <button className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
          <XIcon size={13} />
        </button>
      </div>

      {/* Live Preview */}
      <div
        style={{
          borderRadius: 8,
          border: '1px solid var(--border-strong)',
          background: draft.background,
          color: draft.foreground,
          fontFamily: draft.fontFamily,
          fontSize: Math.min(15, Math.max(11, draft.fontSize)),
          lineHeight: 1.5,
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.04)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, opacity: 0.72, fontSize: 10, marginBottom: 2 }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#ef4444' }} />
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#eab308' }} />
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#22c55e' }} />
          <span style={{ marginLeft: 4 }}>Preview</span>
        </div>
        <div>
          <span style={{ color: '#34d399' }}>~/workspace</span>{' '}
          <span style={{ opacity: 0.7 }}>$</span>{' '}
          <span>codex --status</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{ color: '#38bdf8' }}>✓ Ready</span>
          <span style={{ opacity: 0.75 }}>· Waiting for prompt</span>
          {draft.cursorStyle === 'block' && (
            <span style={{ width: 7, height: 14, background: draft.cursor, display: 'inline-block', opacity: 0.9 }} />
          )}
          {draft.cursorStyle === 'bar' && (
            <span style={{ width: 2, height: 14, background: draft.cursor, display: 'inline-block' }} />
          )}
          {draft.cursorStyle === 'underline' && (
            <span style={{ width: 8, height: 2, background: draft.cursor, display: 'inline-block', alignSelf: 'flex-end', marginBottom: 2 }} />
          )}
        </div>
      </div>

      {/* Typography section */}
      <div className="summary-cell" style={{ padding: '10px 12px', gap: 10 }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          Font &amp; Kích thước
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label htmlFor="font-select" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Font chữ
          </label>
          <select
            id="font-select"
            className="input"
            style={{ fontFamily: 'inherit', height: 32 }}
            value={FONT_OPTIONS.includes(draft.fontFamily) ? draft.fontFamily : 'custom'}
            onChange={(e) => {
              if (e.target.value !== 'custom') update({ fontFamily: e.target.value });
            }}
          >
            {FONT_OPTIONS.map((f) => (
              <option key={f} value={f}>
                {f.split(',')[0].replace(/'/g, '')}
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label htmlFor="font-size-range" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Cỡ chữ
            </label>
            <span style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)', fontWeight: 600, color: '#34d399' }}>
              {draft.fontSize}px
            </span>
          </div>
          <input
            id="font-size-range"
            type="range"
            min={10}
            max={24}
            style={{ accentColor: '#10b981', cursor: 'pointer' }}
            value={draft.fontSize}
            onChange={(e) => update({ fontSize: Number(e.target.value) })}
          />
        </div>
      </div>

      {/* Theme Presets */}
      <div className="summary-cell" style={{ padding: '10px 12px', gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          Bảng màu chủ đề
        </span>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {Object.entries(TERMINAL_PRESETS).map(([key, p]) => {
            const isActive =
              draft.background.toLowerCase() === p.background.toLowerCase() &&
              draft.foreground.toLowerCase() === p.foreground.toLowerCase() &&
              draft.cursor.toLowerCase() === p.cursor.toLowerCase();
            return (
              <button
                key={key}
                type="button"
                className={`btn ${isActive ? 'btn-primary' : ''}`}
                style={{ height: 30, padding: '0 9px', fontSize: 11, justifyContent: 'flex-start', gap: 7 }}
                onClick={() => update({ background: p.background, foreground: p.foreground, cursor: p.cursor })}
              >
                <span
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: 4,
                    background: p.background,
                    border: `2px solid ${p.cursor}`,
                    flexShrink: 0,
                  }}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Cursor & Custom Colors */}
      <div className="summary-cell" style={{ padding: '10px 12px', gap: 10 }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          Con trỏ &amp; Màu tùy chỉnh
        </span>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {CURSOR_PRESETS.map((preset) => {
            const isActive =
              draft.cursorStyle === preset.cursorStyle && draft.cursorBlink === preset.cursorBlink;
            const renderPreview = (style: TerminalCursorStyle) => {
              if (style === 'block') {
                return (
                  <span style={{ width: 7, height: 12, borderRadius: 1, background: draft.cursor, display: 'inline-block', flexShrink: 0 }} />
                );
              }
              if (style === 'bar') {
                return (
                  <span style={{ width: 2, height: 13, borderRadius: 1, background: draft.cursor, display: 'inline-block', margin: '0 2px', flexShrink: 0 }} />
                );
              }
              return (
                <span style={{ width: 9, height: 12, display: 'inline-flex', alignItems: 'flex-end', flexShrink: 0 }}>
                  <span style={{ width: '100%', height: 2, background: draft.cursor, borderRadius: 1 }} />
                </span>
              );
            };
            return (
              <button
                key={preset.id}
                type="button"
                className={`btn ${isActive ? 'btn-primary' : ''}`}
                style={{ height: 30, padding: '0 8px', fontSize: 11, justifyContent: 'flex-start', gap: 8 }}
                onClick={() => update({ cursorStyle: preset.cursorStyle, cursorBlink: preset.cursorBlink })}
              >
                {renderPreview(preset.cursorStyle)}
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          <label style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ color: 'var(--text-muted)' }}>Màu nền</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 6px', borderRadius: 6, background: 'var(--bg-canvas)', border: '1px solid var(--border-subtle)' }}>
              <input type="color" style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }} value={draft.background} onChange={(e) => update({ background: e.target.value })} />
              <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>{draft.background}</span>
            </div>
          </label>
          <label style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ color: 'var(--text-muted)' }}>Màu chữ</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 6px', borderRadius: 6, background: 'var(--bg-canvas)', border: '1px solid var(--border-subtle)' }}>
              <input type="color" style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }} value={draft.foreground} onChange={(e) => update({ foreground: e.target.value })} />
              <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>{draft.foreground}</span>
            </div>
          </label>
          <label style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ color: 'var(--text-muted)' }}>Con trỏ</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 6px', borderRadius: 6, background: 'var(--bg-canvas)', border: '1px solid var(--border-subtle)' }}>
              <input type="color" style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }} value={draft.cursor} onChange={(e) => update({ cursor: e.target.value })} />
              <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>{draft.cursor}</span>
            </div>
          </label>
        </div>
      </div>

      <div className="modal-actions" style={{ marginTop: 2 }}>
        <button
          className="btn"
          onClick={() => {
            setDraft(DEFAULT_APPEARANCE);
            onChange(DEFAULT_APPEARANCE);
          }}
        >
          Mặc định
        </button>
        <button className="btn btn-primary" onClick={onClose}>
          Xong
        </button>
      </div>
    </aside>
  );
}
