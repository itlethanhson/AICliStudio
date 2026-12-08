import { useEffect, useState } from 'react';
import { api, type WorkspaceSearchEntry, type WorkspaceTreeEntry } from '../api';
import { ChevronDownIcon, ChevronRightIcon, FileTextIcon, FolderIcon, SearchIcon, XIcon } from './Icons';

interface FilePickerPopoverProps {
  sessionId: string;
  workspacePath?: string;
  onInsertPaths: (paths: string[]) => void;
  onClose: () => void;
}

export function FilePickerPopover({
  sessionId,
  workspacePath,
  onInsertPaths,
  onClose,
}: FilePickerPopoverProps) {
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'file' | 'dir'>('all');
  const [searchResults, setSearchResults] = useState<WorkspaceSearchEntry[]>([]);
  const [searching, setSearching] = useState(false);

  const [treeByDir, setTreeByDir] = useState<Record<string, WorkspaceTreeEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDir, setLoadingDir] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);

  useEffect(() => {
    if (!workspacePath) return;
    setLoadingDir('');
    api
      .listIdeTree(workspacePath, '')
      .then((res) => {
        setTreeByDir((prev) => ({ ...prev, '': Array.isArray(res?.entries) ? res.entries : [] }));
      })
      .catch(() => {})
      .finally(() => setLoadingDir(null));
  }, [workspacePath]);

  useEffect(() => {
    const q = query.trim();
    if (!q && kindFilter === 'all' && workspacePath) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      const req = workspacePath
        ? api.searchWorkspaceEntries(workspacePath, q, kindFilter).then((r) => (Array.isArray(r?.entries) ? r.entries : []))
        : api
            .searchSessionFiles(sessionId, q, kindFilter)
            .then((r) =>
              Array.isArray(r?.entries)
                ? r.entries
                : Array.isArray(r?.files)
                  ? r.files.map((p) => ({ path: p, kind: (p.endsWith('/') ? 'dir' : 'file') as 'dir' | 'file' }))
                  : []
            );

      req
        .then((entries) => {
          if (!cancelled) setSearchResults(Array.isArray(entries) ? entries : []);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, kindFilter, workspacePath, sessionId]);

  const toggleExpandDir = async (relDir: string) => {
    const nextExpanded = !expandedDirs[relDir];
    setExpandedDirs((prev) => ({ ...prev, [relDir]: nextExpanded }));
    if (nextExpanded && workspacePath && !treeByDir[relDir]) {
      setLoadingDir(relDir);
      try {
        const res = await api.listIdeTree(workspacePath, relDir);
        setTreeByDir((prev) => ({ ...prev, [relDir]: Array.isArray(res?.entries) ? res.entries : [] }));
      } catch {
        // Ignore directory read error
      } finally {
        setLoadingDir(null);
      }
    }
  };

  const toggleSelect = (mentionPath: string) => {
    setSelectedPaths((prev) =>
      prev.includes(mentionPath) ? prev.filter((p) => p !== mentionPath) : [...prev, mentionPath]
    );
  };

  const renderHighlight = (text: string) => {
    const q = query.trim();
    if (!q) return text;
    const lower = text.toLowerCase();
    const qLower = q.toLowerCase();
    const idx = lower.indexOf(qLower);
    if (idx === -1) return text;
    return (
      <>
        {text.slice(0, idx)}
        <mark className="repo-match-highlight">{text.slice(idx, idx + q.length)}</mark>
        {text.slice(idx + q.length)}
      </>
    );
  };

  const renderTreeNodes = (dirPath: string, depth: number) => {
    const nodes = treeByDir[dirPath] ?? [];
    return nodes.map((node) => {
      const mentionPath = node.kind === 'dir' ? `${node.relativePath}/` : node.relativePath;
      const isExpanded = Boolean(expandedDirs[node.relativePath]);
      const isSelected = selectedPaths.includes(mentionPath);
      return (
        <div key={mentionPath}>
          <div
            className="dir-item"
            style={{
              paddingLeft: 8 + depth * 16,
              paddingRight: 8,
              paddingTop: 4,
              paddingBottom: 4,
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => toggleSelect(mentionPath)}
                aria-label={`Chọn ${mentionPath}`}
              />
              {node.kind === 'dir' ? (
                <button
                  type="button"
                  className="btn-icon"
                  style={{ width: 18, height: 18, flexShrink: 0, color: isExpanded ? '#34d399' : undefined }}
                  onClick={() => void toggleExpandDir(node.relativePath)}
                  aria-label={isExpanded ? `Thu gọn ${node.name}` : `Mở rộng ${node.name}`}
                >
                  {isExpanded ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                </button>
              ) : (
                <span style={{ width: 18, display: 'inline-block', flexShrink: 0 }} />
              )}
              <button
                type="button"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: node.kind === 'dir' ? '#34d399' : 'var(--text-main)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  padding: 0,
                }}
                onClick={() => {
                  onInsertPaths([mentionPath]);
                  onClose();
                }}
                title={`Click để chèn @${mentionPath}`}
              >
                {node.kind === 'dir' ? <FolderIcon size={12} /> : <FileTextIcon size={12} />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{node.name}</span>
              </button>
            </div>
            {node.kind === 'dir' && loadingDir === node.relativePath && (
              <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>...</span>
            )}
          </div>
          {node.kind === 'dir' && isExpanded && renderTreeNodes(node.relativePath, depth + 1)}
        </div>
      );
    });
  };

  const isSearchMode = Boolean(query.trim()) || kindFilter !== 'all' || !workspacePath;

  return (
    <div
      className="composer-snippets-popover"
      style={{ width: 520, maxHeight: 380, display: 'flex', flexDirection: 'column', gap: 8 }}
      role="dialog"
      aria-label="Chọn File & Thư mục (@File)"
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <FolderIcon size={13} />
          <span>Chọn @File &amp; Thư mục trong dự án</span>
        </span>
        <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
          <XIcon size={11} />
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
          <span style={{ position: 'absolute', left: 9, color: 'var(--text-dim)', display: 'inline-flex', pointerEvents: 'none' }}>
            <SearchIcon size={12} />
          </span>
          <input
            type="text"
            className="input"
            autoFocus
            style={{ height: 30, fontSize: 12, paddingLeft: 28, paddingRight: query ? 26 : 8 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm file hoặc thư mục trong dự án..."
          />
          {query && (
            <button
              type="button"
              className="btn-icon"
              style={{ position: 'absolute', right: 4, width: 20, height: 20 }}
              onClick={() => setQuery('')}
              aria-label="Xóa từ khóa"
            >
              <XIcon size={10} />
            </button>
          )}
        </div>
        <div style={{ display: 'flex', gap: 3 }}>
          {(
            [
              { id: 'all', label: 'Tất cả' },
              { id: 'file', label: 'File' },
              { id: 'dir', label: 'Thư mục' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-icon-mini ${kindFilter === f.id ? 'btn-primary' : ''}`}
              onClick={() => setKindFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="dir-list" style={{ maxHeight: 230, overflowY: 'auto' }}>
        {isSearchMode ? (
          searching ? (
            <div style={{ padding: '10px', fontSize: 12, color: 'var(--text-dim)' }}>Đang tìm kiếm...</div>
          ) : searchResults.length === 0 ? (
            <div style={{ padding: '10px', fontSize: 12, color: 'var(--text-dim)' }}>
              Không tìm thấy file hoặc thư mục phù hợp.
            </div>
          ) : (
            searchResults.map((item) => {
              const isSelected = selectedPaths.includes(item.path);
              return (
                <div
                  key={item.path}
                  className="dir-item"
                  style={{ padding: '5px 8px', justifyContent: 'space-between', gap: 6 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(item.path)}
                      aria-label={`Chọn ${item.path}`}
                    />
                    <button
                      type="button"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: item.kind === 'dir' ? '#34d399' : 'var(--text-main)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 12,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        padding: 0,
                      }}
                      onClick={() => {
                        onInsertPaths([item.path]);
                        onClose();
                      }}
                      title={`Click để chèn @${item.path}`}
                    >
                      {item.kind === 'dir' ? <FolderIcon size={12} /> : <FileTextIcon size={12} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        @{renderHighlight(item.path)}
                      </span>
                    </button>
                  </div>
                  <span className={`badge ${item.kind === 'dir' ? 'ok' : 'muted'}`} style={{ fontSize: 10 }}>
                    {item.kind === 'dir' ? 'Thư mục' : 'File'}
                  </span>
                </div>
              );
            })
          )
        ) : (
          renderTreeNodes('', 0)
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
          Click tên để chèn ngay · Hoặc tick nhiều mục
        </span>
        {selectedPaths.length > 0 && (
          <button
            type="button"
            className="btn btn-primary"
            style={{ height: 28, fontSize: 11.5, padding: '0 10px' }}
            onClick={() => {
              onInsertPaths(selectedPaths);
              onClose();
            }}
          >
            Chèn đã chọn ({selectedPaths.length})
          </button>
        )}
      </div>
    </div>
  );
}
