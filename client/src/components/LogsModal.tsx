import { useEffect, useMemo, useState } from 'react';
import { api, type SystemLogEntry } from '../api';
import { RefreshIcon, TrashIcon, XIcon } from './Icons';

interface LogsModalProps {
  onClose: () => void;
}

export function LogsModal({ onClose }: LogsModalProps) {
  const [entries, setEntries] = useState<SystemLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'slow' | 'warn'>('all');

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getLogs(250);
      setEntries(Array.isArray(res?.entries) ? res.entries : []);
    } catch {
      setEntries([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const visible = useMemo(() => {
    return entries.filter((e) => {
      if (filter === 'slow') return typeof e.durationMs === 'number' && e.durationMs >= 300;
      if (filter === 'warn') return e.level === 'WARN' || e.level === 'ERROR' || e.level === 'SECURITY';
      return true;
    });
  }, [entries, filter]);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Nhật ký hoạt động & Hiệu năng" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 820, maxHeight: '88vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 className="modal-title">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
            Nhật ký hoạt động &amp; Hiệu năng
          </h3>
          <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div className="git-mgr-tabs" style={{ margin: 0 }}>
            <button type="button" className={`git-mgr-tab ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
              Tất cả ({entries.length})
            </button>
            <button type="button" className={`git-mgr-tab ${filter === 'slow' ? 'active' : ''}`} onClick={() => setFilter('slow')}>
              Chậm &ge; 300ms
            </button>
            <button type="button" className={`git-mgr-tab ${filter === 'warn' ? 'active' : ''}`} onClick={() => setFilter('warn')}>
              Cảnh báo / Lỗi
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button type="button" className="btn btn-icon-mini" onClick={() => void load()} disabled={loading}>
              <RefreshIcon size={12} />
              <span>{loading ? 'Đang tải...' : 'Làm mới'}</span>
            </button>
            <button
              type="button"
              className="btn btn-icon-mini"
              onClick={async () => {
                await api.clearLogs().catch(() => {});
                setEntries([]);
              }}
            >
              <TrashIcon size={12} />
              <span>Xoá logs</span>
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontFamily: 'var(--font-mono)', fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
          {visible.length === 0 ? (
            <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-muted)' }}>
              {loading ? 'Đang đọc server.log...' : 'Chưa có bản ghi log nào khớp bộ lọc.'}
            </div>
          ) : (
            visible.map((e, i) => {
              const isErr = e.level === 'ERROR' || e.level === 'SECURITY';
              const isWarn = e.level === 'WARN' || (typeof e.durationMs === 'number' && e.durationMs >= 500);
              const levelColor = isErr ? '#ef4444' : isWarn ? '#f59e0b' : '#10b981';
              const timeStr = e.ts
                ? new Date(e.ts).toLocaleTimeString('vi-VN', { hour12: false })
                : '';
              return (
                <div
                  key={`${e.ts}-${i}`}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '6px 9px',
                    borderRadius: 6,
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: 1 }}>
                    <span style={{ color: 'var(--text-dim)', flexShrink: 0 }}>{timeStr}</span>
                    <span style={{ color: levelColor, fontWeight: 600, flexShrink: 0 }}>{e.level}</span>
                    <span style={{ color: 'var(--text-main)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {e.message}
                    </span>
                  </div>
                  {typeof e.durationMs === 'number' && (
                    <span style={{ color: e.durationMs >= 500 ? '#f59e0b' : '#10b981', flexShrink: 0, fontWeight: 600 }}>
                      {e.durationMs}ms
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
