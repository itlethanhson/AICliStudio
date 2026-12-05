import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { ChevronRightIcon, FolderIcon, FolderUpIcon, HardDriveIcon, SearchIcon } from './Icons';

interface WorkspacePickerModalProps {
  initialPath: string;
  recentWorkspaces: string[];
  onSelect: (path: string) => void;
  onClose: () => void;
}

function buildBreadcrumbs(dirPath: string): { label: string; fullPath: string }[] {
  if (!dirPath) return [];
  const normalized = dirPath.replace(/\//g, '\\');
  const match = normalized.match(/^([a-zA-Z]:\\)(.*)$/);
  if (!match) return [{ label: normalized, fullPath: normalized }];

  const root = match[1];
  const rest = match[2].split('\\').filter(Boolean);
  const crumbs: { label: string; fullPath: string }[] = [{ label: root.slice(0, 2), fullPath: root }];
  let acc = root;
  for (const seg of rest) {
    acc = acc.endsWith('\\') ? `${acc}${seg}` : `${acc}\\${seg}`;
    crumbs.push({ label: seg, fullPath: acc });
  }
  return crumbs;
}

export function WorkspacePickerModal({
  initialPath,
  recentWorkspaces,
  onSelect,
  onClose,
}: WorkspacePickerModalProps) {
  const [inputPath, setInputPath] = useState(initialPath);
  const [currentDir, setCurrentDir] = useState('');
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [drives, setDrives] = useState<string[]>([]);
  const [dirs, setDirs] = useState<{ name: string; fullPath: string }[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [err, setErr] = useState<string | null>(null);

  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const browse = async (target?: string) => {
    setErr(null);
    try {
      const res = await api.listDirs(target);
      setCurrentDir(res.current);
      setParentDir(res.parent);
      setDrives(res.drives ?? []);
      setDirs(res.dirs);
      setInputPath(res.current);
      setSearchQuery('');
      setActiveIndex(-1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    browse(initialPath || undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const filteredDirs = useMemo(
    () =>
      searchQuery.trim()
        ? dirs.filter((d) => d.name.toLowerCase().includes(searchQuery.trim().toLowerCase()))
        : dirs,
    [dirs, searchQuery]
  );

  const navigableItems = useMemo(() => {
    const list: { kind: 'parent' | 'dir'; name: string; fullPath: string }[] = [];
    if (parentDir && !searchQuery.trim()) {
      list.push({ kind: 'parent', name: '.. (Thư mục cha)', fullPath: parentDir });
    }
    for (const d of filteredDirs) {
      list.push({ kind: 'dir', name: d.name, fullPath: d.fullPath });
    }
    return list;
  }, [parentDir, filteredDirs, searchQuery]);

  // Reset active highlight when search query changes
  useEffect(() => {
    if (searchQuery.trim() && navigableItems.length > 0) {
      setActiveIndex(0);
    } else if (!searchQuery.trim()) {
      setActiveIndex(-1);
    } else {
      setActiveIndex(-1);
    }
  }, [searchQuery, navigableItems.length]);

  useEffect(() => {
    if (activeIndex >= 0 && itemRefs.current[activeIndex]) {
      itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (navigableItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev < navigableItems.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : navigableItems.length - 1));
    } else if (e.key === 'Enter' && activeIndex >= 0 && navigableItems[activeIndex]) {
      e.preventDefault();
      browse(navigableItems[activeIndex].fullPath);
    }
  };

  const breadcrumbs = buildBreadcrumbs(currentDir);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Chọn thư mục Workspace">
      <div className="modal-card">
        <h3 className="modal-title">
          <FolderIcon size={16} />
          Chọn thư mục Workspace
        </h3>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            aria-label="Đường dẫn thư mục"
            value={inputPath}
            onChange={(e) => setInputPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                browse(inputPath);
              }
            }}
            placeholder="Ví dụ: D:\Projects\MyApp"
          />
          <button className="btn" onClick={() => browse(inputPath)}>
            Duyệt
          </button>
        </div>

        {drives.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <HardDriveIcon size={12} /> Ổ đĩa:
            </span>
            {drives.map((drv) => (
              <button
                key={drv}
                className={`btn btn-icon-mini ${currentDir.toLowerCase().startsWith(drv.toLowerCase()) ? 'btn-primary' : ''}`}
                onClick={() => browse(drv)}
              >
                {drv}
              </button>
            ))}
          </div>
        )}

        {recentWorkspaces.length > 0 && (
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>Gần đây:</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {recentWorkspaces.slice(0, 5).map((w) => (
                <button key={w} className="btn btn-icon-mini" onClick={() => browse(w)}>
                  {w}
                </button>
              ))}
            </div>
          </div>
        )}

        {breadcrumbs.length > 0 && (
          <div className="breadcrumb-bar" aria-label="Đường dẫn hiện tại">
            {breadcrumbs.map((c, idx) => (
              <span key={c.fullPath} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                {idx > 0 && <ChevronRightIcon size={12} />}
                <button
                  type="button"
                  className={`breadcrumb-seg ${idx === breadcrumbs.length - 1 ? 'current' : ''}`}
                  onClick={() => browse(c.fullPath)}
                >
                  {c.label}
                </button>
              </span>
            ))}
            <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-dim)' }}>
              {filteredDirs.length}/{dirs.length}
            </span>
          </div>
        )}

        <div className="input-with-icon">
          <SearchIcon size={14} />
          <input
            className="input"
            aria-label="Tìm nhanh tên thư mục"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Tìm nhanh tên thư mục (↑↓ chọn, Enter mở)..."
            style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
          />
        </div>

        {err && <div style={{ fontSize: 12, color: '#fca5a5' }}>Lỗi: {err}</div>}

        <div className="dir-list">
          {navigableItems.length === 0 ? (
            <div style={{ padding: '14px 12px', fontSize: 12, color: 'var(--text-muted)' }}>
              {dirs.length === 0 ? 'Không có thư mục con.' : 'Không tìm thấy thư mục phù hợp.'}
            </div>
          ) : (
            navigableItems.map((item, idx) => (
              <button
                key={item.fullPath}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                className={`dir-item ${idx === activeIndex ? 'active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => browse(item.fullPath)}
              >
                {item.kind === 'parent' ? <FolderUpIcon size={15} /> : <FolderIcon size={15} />}
                <span>{item.name}</span>
              </button>
            ))
          )}
        </div>

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Hủy
          </button>
          <button className="btn btn-primary" disabled={!inputPath.trim()} onClick={() => onSelect(inputPath.trim())}>
            Chọn Workspace này
          </button>
        </div>
      </div>
    </div>
  );
}
