import { useEffect, useRef, useState } from 'react';
import type { CliId } from '@aiclistudio/shared';
import { api, type CheckpointStatus, type CustomSlashCommand, type PromptSnippet } from '../api';
import { FileTextIcon, ImageIcon, SendIcon, SparklesIcon, TrashIcon, UndoIcon, XIcon } from './Icons';

interface AttachedImage {
  relativePath: string;
  previewUrl: string;
  filename: string;
}

interface SmartPromptComposerProps {
  sessionId: string;
  cli: CliId;
  disabled?: boolean;
  checkpointRefreshKey?: number;
  onSendToTerminal: (text: string) => void;
  onRequestUndo: (status: CheckpointStatus | null) => void;
  onOpenSharedContext: () => void;
  onError: (msg: string) => void;
}

const CLI_SLASH_COMMANDS: Record<CliId, { cmd: string; desc: string }[]> = {
  codex: [
    { cmd: '/undo', desc: 'Hoàn tác code về checkpoint Shadow Git trước đó' },
    { cmd: '/model', desc: 'Đổi model hoặc reasoning effort' },
    { cmd: '/status', desc: 'Xem trạng thái phiên & token' },
    { cmd: '/compact', desc: 'Nén ngữ cảnh hội thoại' },
    { cmd: '/new', desc: 'Bắt đầu hội thoại mới' },
    { cmd: '/review', desc: 'Review thay đổi hiện tại' },
  ],
  claude: [
    { cmd: '/undo', desc: 'Hoàn tác code về checkpoint Shadow Git trước đó' },
    { cmd: '/model', desc: 'Chuyển model Claude (Sonnet/Opus)' },
    { cmd: '/compact', desc: 'Tóm tắt ngữ cảnh để tiết kiệm token' },
    { cmd: '/clear', desc: 'Xóa lịch sử hội thoại hiện tại' },
    { cmd: '/cost', desc: 'Xem chi phí & token đã dùng' },
    { cmd: '/help', desc: 'Danh sách lệnh Claude Code' },
  ],
  agy: [
    { cmd: '/undo', desc: 'Hoàn tác code về checkpoint Shadow Git trước đó' },
    { cmd: '/help', desc: 'Xem toàn bộ slash commands' },
    { cmd: '/model', desc: 'Đổi model Antigravity' },
    { cmd: '/clear', desc: 'Làm mới hội thoại' },
    { cmd: '/compact', desc: 'Nén ngữ cảnh hiện tại' },
  ],
};

export function SmartPromptComposer({
  sessionId,
  cli,
  disabled,
  checkpointRefreshKey = 0,
  onSendToTerminal,
  onRequestUndo,
  onOpenSharedContext,
  onError,
}: SmartPromptComposerProps) {
  const [text, setText] = useState('');
  const [snippets, setSnippets] = useState<PromptSnippet[]>([]);
  const [customSlashCommands, setCustomSlashCommands] = useState<CustomSlashCommand[]>([]);
  const [slashOrderByCli, setSlashOrderByCli] = useState<Record<string, string[]>>({});
  const [dragSnippetId, setDragSnippetId] = useState<string | null>(null);
  const [dropSnippetId, setDropSnippetId] = useState<string | null>(null);
  const [dragSlashKey, setDragSlashKey] = useState<string | null>(null);
  const [dropSlashKey, setDropSlashKey] = useState<string | null>(null);
  const [showSnippets, setShowSnippets] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [addingSnippet, setAddingSnippet] = useState(false);
  const [addingSlash, setAddingSlash] = useState(false);
  const [newSlashCmd, setNewSlashCmd] = useState('');
  const [newSlashDesc, setNewSlashDesc] = useState('');
  const [newSlashScope, setNewSlashScope] = useState<'current' | 'all'>('current');

  const [fileQuery, setFileQuery] = useState<string | null>(null);
  const [fileResults, setFileResults] = useState<string[]>([]);
  const [fileIndex, setFileIndex] = useState(0);

  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const [images, setImages] = useState<AttachedImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [checkpointStatus, setCheckpointStatus] = useState<CheckpointStatus | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    api.listSnippets().then((res) => setSnippets(res.snippets)).catch(() => {});
    api
      .listSlashCommands()
      .then((res) => {
        setCustomSlashCommands(res.commands);
        if (res.orderByCli) setSlashOrderByCli(res.orderByCli);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    api.getCheckpoints(sessionId).then((st) => setCheckpointStatus(st)).catch(() => {});
  }, [sessionId, checkpointRefreshKey]);

  useEffect(() => {
    if (fileQuery === null) {
      setFileResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .searchSessionFiles(sessionId, fileQuery)
        .then((res) => {
          if (!cancelled) {
            setFileResults(res.files);
            setFileIndex(0);
          }
        })
        .catch(() => {});
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionId, fileQuery]);

  const rawSlashCommands: Array<{ key: string; id?: string; cmd: string; desc: string; custom?: boolean }> = [
    ...CLI_SLASH_COMMANDS[cli].map((item) => ({ ...item, key: item.cmd })),
    ...customSlashCommands
      .filter((c) => c.cli === 'all' || c.cli === cli)
      .map((c) => ({ key: c.id, id: c.id, cmd: c.cmd, desc: c.desc, custom: true })),
  ];

  const savedSlashOrder = slashOrderByCli[cli];
  const mergedSlashCommands =
    savedSlashOrder && savedSlashOrder.length > 0
      ? [...rawSlashCommands].sort((a, b) => {
          const ia = savedSlashOrder.indexOf(a.key);
          const ib = savedSlashOrder.indexOf(b.key);
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return 0;
        })
      : rawSlashCommands;

  const slashResults =
    slashQuery !== null
      ? mergedSlashCommands.filter((item) =>
          item.cmd.toLowerCase().includes(`/${slashQuery.toLowerCase()}`) ||
          item.desc.toLowerCase().includes(slashQuery.toLowerCase())
        )
      : [];

  const detectMentions = (val: string, cursorPos: number) => {
    const before = val.slice(0, cursorPos);
    const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (atMatch) {
      setFileQuery(atMatch[1]);
      setSlashQuery(null);
      return;
    }
    setFileQuery(null);

    const slashMatch = before.match(/^\/([^\s/]*)$/);
    if (slashMatch) {
      setSlashQuery(slashMatch[1]);
      setSlashIndex(0);
    } else {
      setSlashQuery(null);
    }
  };

  const insertSlashCommand = (cmd: string) => {
    const next = `${cmd} `;
    setText(next);
    setSlashQuery(null);
    window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.length, next.length);
    }, 0);
  };

  const insertFileMention = (relPath: string) => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const replacedBefore = before.replace(/@([^\s@]*)$/, `@${relPath} `);
    const next = replacedBefore + after;
    setText(next);
    setFileQuery(null);
    window.setTimeout(() => {
      el?.focus();
      const nextPos = replacedBefore.length;
      el?.setSelectionRange(nextPos, nextPos);
    }, 0);
  };

  const handleImageFile = async (file: File) => {
    if (!file.type.startsWith('image/')) return;
    setUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Không đọc được file ảnh'));
        reader.readAsDataURL(file);
      });
      const saved = await api.uploadAttachment(sessionId, file.type, dataUrl);
      setImages((prev) => [
        ...prev,
        { relativePath: saved.relativePath, previewUrl: dataUrl, filename: saved.filename },
      ]);
    } catch (err) {
      onError(`Upload ảnh thất bại: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const handleSend = async () => {
    if (disabled) return;
    const trimmed = text.trim();

    if (trimmed === '/undo' && images.length === 0) {
      setText('');
      setSlashQuery(null);
      const latest = await api.getCheckpoints(sessionId).catch(() => checkpointStatus);
      setCheckpointStatus(latest);
      onRequestUndo(latest);
      return;
    }

    const parts: string[] = [];
    for (const img of images) {
      parts.push(`@${img.relativePath}`);
    }
    if (trimmed) {
      parts.push(trimmed);
    }
    if (parts.length === 0) return;

    // Pre-turn Shadow Git checkpoint before AI edits code
    if (!trimmed.startsWith('/')) {
      try {
        const res = await api.createCheckpoint(sessionId, trimmed.slice(0, 60));
        setCheckpointStatus(res.status);
      } catch {
        // Non-fatal: still allow sending prompt
      }
    }

    onSendToTerminal(parts.join(' '));
    setText('');
    setImages([]);
    setFileQuery(null);
    setSlashQuery(null);
  };

  const handleSaveCustomSnippet = async () => {
    const contentToSave = newContent.trim() || text.trim();
    if (!newTitle.trim() || !contentToSave) return;
    try {
      const res = await api.addSnippet(newTitle.trim(), contentToSave);
      setSnippets((prev) => [res.snippet, ...prev]);
      setNewTitle('');
      setNewContent('');
      setAddingSnippet(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveCustomSlash = async () => {
    if (!newSlashCmd.trim()) return;
    try {
      const targetCli = newSlashScope === 'all' ? 'all' : cli;
      const res = await api.addSlashCommand(targetCli, newSlashCmd.trim(), newSlashDesc.trim());
      setCustomSlashCommands((prev) => [res.command, ...prev]);
      setNewSlashCmd('');
      setNewSlashDesc('');
      setAddingSlash(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSlash = async (id: string) => {
    try {
      await api.deleteSlashCommand(id);
      setCustomSlashCommands((prev) => prev.filter((c) => c.id !== id));
    } catch {
      // Ignore
    }
  };

  const handleDropSlash = (targetKey: string) => {
    if (!dragSlashKey || dragSlashKey === targetKey) return;
    const keys = mergedSlashCommands.map((item) => item.key);
    const fromIdx = keys.indexOf(dragSlashKey);
    const toIdx = keys.indexOf(targetKey);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...keys];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setSlashOrderByCli((prev) => ({ ...prev, [cli]: next }));
    api.reorderSlashCommands(cli, next).catch(() => {});
  };

  const handleDropSnippet = (targetId: string) => {
    if (!dragSnippetId || dragSnippetId === targetId) return;
    const fromIdx = snippets.findIndex((s) => s.id === dragSnippetId);
    const toIdx = snippets.findIndex((s) => s.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...snippets];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setSnippets(next);
    api.reorderSnippets(next.map((s) => s.id)).catch(() => {});
  };

  const handleDeleteSnippet = async (id: string) => {
    try {
      await api.deleteSnippet(id);
      setSnippets((prev) => prev.filter((s) => s.id !== id));
    } catch {
      // Ignore
    }
  };

  return (
    <div
      className="composer-dock"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) handleImageFile(file);
      }}
    >
      {slashResults.length > 0 && (
        <div className="composer-autocomplete" role="listbox" aria-label="Gợi ý Slash Command">
          {slashResults.map((item, idx) => (
            <button
              key={item.cmd}
              type="button"
              className={`composer-ac-item ${idx === slashIndex ? 'active' : ''}`}
              onMouseEnter={() => setSlashIndex(idx)}
              onClick={() => insertSlashCommand(item.cmd)}
            >
              <SparklesIcon size={12} />
              <span style={{ fontWeight: 600 }}>{item.cmd}</span>
              <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-sans)', fontSize: 11 }}>
                — {item.desc}
              </span>
            </button>
          ))}
        </div>
      )}

      {fileResults.length > 0 && (
        <div className="composer-autocomplete" role="listbox" aria-label="Gợi ý file trong workspace">
          {fileResults.map((f, idx) => (
            <button
              key={f}
              type="button"
              className={`composer-ac-item ${idx === fileIndex ? 'active' : ''}`}
              onMouseEnter={() => setFileIndex(idx)}
              onClick={() => insertFileMention(f)}
            >
              <FileTextIcon size={12} />
              <span>@{f}</span>
            </button>
          ))}
        </div>
      )}

      {showSnippets && (
        <div className="composer-snippets-popover" role="dialog" aria-label="Bộ mẫu lệnh & Slash Commands">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>Mẫu lệnh & Slash ({cli})</span>
            <button type="button" className="btn btn-icon-mini" onClick={() => setShowSnippets(false)}>
              <XIcon size={12} />
            </button>
          </div>

          <div className="snippet-section-title">Slash commands (kéo thả để sắp xếp)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            {mergedSlashCommands.map((item) => (
              <div
                key={item.key}
                draggable
                onDragStart={(e) => {
                  setDragSlashKey(item.key);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragSlashKey && dragSlashKey !== item.key) setDropSlashKey(item.key);
                }}
                onDragLeave={() => {
                  if (dropSlashKey === item.key) setDropSlashKey(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropSlash(item.key);
                  setDragSlashKey(null);
                  setDropSlashKey(null);
                }}
                onDragEnd={() => {
                  setDragSlashKey(null);
                  setDropSlashKey(null);
                }}
                className={`slash-drag-item ${dragSlashKey === item.key ? 'is-dragging' : ''} ${
                  dropSlashKey === item.key ? 'is-drag-over' : ''
                }`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
              >
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  title={`${item.desc} · Kéo để sắp xếp`}
                  onClick={() => {
                    setText(item.cmd);
                    setShowSnippets(false);
                    textareaRef.current?.focus();
                  }}
                >
                  {item.cmd}
                </button>
                {item.custom && item.id && (
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    style={{ padding: '0 4px', minWidth: 20 }}
                    title="Xóa slash command"
                    onClick={() => handleDeleteSlash(item.id!)}
                    aria-label={`Xóa ${item.cmd}`}
                  >
                    <XIcon size={10} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div style={{ marginBottom: 10 }}>
            {!addingSlash ? (
              <button type="button" className="btn btn-icon-mini" onClick={() => setAddingSlash(true)}>
                + Thêm slash command
              </button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 8px', border: '1px solid var(--border-subtle)', borderRadius: 6, background: 'var(--bg-canvas)' }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    style={{ height: 28, fontSize: 12, fontFamily: 'var(--font-mono)', width: 120 }}
                    value={newSlashCmd}
                    onChange={(e) => setNewSlashCmd(e.target.value)}
                    placeholder="/ten-lenh"
                  />
                  <select
                    className="input"
                    style={{ height: 28, fontSize: 11, fontFamily: 'inherit', flex: 1 }}
                    value={newSlashScope}
                    onChange={(e) => setNewSlashScope(e.target.value as 'current' | 'all')}
                  >
                    <option value="current">Chỉ {cli}</option>
                    <option value="all">Tất cả CLI</option>
                  </select>
                </div>
                <input
                  className="input"
                  style={{ height: 28, fontSize: 12, fontFamily: 'inherit' }}
                  value={newSlashDesc}
                  onChange={(e) => setNewSlashDesc(e.target.value)}
                  placeholder="Mô tả ngắn (tùy chọn)..."
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => {
                      setAddingSlash(false);
                      setNewSlashCmd('');
                      setNewSlashDesc('');
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-icon-mini"
                    disabled={!newSlashCmd.trim()}
                    onClick={handleSaveCustomSlash}
                  >
                    Lưu lệnh
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="snippet-section-title">Mẫu prompt (kéo thả để sắp xếp)</div>
          <div className="snippet-list">
            {snippets.map((s) => (
              <div
                key={s.id}
                draggable
                onDragStart={(e) => {
                  setDragSnippetId(s.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragSnippetId && dragSnippetId !== s.id) setDropSnippetId(s.id);
                }}
                onDragLeave={() => {
                  if (dropSnippetId === s.id) setDropSnippetId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropSnippet(s.id);
                  setDragSnippetId(null);
                  setDropSnippetId(null);
                }}
                onDragEnd={() => {
                  setDragSnippetId(null);
                  setDropSnippetId(null);
                }}
                className={`snippet-row ${dragSnippetId === s.id ? 'is-dragging' : ''} ${
                  dropSnippetId === s.id ? 'is-drag-over' : ''
                }`}
              >
                <span className="drag-grip" title="Kéo để sắp xếp">⋮⋮</span>
                <button
                  type="button"
                  className="snippet-pick"
                  onClick={() => {
                    setText((prev) => (prev ? `${prev}\n${s.content}` : s.content));
                    setShowSnippets(false);
                    textareaRef.current?.focus();
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{s.title}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{s.content.slice(0, 70)}</span>
                </button>
                {!s.builtin && (
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    title="Xóa mẫu"
                    onClick={() => handleDeleteSnippet(s.id)}
                  >
                    <TrashIcon size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
            {!addingSnippet ? (
              <button
                type="button"
                className="btn btn-icon-mini"
                onClick={() => {
                  if (!newContent && text.trim()) {
                    setNewContent(text.trim());
                  }
                  setAddingSnippet(true);
                }}
              >
                + Thêm mẫu prompt
              </button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input
                  className="input"
                  style={{ height: 28, fontSize: 12, fontFamily: 'inherit' }}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Tên mẫu prompt..."
                />
                <textarea
                  className="input"
                  rows={3}
                  style={{ fontSize: 12, fontFamily: 'inherit', padding: '6px 8px', minHeight: 64, resize: 'vertical' }}
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="Nội dung mẫu prompt..."
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => {
                      setAddingSnippet(false);
                      setNewTitle('');
                      setNewContent('');
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-icon-mini"
                    disabled={!newTitle.trim() || !newContent.trim()}
                    onClick={handleSaveCustomSnippet}
                  >
                    Lưu mẫu
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {images.length > 0 && (
        <div className="composer-attachments">
          {images.map((img) => (
            <div key={img.relativePath} className="attachment-chip">
              <img src={img.previewUrl} alt={img.filename} />
              <span>{img.filename}</span>
              <button
                type="button"
                aria-label="Xóa ảnh"
                onClick={() => setImages((prev) => prev.filter((x) => x.relativePath !== img.relativePath))}
              >
                <XIcon size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="composer-row">
        <div className="composer-actions-left">
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Chọn mẫu lệnh hoặc Slash command"
            onClick={() => setShowSnippets((v) => !v)}
          >
            <SparklesIcon size={12} />
            <span>Mẫu</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Chèn @file từ workspace"
            onClick={() => {
              const next = text + (text && !text.endsWith(' ') ? ' @' : '@');
              setText(next);
              setFileQuery('');
              textareaRef.current?.focus();
            }}
          >
            <FileTextIcon size={12} />
            <span>@File</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Đính kèm ảnh (hoặc Ctrl+V / kéo thả ảnh)"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImageIcon size={12} />
            <span>{uploading ? '...' : 'Ảnh'}</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Hoàn tác mã nguồn về Shadow Git checkpoint trước đó (/undo)"
            disabled={disabled}
            onClick={async () => {
              const latest = await api.getCheckpoints(sessionId).catch(() => checkpointStatus);
              setCheckpointStatus(latest);
              onRequestUndo(latest);
            }}
          >
            <UndoIcon size={12} />
            <span>Hoàn tác{checkpointStatus && checkpointStatus.count > 0 ? ` (${checkpointStatus.count})` : ''}</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-mini"
            title="Đồng bộ Rules (.agents/rules.md) & Bàn giao ngữ cảnh (Handoff)"
            disabled={disabled}
            onClick={onOpenSharedContext}
          >
            <span>Handoff</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImageFile(file);
              e.target.value = '';
            }}
          />
        </div>

        <textarea
          ref={textareaRef}
          className="composer-textarea"
          rows={2}
          disabled={disabled}
          value={text}
          placeholder="Soạn prompt nhiều dòng (Enter xuống dòng, Ctrl+Enter gửi · / lệnh · @ file · Ctrl+V ảnh)..."
          onChange={(e) => {
            setText(e.target.value);
            detectMentions(e.target.value, e.target.selectionStart);
          }}
          onPaste={(e) => {
            const items = e.clipboardData?.items;
            if (!items) return;
            for (const item of items) {
              if (item.type.startsWith('image/')) {
                e.preventDefault();
                const file = item.getAsFile();
                if (file) handleImageFile(file);
                return;
              }
            }
          }}
          onKeyDown={(e) => {
            if (slashResults.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSlashIndex((prev) => (prev < slashResults.length - 1 ? prev + 1 : 0));
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSlashIndex((prev) => (prev > 0 ? prev - 1 : slashResults.length - 1));
                return;
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey)) {
                e.preventDefault();
                insertSlashCommand(slashResults[slashIndex].cmd);
                return;
              }
              if (e.key === 'Escape') {
                setSlashQuery(null);
                return;
              }
            }
            if (fileResults.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setFileIndex((prev) => (prev < fileResults.length - 1 ? prev + 1 : 0));
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setFileIndex((prev) => (prev > 0 ? prev - 1 : fileResults.length - 1));
                return;
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey)) {
                e.preventDefault();
                insertFileMention(fileResults[fileIndex]);
                return;
              }
              if (e.key === 'Escape') {
                setFileQuery(null);
                return;
              }
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              handleSend();
            }
          }}
        />

        <button
          type="button"
          className="btn btn-primary"
          style={{ height: 34, padding: '0 14px', flexShrink: 0 }}
          disabled={disabled || (!text.trim() && images.length === 0)}
          onClick={handleSend}
          title="Gửi vào terminal (Ctrl+Enter)"
        >
          <SendIcon size={13} />
          <span>Gửi</span>
        </button>
      </div>
    </div>
  );
}
