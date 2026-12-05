import { useEffect, useState } from 'react';
import {
  CURSOR_PRESETS,
  DEFAULT_APPEARANCE,
  FONT_OPTIONS,
  TERMINAL_PRESETS,
  type TerminalAppearance,
  type TerminalCursorStyle,
} from '../terminal/terminalSettings';
import { PaletteIcon } from './Icons';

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
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h3 className="modal-title">
          <PaletteIcon size={16} />
          Tùy chỉnh Terminal
        </h3>
        <button className="btn" style={{ height: 26, padding: '0 8px' }} onClick={onClose} aria-label="Đóng">
          ✕
        </button>
      </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="font-select" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Font chữ
          </label>
          <select
            id="font-select"
            className="input"
            style={{ fontFamily: 'inherit' }}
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

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="font-size-range" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Cỡ chữ: <strong style={{ color: 'var(--text-main)' }}>{draft.fontSize}px</strong>
          </label>
          <input
            id="font-size-range"
            type="range"
            min={10}
            max={24}
            value={draft.fontSize}
            onChange={(e) => update({ fontSize: Number(e.target.value) })}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Bảng màu nhanh</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {Object.entries(TERMINAL_PRESETS).map(([key, p]) => {
              const isActive =
                draft.background.toLowerCase() === p.background.toLowerCase() &&
                draft.foreground.toLowerCase() === p.foreground.toLowerCase() &&
                draft.cursor.toLowerCase() === p.cursor.toLowerCase();
              return (
                <button
                  key={key}
                  className={`btn ${isActive ? 'btn-primary' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 11 }}
                  onClick={() => update({ background: p.background, foreground: p.foreground, cursor: p.cursor })}
                >
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 3,
                      background: p.background,
                      border: `2px solid ${p.cursor}`,
                    }}
                  />
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Kiểu con trỏ</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {CURSOR_PRESETS.map((preset) => {
              const isActive =
                draft.cursorStyle === preset.cursorStyle && draft.cursorBlink === preset.cursorBlink;
              const renderPreview = (style: TerminalCursorStyle) => {
                if (style === 'block') {
                  return (
                    <span
                      style={{
                        width: 7,
                        height: 12,
                        borderRadius: 1,
                        background: draft.cursor,
                        display: 'inline-block',
                        flexShrink: 0,
                      }}
                    />
                  );
                }
                if (style === 'bar') {
                  return (
                    <span
                      style={{
                        width: 2,
                        height: 13,
                        borderRadius: 1,
                        background: draft.cursor,
                        display: 'inline-block',
                        margin: '0 2px',
                        flexShrink: 0,
                      }}
                    />
                  );
                }
                return (
                  <span
                    style={{
                      width: 9,
                      height: 12,
                      display: 'inline-flex',
                      alignItems: 'flex-end',
                      flexShrink: 0,
                    }}
                  >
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
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ color: 'var(--text-muted)' }}>Màu nền</span>
            <input type="color" value={draft.background} onChange={(e) => update({ background: e.target.value })} />
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ color: 'var(--text-muted)' }}>Màu chữ</span>
            <input type="color" value={draft.foreground} onChange={(e) => update({ foreground: e.target.value })} />
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ color: 'var(--text-muted)' }}>Con trỏ</span>
            <input type="color" value={draft.cursor} onChange={(e) => update({ cursor: e.target.value })} />
          </label>
        </div>

        <div className="modal-actions">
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
