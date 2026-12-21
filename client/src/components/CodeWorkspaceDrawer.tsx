import { Suspense, lazy, useEffect, useRef, useState, type CSSProperties } from 'react';
import { api, type GitChangedFile, type WorkspaceTreeEntry } from '../api';
import { ArrowLeftRightIcon, ChevronRightIcon, EyeIcon, FileTextIcon, FolderIcon, RefreshIcon, XIcon } from './Icons';
import { DesignBrowserPane, type DesignPickedPayload } from './DesignBrowserPane';
import { SplitResizer } from './SplitResizer';

const MonacoCodeEditor = lazy(() => import('./MonacoCodeEditor'));

const SIDEBAR_WIDTH_KEY = 'aiclistudio:ide-sidebar-width';
const DEFAULT_SIDEBAR_WIDTH = 210;

function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= 150 && raw <= 460) return raw;
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

interface CodeWorkspaceDrawerProps {
  workspacePath: string;
  onClose: () => void;
  style?: CSSProperties;
  ideSide?: 'left' | 'right';
  onToggleSide?: () => void;
  treeOnly?: boolean;
  onToggleTreeOnly?: () => void;
  requestedSidebarTab?: 'files' | 'git' | 'browser';
  requestedSidebarTick?: number;
  onSendSelectionToPrompt?: (payload: {
    filePath: string;
    startLine: number;
    endLine: number;
    code: string;
  }) => void;
  onSendDesignToPrompt?: (payload: DesignPickedPayload) => void;
}

export default function CodeWorkspaceDrawer({
  workspacePath,
  onClose,
  style,
  ideSide = 'right',
  onToggleSide,
  treeOnly = false,
  onToggleTreeOnly,
  requestedSidebarTab,
  requestedSidebarTick,
  onSendSelectionToPrompt,
  onSendDesignToPrompt,
}: CodeWorkspaceDrawerProps) {
  const [sidebarTab, setSidebarTab] = useState<'files' | 'git' | 'browser'>(requestedSidebarTab ?? 'files');

  useEffect(() => {
    if (requestedSidebarTab && requestedSidebarTick) {
      setSidebarTab(requestedSidebarTab);
    }
  }, [requestedSidebarTab, requestedSidebarTick]);
  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<WorkspaceTreeEntry[]>([]);
  const [gitChanges, setGitChanges] = useState<GitChangedFile[]>([]);
  const [isGitRepo, setIsGitRepo] = useState(false);

  const [mode, setMode] = useState<'edit' | 'diff'>('edit');
  const [activePath, setActivePath] = useState<string | null>(null);
  const loadedPathRef = useRef<string | null>(null);
  const [language, setLanguage] = useState('plaintext');
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [diffOriginal, setDiffOriginal] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth);
  const [codeSelection, setCodeSelection] = useState<{ startLine: number; endLine: number; text: string } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(sidebarWidth)));
    } catch {
      // Ignore storage errors
    }
  }, [sidebarWidth]);

  const loadTree = async (dir = '') => {
    setErr(null);
    try {
      const res = await api.listIdeTree(workspacePath, dir);
      setCurrentDir(dir);
      setEntries(res.entries);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const loadGit = async () => {
    try {
      const res = await api.getGitChanges(workspacePath);
      setIsGitRepo(res.isGitRepo);
      setGitChanges(res.files);
    } catch {
      setIsGitRepo(false);
      setGitChanges([]);
    }
  };

  useEffect(() => {
    loadTree('');
    loadGit();
  }, [workspacePath]);

  const openFile = async (relPath: string) => {
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.readIdeFile(workspacePath, relPath);
      setMode('edit');
      setActivePath(res.relativePath);
      loadedPathRef.current = res.relativePath;
      setLanguage(res.language);
      setContent(res.content);
      setSavedContent(res.content);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const openDiff = async (relPath: string) => {
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.getGitDiff(workspacePath, relPath);
      setMode('diff');
      setActivePath(res.relativePath);
      loadedPathRef.current = res.relativePath;
      setLanguage(res.language);
      setDiffOriginal(res.original);
      setContent(res.modified);
      setSavedContent(res.modified);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSave = async () => {
    if (!activePath || mode !== 'edit') return;
    setSaving(true);
    setErr(null);
    setStatusMsg(null);
    try {
      await api.writeIdeFile(workspacePath, activePath, content);
      setSavedContent(content);
      setStatusMsg('Đã lưu file.');
      loadGit();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!treeOnly && activePath && loadedPathRef.current !== activePath) {
      if (sidebarTab === 'git') {
        void openDiff(activePath);
      } else {
        void openFile(activePath);
      }
    }
  }, [treeOnly]);

  const handleSelectFileItem = (relPath: string, kind: 'edit' | 'diff') => {
    if (treeOnly) {
      setActivePath(relPath);
      return;
    }
    if (kind === 'diff') {
      void openDiff(relPath);
    } else {
      void openFile(relPath);
    }
  };

  const parentRelDir = currentDir.includes('/') ? currentDir.slice(0, currentDir.lastIndexOf('/')) : '';
  const isDirty = mode === 'edit' && activePath !== null && content !== savedContent;

  return (
    <section className="ide-pane" style={style} aria-label="Code Explorer & Monaco Diff">
      <div className="ide-header" style={{ flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <button
            className={`btn btn-icon-mini ${sidebarTab === 'files' ? 'btn-primary' : ''}`}
            onClick={() => setSidebarTab('files')}
          >
            Files
          </button>
          <button
            className={`btn btn-icon-mini ${sidebarTab === 'git' ? 'btn-primary' : ''}`}
            onClick={() => {
              setSidebarTab('git');
              loadGit();
            }}
          >
            Git ({gitChanges.length})
          </button>
          <button
            className={`btn btn-icon-mini ${sidebarTab === 'browser' ? 'btn-primary' : ''}`}
            onClick={() => setSidebarTab('browser')}
            title="Mở trình duyệt xem trước & bật Design Mode để Inspect phần tử"
          >
            <EyeIcon size={12} />
            <span>Design</span>
          </button>
          {!treeOnly && activePath && (
            <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginLeft: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activePath}{isDirty ? ' •' : ''}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {!treeOnly && statusMsg && <span style={{ fontSize: 11, color: '#34a87c' }}>{statusMsg}</span>}
          {!treeOnly && mode === 'edit' && activePath && codeSelection && onSendSelectionToPrompt && (
            <button
              type="button"
              className="btn btn-primary btn-icon-mini"
              title={`Gửi đoạn L${codeSelection.startLine}-L${codeSelection.endLine} xuống ô Prompt`}
              onClick={() => {
                onSendSelectionToPrompt({
                  filePath: activePath,
                  startLine: codeSelection.startLine,
                  endLine: codeSelection.endLine,
                  code: codeSelection.text,
                });
                setStatusMsg(`Đã gửi L${codeSelection.startLine}-${codeSelection.endLine} xuống Prompt`);
                window.setTimeout(() => setStatusMsg(null), 2000);
              }}
            >
              <span>Hỏi AI đoạn này</span>
            </button>
          )}
          {!treeOnly && activePath && (
            <button
              className="btn btn-icon-mini"
              onClick={() => (mode === 'edit' ? openDiff(activePath) : openFile(activePath))}
            >
              {mode === 'edit' ? 'Xem Diff' : 'Sửa Code'}
            </button>
          )}
          {!treeOnly && isDirty && (
            <button className="btn btn-primary btn-icon-mini" disabled={saving} onClick={handleSave}>
              {saving ? 'Đang lưu...' : 'Lưu (Ctrl+S)'}
            </button>
          )}
          {onToggleTreeOnly && (
            <button
              type="button"
              className={`btn btn-icon-mini ${treeOnly ? 'btn-primary' : ''}`}
              title={treeOnly ? 'Đang chỉ xem cây danh mục (tắt khung code) — Bấm để bật lại xem Code' : 'Chỉ xem cây danh mục dự án (ẩn khung xem code bên phải)'}
              onClick={onToggleTreeOnly}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M9 3v18" />
              </svg>
              <span>{treeOnly ? 'Chỉ Cây' : 'Ẩn Code'}</span>
            </button>
          )}
          {onToggleSide && (
            <button
              className="btn btn-icon-mini"
              title={ideSide === 'right' ? 'Chuyển cây thư mục & Code sang bên trái' : 'Chuyển cây thư mục & Code sang bên phải'}
              onClick={onToggleSide}
              aria-label="Đổi vị trí Terminal và Code"
            >
              <ArrowLeftRightIcon size={12} />
            </button>
          )}
          <button
            className="btn btn-icon-mini"
            title="Làm mới"
            onClick={() => {
              loadTree(currentDir);
              loadGit();
            }}
          >
            <RefreshIcon size={12} />
          </button>
          <button className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng Code Drawer">
            <XIcon size={12} />
          </button>
        </div>
      </div>

      {err && <div style={{ padding: '4px 10px', fontSize: 11, color: '#fca5a5', background: 'var(--danger-soft)' }}>{err}</div>}

      <div className="ide-body">
        {sidebarTab === 'browser' ? (
          <DesignBrowserPane onSendDesignToPrompt={onSendDesignToPrompt} />
        ) : (
        <>
        <aside className="ide-sidebar" style={{ width: treeOnly ? '100%' : sidebarWidth }}>
          {sidebarTab === 'files' ? (
            <>
              {currentDir && (
                <button className="dir-item" onClick={() => loadTree(parentRelDir)}>
                  <ChevronRightIcon size={12} />
                  <span>.. ({currentDir})</span>
                </button>
              )}
              {entries.map((item) => (
                <button
                  key={item.relativePath}
                  className={`dir-item ${activePath === item.relativePath ? 'active' : ''}`}
                  onClick={() => (item.kind === 'dir' ? loadTree(item.relativePath) : handleSelectFileItem(item.relativePath, 'edit'))}
                >
                  {item.kind === 'dir' ? <FolderIcon size={13} /> : <FileTextIcon size={13} />}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</span>
                </button>
              ))}
            </>
          ) : !isGitRepo ? (
            <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>Workspace không phải Git repo.</div>
          ) : gitChanges.length === 0 ? (
            <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>Không có thay đổi chưa commit.</div>
          ) : (
            gitChanges.map((f) => (
              <button
                key={f.relativePath}
                className={`dir-item ${activePath === f.relativePath ? 'active' : ''}`}
                onClick={() => handleSelectFileItem(f.relativePath, 'diff')}
              >
                <span className="statusbar-pill" style={{ fontSize: 10, padding: '0 4px' }}>{f.status}</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.relativePath}</span>
              </button>
            ))
          )}
        </aside>

        {!treeOnly && (
          <>
            <SplitResizer
              className="split-resizer-inner"
              ariaLabel="Kéo để chỉnh độ rộng cây thư mục"
              onDrag={(deltaX) => setSidebarWidth((w) => Math.max(150, Math.min(460, w + deltaX)))}
              onReset={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
            />

            <div
              className="ide-editor"
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  handleSave();
                }
              }}
            >
              {!activePath ? (
                <div className="empty-state" style={{ fontSize: 12 }}>
                  Chọn một file bên trái để xem/sửa code hoặc chọn file ở tab Git Diff để đối chiếu thay đổi.
                </div>
              ) : (
                <Suspense fallback={<div className="empty-state" style={{ fontSize: 12 }}>Đang tải Monaco Editor...</div>}>
                  <MonacoCodeEditor
                    mode={mode}
                    language={language}
                    content={content}
                    diffOriginal={diffOriginal}
                    onChange={(v) => setContent(v)}
                    onSelectionChange={setCodeSelection}
                  />
                </Suspense>
              )}
            </div>
          </>
        )}
        </>
        )}
      </div>
    </section>
  );
}
