import { useEffect, useRef, useState, type CSSProperties } from 'react';
import * as monaco from 'monaco-editor';
import Editor, { DiffEditor, loader } from '@monaco-editor/react';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import cssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';
import { api, type GitChangedFile, type WorkspaceTreeEntry } from '../api';
import { ArrowLeftRightIcon, ChevronRightIcon, FileTextIcon, FolderIcon, RefreshIcon, XIcon } from './Icons';
import { SplitResizer } from './SplitResizer';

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

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

interface CodeWorkspaceDrawerProps {
  workspacePath: string;
  onClose: () => void;
  style?: CSSProperties;
  ideSide?: 'left' | 'right';
  onToggleSide?: () => void;
  treeOnly?: boolean;
  onToggleTreeOnly?: () => void;
  requestedSidebarTab?: 'files' | 'git';
  requestedSidebarTick?: number;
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
}: CodeWorkspaceDrawerProps) {
  const [sidebarTab, setSidebarTab] = useState<'files' | 'git'>(requestedSidebarTab ?? 'files');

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
          {!treeOnly && activePath && (
            <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginLeft: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activePath}{isDirty ? ' •' : ''}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {!treeOnly && statusMsg && <span style={{ fontSize: 11, color: '#34a87c' }}>{statusMsg}</span>}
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
              ) : mode === 'edit' ? (
                <Editor
                  height="100%"
                  theme="vs-dark"
                  language={language}
                  value={content}
                  onChange={(v) => setContent(v ?? '')}
                  options={{
                    minimap: { enabled: false },
                    fontSize: 13,
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                  }}
                />
              ) : (
                <DiffEditor
                  height="100%"
                  theme="vs-dark"
                  language={language}
                  original={diffOriginal}
                  modified={content}
                  options={{
                    readOnly: true,
                    renderSideBySide: true,
                    minimap: { enabled: false },
                    fontSize: 13,
                    automaticLayout: true,
                  }}
                />
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
