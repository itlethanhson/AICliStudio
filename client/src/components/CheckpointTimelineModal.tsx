import { useEffect, useState } from 'react';
import {
  api,
  type CheckpointDiffResult,
  type CheckpointStatus,
  type CheckpointTimelineEntry,
} from '../api';
import { RefreshIcon, UndoIcon, XIcon } from './Icons';

interface CheckpointTimelineModalProps {
  sessionId: string;
  onRestored: (msg: string) => void;
  onClose: () => void;
}

export function CheckpointTimelineModal({
  sessionId,
  onRestored,
  onClose,
}: CheckpointTimelineModalProps) {
  const [status, setStatus] = useState<CheckpointStatus | null>(null);
  const [entries, setEntries] = useState<CheckpointTimelineEntry[]>([]);
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [diff, setDiff] = useState<CheckpointDiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [confirmRestoreHash, setConfirmRestoreHash] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadTimeline = async (preferHash?: string | null) => {
    setLoading(true);
    setErr(null);
    try {
      const res = await api.getCheckpointTimeline(sessionId, 50);
      setStatus(res.status);
      setEntries(res.entries);
      const targetHash =
        preferHash && res.entries.some((e) => e.hash === preferHash)
          ? preferHash
          : res.entries[0]?.hash ?? null;
      setSelectedHash(targetHash);
      if (targetHash) {
        await loadDiff(targetHash);
      } else {
        setDiff(null);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const loadDiff = async (hash: string) => {
    setLoadingDiff(true);
    try {
      const res = await api.getCheckpointDiff(sessionId, hash);
      setDiff(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDiff(false);
    }
  };

  useEffect(() => {
    void loadTimeline();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessionId]);

  const handleSelectEntry = (hash: string) => {
    setSelectedHash(hash);
    setConfirmRestoreHash(null);
    void loadDiff(hash);
  };

  const handleCreateCheckpoint = async () => {
    setCreating(true);
    setErr(null);
    try {
      const label = newLabel.trim() || `Manual checkpoint (${new Date().toLocaleTimeString()})`;
      const res = await api.createCheckpoint(sessionId, label);
      setNewLabel('');
      if (!res.created) {
        setErr('Không có thay đổi mới nào so với checkpoint gần nhất.');
      }
      await loadTimeline();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const handleRestore = async (hash: string) => {
    setRestoring(true);
    setErr(null);
    try {
      const res = await api.restoreCheckpoint(sessionId, hash);
      setConfirmRestoreHash(null);
      onRestored(`Đã khôi phục mã nguồn về checkpoint ${res.restoredHash.slice(0, 7)} ("${res.restoredLabel ?? 'Checkpoint'}").`);
      await loadTimeline(hash);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Shadow Git Checkpoint Timeline">
      <div className="modal-card" style={{ maxWidth: 980, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 className="modal-title">
            <UndoIcon size={15} />
            <span>Checkpoint Timeline (/timeline)</span>
            {status && (
              <span className={`badge ${status.dirty ? 'warn' : 'muted'}`} style={{ fontSize: 11 }}>
                {status.count} mốc · {status.dirty ? 'Có thay đổi chưa lưu' : 'Sạch'}
              </span>
            )}
          </h3>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-icon-mini"
              disabled={loading}
              onClick={() => void loadTimeline(selectedHash)}
            >
              <RefreshIcon size={12} />
              <span>Làm mới</span>
            </button>
            <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
              <XIcon size={13} />
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="input"
            style={{ height: 32, flex: 1, minWidth: 220, fontFamily: 'inherit', fontSize: 12 }}
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleCreateCheckpoint();
              }
            }}
            placeholder="Nhập nhãn checkpoint mới (ví dụ: Trước khi sửa auth)..."
          />
          <button
            type="button"
            className="btn btn-primary btn-icon-mini"
            style={{ height: 32, padding: '0 12px' }}
            disabled={creating}
            onClick={() => void handleCreateCheckpoint()}
          >
            {creating ? 'Đang tạo...' : '+ Lưu Checkpoint ngay'}
          </button>
        </div>

        {err && <div style={{ fontSize: 12, color: '#fca5a5' }}>{err}</div>}

        <div className="timeline-split">
          <div className="timeline-list">
            {loading && entries.length === 0 ? (
              <div className="timeline-empty">Đang tải danh sách checkpoint...</div>
            ) : entries.length === 0 ? (
              <div className="timeline-empty">
                Chưa có checkpoint nào. Bấm "+ Lưu Checkpoint ngay" hoặc gửi prompt từ Composer để tạo mốc đầu tiên.
              </div>
            ) : (
              entries.map((entry) => {
                const isSelected = selectedHash === entry.hash;
                return (
                  <div
                    key={entry.hash}
                    className={`timeline-item ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => handleSelectEntry(entry.hash)}
                  >
                    <div className="timeline-item-top">
                      <span className="timeline-hash">{entry.shortHash}</span>
                      {entry.isHead && <span className="statusbar-pill">HEAD</span>}
                      <span className="timeline-date">
                        {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : ''}
                      </span>
                    </div>
                    <div className="timeline-label">{entry.label}</div>
                    {isSelected && (
                      <div className="timeline-actions" onClick={(e) => e.stopPropagation()}>
                        {confirmRestoreHash !== entry.hash ? (
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            disabled={restoring}
                            onClick={() => setConfirmRestoreHash(entry.hash)}
                          >
                            <UndoIcon size={11} />
                            <span>Khôi phục về mốc này</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn btn-icon-mini"
                              style={{ background: 'var(--danger-soft)', color: '#fca5a5', borderColor: 'rgba(239,68,68,0.45)' }}
                              disabled={restoring}
                              onClick={() => void handleRestore(entry.hash)}
                            >
                              {restoring ? 'Đang khôi phục...' : 'Xác nhận khôi phục'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon-mini"
                              disabled={restoring}
                              onClick={() => setConfirmRestoreHash(null)}
                            >
                              Hủy
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="timeline-diff-pane">
            {loadingDiff ? (
              <div className="timeline-empty">Đang tải diff...</div>
            ) : !diff ? (
              <div className="timeline-empty">Chọn một checkpoint bên trái để xem chi tiết thay đổi.</div>
            ) : (
              <>
                <div className="timeline-diff-head">
                  <span style={{ fontWeight: 600 }}>
                    {diff.shortHash} · {diff.label}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {diff.files.length} file thay đổi
                  </span>
                </div>
                {diff.files.length > 0 && (
                  <div className="timeline-files">
                    {diff.files.map((f, idx) => (
                      <span key={`${f.status}-${f.path}-${idx}`} className="timeline-file-chip">
                        <strong style={{ color: f.status === 'A' ? '#34d399' : f.status === 'D' ? '#fca5a5' : '#60a5fa' }}>
                          {f.status}
                        </strong>{' '}
                        {f.path}
                      </span>
                    ))}
                  </div>
                )}
                <pre className="timeline-patch">
                  {(diff.patch || '(Checkpoint trống / không có thay đổi nội dung)').split('\n').map((line, i) => {
                    const cls = line.startsWith('+') && !line.startsWith('+++')
                      ? 'diff-add'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'diff-del'
                        : line.startsWith('@@')
                          ? 'diff-hunk'
                          : '';
                    return (
                      <div key={i} className={cls}>
                        {line || '\u00A0'}
                      </div>
                    );
                  })}
                </pre>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
