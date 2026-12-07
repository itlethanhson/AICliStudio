import { useEffect, useRef, useState } from 'react';
import {
  api,
  type AgyConversationItem,
  type ProjectContextData,
  type RuleTargetState,
  type SharedContextData,
} from '../api';
import { FileTextIcon, RefreshIcon, SendIcon, SparklesIcon, TrashIcon, XIcon } from './Icons';
import { MarkdownPreview } from './MarkdownPreview';

interface SharedContextModalProps {
  workspacePath: string;
  sessionId?: string;
  onSendToTerminal: (text: string) => void;
  onClose: () => void;
}

const STATE_LABELS: Record<RuleTargetState, string> = {
  missing: 'Chưa có',
  symlink: 'Symlink',
  synced: 'Đã đồng bộ',
  custom: 'Có nội dung riêng',
};

export function SharedContextModal({
  workspacePath,
  sessionId,
  onSendToTerminal,
  onClose,
}: SharedContextModalProps) {
  const [tab, setTab] = useState<'memory' | 'history' | 'rules' | 'handoff'>('memory');
  const [projectCtx, setProjectCtx] = useState<ProjectContextData | null>(null);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [selectedTranscript, setSelectedTranscript] = useState<{ id: string; text: string } | null>(null);

  const [data, setData] = useState<SharedContextData | null>(null);
  const [rulesDraft, setRulesDraft] = useState('');
  const [handoffDraft, setHandoffDraft] = useState('');
  const [forceOverwrite, setForceOverwrite] = useState(false);
  const [agyConvs, setAgyConvs] = useState<AgyConversationItem[]>([]);
  const [exportingId, setExportingId] = useState<string | null>(null);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editorHeight, setEditorHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('aiclistudio_context_editor_height'));
      return Number.isFinite(saved) && saved >= 180 && saved <= 720 ? saved : 320;
    } catch {
      return 320;
    }
  });
  const [viewMode, setViewMode] = useState<'preview' | 'edit' | 'split'>(() => {
    try {
      const saved = localStorage.getItem('aiclistudio_context_view_mode');
      return saved === 'preview' || saved === 'edit' || saved === 'split' ? saved : 'preview';
    } catch {
      return 'preview';
    }
  });
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [syncTick, setSyncTick] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const syncLineFromTextarea = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart ?? 0;
    const line = el.value.slice(0, pos).split(/\r?\n/).length;
    setActiveLine(line);
    setSyncTick((n) => n + 1);
  };

  const jumpToLineInTextarea = (line: number) => {
    setActiveLine(line);
    setSyncTick((n) => n + 1);
    const el = textareaRef.current;
    if (!el) return;

    const rawLines = el.value.split('\n');
    const targetIdx = Math.max(0, Math.min(rawLines.length - 1, line - 1));
    let startOffset = 0;
    for (let i = 0; i < targetIdx; i++) {
      startOffset += rawLines[i].length + 1;
    }
    const endOffset = startOffset + rawLines[targetIdx].replace(/\r$/, '').length;

    // Measure exact vertical Y offset of startOffset (handles word-wrapping accurately)
    const cs = window.getComputedStyle(el);
    const mirror = document.createElement('div');
    mirror.style.position = 'fixed';
    mirror.style.top = '-9999px';
    mirror.style.left = '-9999px';
    mirror.style.visibility = 'hidden';
    mirror.style.pointerEvents = 'none';
    mirror.style.boxSizing = cs.boxSizing;
    mirror.style.width = `${el.clientWidth}px`;
    mirror.style.padding = cs.padding;
    mirror.style.border = cs.border;
    mirror.style.fontFamily = cs.fontFamily;
    mirror.style.fontSize = cs.fontSize;
    mirror.style.fontWeight = cs.fontWeight;
    mirror.style.lineHeight = cs.lineHeight;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize;
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.wordWrap = 'break-word';
    mirror.style.overflowWrap = 'break-word';

    mirror.textContent = el.value.slice(0, startOffset);
    const marker = document.createElement('span');
    marker.textContent = '\u200b';
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const targetTop = Math.max(0, marker.offsetTop - el.clientHeight * 0.25);
    document.body.removeChild(mirror);

    el.focus({ preventScroll: true });
    el.setSelectionRange(startOffset, endOffset);
    window.requestAnimationFrame(() => {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    });
  };

  const updateEditorHeight = (next: number) => {
    const clamped = Math.max(180, Math.min(720, Math.round(next)));
    setEditorHeight(clamped);
    try {
      localStorage.setItem('aiclistudio_context_editor_height', String(clamped));
    } catch {
      // ignore storage errors
    }
  };

  const updateViewMode = (mode: 'preview' | 'edit' | 'split') => {
    setViewMode(mode);
    try {
      localStorage.setItem('aiclistudio_context_view_mode', mode);
    } catch {
      // ignore storage errors
    }
  };

  const renderContextEditor = (opts: {
    value: string;
    onChange: (next: string) => void;
    placeholder: string;
    emptyText: string;
  }) => {
    const lineCount = opts.value ? opts.value.split(/\r?\n/).length : 0;
    const charCount = opts.value.length;
    const editorEl = (
      <textarea
        ref={textareaRef}
        className="context-editor-textarea"
        style={{ height: editorHeight }}
        value={opts.value}
        onChange={(e) => {
          opts.onChange(e.target.value);
          syncLineFromTextarea(e.currentTarget);
        }}
        onClick={(e) => syncLineFromTextarea(e.currentTarget)}
        onKeyUp={(e) => syncLineFromTextarea(e.currentTarget)}
        onSelect={(e) => syncLineFromTextarea(e.currentTarget)}
        onMouseUp={(e) => {
          const h = Math.round(e.currentTarget.getBoundingClientRect().height);
          if (h >= 180 && h !== editorHeight) updateEditorHeight(h);
        }}
        placeholder={opts.placeholder}
      />
    );
    const previewEl = (
      <MarkdownPreview
        content={opts.value}
        emptyText={opts.emptyText}
        height={editorHeight}
        activeLine={viewMode === 'split' ? activeLine : null}
        syncTick={syncTick}
        onLineClick={viewMode === 'split' ? jumpToLineInTextarea : undefined}
      />
    );

    return (
      <div className="context-editor-wrap">
        <div className="context-editor-toolbar">
          <div className="context-editor-sizes">
            {(
              [
                ['preview', 'Xem trước'],
                ['edit', 'Sửa'],
                ['split', 'Chia đôi'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={`btn btn-icon-mini ${viewMode === mode ? 'btn-primary' : ''}`}
                onClick={() => updateViewMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          <span>
            {lineCount} dòng · {charCount} ký tự · Kéo góc dưới để chỉnh chiều cao
          </span>
          <div className="context-editor-sizes">
            <span>Chiều cao:</span>
            {[220, 320, 480].map((h) => (
              <button
                key={h}
                type="button"
                className={`btn btn-icon-mini ${editorHeight === h ? 'btn-primary' : ''}`}
                onClick={() => updateEditorHeight(h)}
              >
                {h}px
              </button>
            ))}
          </div>
        </div>

        {viewMode === 'preview' && previewEl}
        {viewMode === 'edit' && editorEl}
        {viewMode === 'split' && (
          <div className="context-split-grid">
            {editorEl}
            {previewEl}
          </div>
        )}
      </div>
    );
  };
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [deletingHistory, setDeletingHistory] = useState(false);

  const load = async () => {
    setLoading(true);
    setErr(null);
    const errors: string[] = [];
    try {
      if (workspacePath) {
        try {
          const ctx = await api.getProjectContext(workspacePath);
          setProjectCtx(ctx);
          setMemoryDraft(ctx.content);
        } catch (e) {
          errors.push(e instanceof Error ? e.message : String(e));
        }
      }
      if (sessionId) {
        try {
          const [res, agyRes] = await Promise.all([
            api.getSharedContext(sessionId),
            api.listAgyConversations(workspacePath ? { workspace: workspacePath } : undefined).catch(() => ({ conversations: [] })),
          ]);
          setData(res);
          setRulesDraft(res.rulesContent);
          setHandoffDraft(res.handoffContent);
          setAgyConvs(agyRes.conversations);
        } catch (e) {
          errors.push(e instanceof Error ? e.message : String(e));
        }
      }
      if (errors.length > 0) {
        setErr(errors.join(' | '));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workspacePath, sessionId]);

  const handleSaveMemory = async () => {
    if (!workspacePath) return;
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.saveProjectContext(workspacePath, memoryDraft);
      setProjectCtx(res);
      setStatusMsg('Đã lưu Project Memory (AGENTS.md).');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleHistory = async (enabled: boolean) => {
    if (!workspacePath) return;
    try {
      await api.setHistoryEnabled(workspacePath, enabled);
      setProjectCtx((prev) => (prev ? { ...prev, historyEnabled: enabled } : prev));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleViewTranscript = async (id: string) => {
    if (!workspacePath) return;
    try {
      const res = await api.getHistoryTranscript(workspacePath, id);
      setSelectedTranscript({ id, text: res.transcript });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteHistory = async (id: string) => {
    if (!workspacePath) return;
    try {
      await api.deleteHistorySession(workspacePath, id);
      if (selectedTranscript?.id === id) setSelectedTranscript(null);
      setSelectedHistoryIds((prev) => prev.filter((item) => item !== id));
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleHistorySelection = (id: string) => {
    setSelectedHistoryIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const historyItems = projectCtx?.history ?? [];
  const allHistorySelected =
    historyItems.length > 0 && historyItems.every((h) => selectedHistoryIds.includes(h.sessionId));
  const zeroKbHistoryIds = historyItems
    .filter((h) => (h.bytes / 1024).toFixed(1) === '0.0')
    .map((h) => h.sessionId);
  const allZeroKbSelected =
    zeroKbHistoryIds.length > 0 && zeroKbHistoryIds.every((id) => selectedHistoryIds.includes(id));

  const toggleSelectAllHistory = () => {
    if (allHistorySelected) {
      setSelectedHistoryIds([]);
    } else {
      setSelectedHistoryIds(historyItems.map((h) => h.sessionId));
    }
  };

  const toggleSelectZeroKbHistory = () => {
    if (zeroKbHistoryIds.length === 0) return;
    if (allZeroKbSelected) {
      const zeroSet = new Set(zeroKbHistoryIds);
      setSelectedHistoryIds((prev) => prev.filter((id) => !zeroSet.has(id)));
    } else {
      setSelectedHistoryIds((prev) => Array.from(new Set([...prev, ...zeroKbHistoryIds])));
    }
  };

  const handleDeleteSelectedHistory = async () => {
    if (!workspacePath || selectedHistoryIds.length === 0) return;
    setDeletingHistory(true);
    setErr(null);
    setStatusMsg(null);
    try {
      await Promise.all(
        selectedHistoryIds.map((id) => api.deleteHistorySession(workspacePath, id))
      );
      if (selectedTranscript && selectedHistoryIds.includes(selectedTranscript.id)) {
        setSelectedTranscript(null);
      }
      const count = selectedHistoryIds.length;
      setSelectedHistoryIds([]);
      await load();
      setStatusMsg(`Đã xóa ${count} phiên lịch sử đã chọn.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleDeleteAllHistory = async () => {
    if (!workspacePath) return;
    setDeletingHistory(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.deleteAllHistory(workspacePath);
      setSelectedTranscript(null);
      setSelectedHistoryIds([]);
      setConfirmDeleteAll(false);
      await load();
      setStatusMsg(`Đã xóa toàn bộ ${res.deleted} phiên lịch sử.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleSaveRules = async () => {
    if (!sessionId) return;
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.saveSharedRules(sessionId, rulesDraft, forceOverwrite);
      setData(res);
      setStatusMsg('Đã lưu .agents/rules.md và đồng bộ sang AGENTS.md / CLAUDE.md.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveHandoff = async () => {
    if (!sessionId) return;
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.saveHandoff(sessionId, handoffDraft);
      setData(res);
      setStatusMsg('Đã lưu .agents/context_handoff.md.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportFromAgy = async (convId: string) => {
    if (!sessionId) return;
    setExportingId(convId);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.exportAgyToHandoff(sessionId, convId);
      setHandoffDraft(res.content);
      setStatusMsg(`Đã trích xuất conversation Agy (${convId.slice(0, 8)}) vào .agents/context_handoff.md!`);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setExportingId(null);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Memory, Lịch sử & Context Handoff">
      <div className="modal-card" style={{ maxWidth: viewMode === 'split' && (tab === 'memory' || tab === 'rules' || tab === 'handoff') ? 1040 : 860, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 className="modal-title">
            <FileTextIcon size={16} />
            Ngữ cảnh xuyên suốt & Lịch sử Phiên
          </h3>
          <button className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button className={`btn btn-icon-mini ${tab === 'memory' ? 'btn-primary' : ''}`} onClick={() => setTab('memory')}>
            Project Memory (AGENTS.md)
          </button>
          <button className={`btn btn-icon-mini ${tab === 'history' ? 'btn-primary' : ''}`} onClick={() => setTab('history')}>
            Lịch sử Phiên ({projectCtx?.history.length ?? 0})
          </button>
          {sessionId && (
            <>
              <button className={`btn btn-icon-mini ${tab === 'rules' ? 'btn-primary' : ''}`} onClick={() => setTab('rules')}>
                Rules (.agents/rules.md)
              </button>
              <button className={`btn btn-icon-mini ${tab === 'handoff' ? 'btn-primary' : ''}`} onClick={() => setTab('handoff')}>
                Handoff
              </button>
            </>
          )}
        </div>

        {err && <div style={{ fontSize: 12, color: '#fca5a5' }}>Lỗi: {err}</div>}
        {statusMsg && <div style={{ fontSize: 12, color: '#34d399' }}>{statusMsg}</div>}

        {tab === 'memory' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {loading
                  ? 'Đang tải AGENTS.md...'
                  : projectCtx?.exists
                  ? `Cập nhật: ${new Date(projectCtx.updatedAt!).toLocaleString()}`
                  : 'Chưa có AGENTS.md (sẽ tạo khi lưu)'}
                {workspacePath ? ` · ${workspacePath}` : ''}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-icon-mini" disabled={loading || !workspacePath} onClick={() => load()} title="Tải lại nội dung AGENTS.md từ ổ đĩa">
                  <RefreshIcon size={12} />
                  <span>Tải lại</span>
                </button>
                {sessionId && (
                  <>
                    <button
                      className="btn btn-icon-mini"
                      onClick={() => {
                        onSendToTerminal(
                          'Hãy cập nhật ngắn gọn file AGENTS.md (kiến trúc, việc đã xong, việc đang làm dở) để phiên sau hoặc CLI khác đọc tiếp.'
                        );
                        onClose();
                      }}
                    >
                      <SparklesIcon size={12} />
                      <span>Yêu cầu AI cập nhật</span>
                    </button>
                    <button
                      className="btn btn-primary btn-icon-mini"
                      disabled={!projectCtx?.exists}
                      onClick={() => {
                        onSendToTerminal('@AGENTS.md Hãy đọc Project Memory trong AGENTS.md và tiếp tục công việc.');
                        onClose();
                      }}
                    >
                      <SendIcon size={12} />
                      <span>Nạp vào CLI</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {renderContextEditor({
              value: memoryDraft,
              onChange: setMemoryDraft,
              placeholder: loading ? 'Đang tải nội dung AGENTS.md...' : 'Nhập hoặc dán nội dung Project Memory (AGENTS.md)...',
              emptyText: loading ? 'Đang tải nội dung AGENTS.md...' : 'Chưa có nội dung AGENTS.md.',
            })}

            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Đóng</button>
              <button className="btn btn-primary" disabled={!workspacePath} onClick={handleSaveMemory}>
                Lưu AGENTS.md
              </button>
            </div>
          </>
        )}

        {tab === 'history' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={projectCtx?.historyEnabled ?? true}
                  onChange={(e) => handleToggleHistory(e.target.checked)}
                />
                <span>Tự động lưu transcript sạch cho workspace này (tối đa 50 phiên / 30 ngày)</span>
              </label>
            </div>

            {historyItems.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={allHistorySelected}
                      onChange={toggleSelectAllHistory}
                    />
                    <span>Chọn tất cả ({selectedHistoryIds.length}/{historyItems.length})</span>
                  </label>
                  {zeroKbHistoryIds.length > 0 && (
                    <button
                      type="button"
                      className={`btn btn-icon-mini ${allZeroKbSelected ? 'btn-primary' : ''}`}
                      onClick={toggleSelectZeroKbHistory}
                      title="Chọn / bỏ chọn nhanh tất cả phiên có dung lượng 0.0 KB"
                    >
                      <span>Chọn phiên 0.0 KB ({zeroKbHistoryIds.length})</span>
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {selectedHistoryIds.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      disabled={deletingHistory}
                      onClick={handleDeleteSelectedHistory}
                    >
                      <TrashIcon size={11} />
                      <span>Xóa đã chọn ({selectedHistoryIds.length})</span>
                    </button>
                  )}
                  {!confirmDeleteAll ? (
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      style={{ color: '#fca5a5' }}
                      disabled={deletingHistory}
                      onClick={() => setConfirmDeleteAll(true)}
                    >
                      <TrashIcon size={11} />
                      <span>Xóa tất cả</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-icon-mini"
                        style={{ background: 'var(--danger-soft)', color: '#fca5a5', borderColor: 'rgba(239,68,68,0.45)' }}
                        disabled={deletingHistory}
                        onClick={handleDeleteAllHistory}
                      >
                        {deletingHistory ? 'Đang xóa...' : 'Xác nhận xóa tất cả'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon-mini"
                        disabled={deletingHistory}
                        onClick={() => setConfirmDeleteAll(false)}
                      >
                        Hủy
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="dir-list" style={{ maxHeight: 160 }}>
              {historyItems.length === 0 ? (
                <div style={{ padding: '12px', fontSize: 12, color: 'var(--text-muted)' }}>
                  Chưa có phiên nào được lưu cho workspace này.
                </div>
              ) : (
                historyItems.map((h) => {
                  const isChecked = selectedHistoryIds.includes(h.sessionId);
                  return (
                    <div
                      key={h.sessionId}
                      className={`dir-item ${selectedTranscript?.id === h.sessionId ? 'active' : ''}`}
                      style={{ justifyContent: 'space-between', gap: 8 }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleHistorySelection(h.sessionId)}
                        aria-label={`Chọn phiên ${h.cli} ${new Date(h.startedAt).toLocaleString()}`}
                      />
                      <button
                        type="button"
                        style={{ background: 'transparent', border: 'none', color: 'inherit', textAlign: 'left', cursor: 'pointer', flex: 1, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                        onClick={() => handleViewTranscript(h.sessionId)}
                      >
                        [{h.cli}] {new Date(h.startedAt).toLocaleString()} · {(h.bytes / 1024).toFixed(1)} KB
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon-mini"
                        title="Xóa bản ghi"
                        onClick={() => handleDeleteHistory(h.sessionId)}
                      >
                        <TrashIcon size={11} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {selectedTranscript && (
              <textarea
                readOnly
                className="composer-textarea"
                style={{ minHeight: 150, maxHeight: 220, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                value={selectedTranscript.text}
              />
            )}

            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Đóng</button>
            </div>
          </>
        )}

        {tab === 'rules' && sessionId && (
          <>
            {data && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                <span className="statusbar-pill">AGENTS.md (Codex): {STATE_LABELS[data.agentsMd]}</span>
                <span className="statusbar-pill">CLAUDE.md (Claude): {STATE_LABELS[data.claudeMd]}</span>
              </div>
            )}

            {renderContextEditor({
              value: rulesDraft,
              onChange: setRulesDraft,
              placeholder: 'Nhập quy tắc chung cho Codex, Claude và Agy...',
              emptyText: 'Chưa có nội dung Rules (.agents/rules.md).',
            })}

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={forceOverwrite}
                onChange={(e) => setForceOverwrite(e.target.checked)}
              />
              <span>Ghi đè AGENTS.md / CLAUDE.md nếu đang có nội dung riêng</span>
            </label>

            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Đóng</button>
              <button className="btn btn-primary" onClick={handleSaveRules}>
                Lưu & Đồng bộ Rules
              </button>
            </div>
          </>
        )}

        {tab === 'handoff' && sessionId && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {data?.handoffExists
                  ? `Cập nhật lần cuối: ${new Date(data.handoffUpdatedAt!).toLocaleString()}`
                  : 'Chưa có file .agents/context_handoff.md'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="btn btn-icon-mini"
                  onClick={() => {
                    onSendToTerminal(
                      'Hãy tổng hợp ngắn gọn biên bản bàn giao công việc hiện tại (mục tiêu, các file đã sửa, quyết định kỹ thuật, việc còn lại) và ghi vào file .agents/context_handoff.md để CLI khác có thể tiếp tục.'
                    );
                    onClose();
                  }}
                >
                  <SparklesIcon size={12} />
                  <span>Yêu cầu AI xuất Handoff</span>
                </button>
                <button
                  className="btn btn-primary btn-icon-mini"
                  disabled={!data?.handoffExists && !handoffDraft.trim()}
                  onClick={() => {
                    onSendToTerminal(
                      '@.agents/context_handoff.md Hãy đọc biên bản bàn giao ngữ cảnh này (cùng .agents/rules.md) để nắm bối cảnh và tiếp tục công việc.'
                    );
                    onClose();
                  }}
                >
                  <SendIcon size={12} />
                  <span>Nạp Handoff vào CLI này</span>
                </button>
              </div>
            </div>

            {renderContextEditor({
              value: handoffDraft,
              onChange: setHandoffDraft,
              placeholder: 'Nội dung biên bản bàn giao ngữ cảnh giữa Codex / Claude / Agy...',
              emptyText: 'Chưa có nội dung biên bản bàn giao (.agents/context_handoff.md).',
            })}

            {agyConvs.length > 0 && (
              <div>
                <div style={{ fontSize: 11, color: 'var(--text-dim)', marginBottom: 4 }}>
                  Bridge từ Agy Conversations (`agy conversations list`):
                </div>
                <div className="dir-list" style={{ maxHeight: 110 }}>
                  {agyConvs.map((c) => (
                    <div key={c.id} className="dir-item" style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}>
                      <span
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 11,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flex: 1,
                        }}
                        title={`${c.workspace || 'Chưa gắn thư mục'} — ${c.title || c.id.slice(0, 8)}`}
                      >
                        <strong style={{ color: 'var(--text-main)' }}>{c.workspace || 'Chưa gắn thư mục'}</strong>
                        {' · '}
                        <span>{c.title || c.id.slice(0, 8)}</span>
                      </span>
                      <button
                        className="btn btn-icon-mini"
                        disabled={exportingId !== null}
                        onClick={() => handleExportFromAgy(c.id)}
                      >
                        {exportingId === c.id ? 'Đang xuất...' : 'Xuất sang Handoff'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Đóng</button>
              <button className="btn btn-primary" onClick={handleSaveHandoff}>
                Lưu file Handoff
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
