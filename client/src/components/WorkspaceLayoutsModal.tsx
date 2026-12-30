import { useEffect, useState } from 'react';
import { type WorkspaceLayout, loadWorkspaceLayouts, storeWorkspaceLayouts } from '../types/workspaceTabs';

interface Props {
  onSave: (name: string) => WorkspaceLayout;
  onOpen: (layout: WorkspaceLayout) => void;
  onClose: () => void;
}

export function WorkspaceLayoutsModal({ onSave, onOpen, onClose }: Props) {
  const [layouts, setLayouts] = useState(loadWorkspaceLayouts);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const existing = layouts.find(layout => layout.name.toLowerCase() === name.trim().toLowerCase());

  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  function persist(next: WorkspaceLayout[]) {
    try {
      storeWorkspaceLayouts(next);
      setLayouts(next);
      setError('');
      return true;
    } catch {
      setError('Không thể lưu bố cục trong trình duyệt này.');
      return false;
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Bố cục làm việc">
      <div className="modal-card">
        <h3 className="modal-title">Bố cục làm việc</h3>
        <form className="layout-save" onSubmit={event => {
          event.preventDefault();
          if (!name.trim() || existing) return;
          if (persist([...layouts, onSave(name.trim())])) setName('');
        }}>
          <input autoFocus className="input" placeholder="Ví dụ: Sửa web" aria-label="Tên bố cục"
            value={name} maxLength={80} onChange={event => setName(event.target.value)} />
          <button className="btn btn-primary" disabled={!name.trim() || Boolean(existing)}>Lưu bố cục</button>
        </form>
        {existing && <div role="status">Tên này đã được dùng. Chọn tên khác để lưu.</div>}
        {error && <div className="banner error" role="alert">{error}</div>}
        <div className="layout-list">
          {layouts.length === 0 && <p>Chưa có bố cục đã lưu.</p>}
          {layouts.map(layout => (
            <div className="layout-row" key={layout.id}>
              <div className="layout-name">
                <strong>{layout.name}</strong>
                <small>{layout.tabs.length} tab{layout.splitTabId ? ' · Split View' : ''}</small>
              </div>
              {deleteId === layout.id ? <>
                <button className="btn" onClick={() => setDeleteId(null)}>Hủy</button>
                <button className="btn btn-danger" onClick={() => {
                  if (persist(layouts.filter(item => item.id !== layout.id))) setDeleteId(null);
                }}>Xác nhận xóa</button>
              </> : <>
                <button className="btn" onClick={() => onOpen(layout)} aria-label={`Mở bố cục ${layout.name}`}>Mở</button>
                <button className="btn" onClick={() => setDeleteId(layout.id)} aria-label={`Xóa bố cục ${layout.name}`}>Xóa</button>
              </>}
            </div>
          ))}
        </div>
        <div className="modal-actions"><button className="btn" onClick={onClose}>Đóng</button></div>
      </div>
    </div>
  );
}
