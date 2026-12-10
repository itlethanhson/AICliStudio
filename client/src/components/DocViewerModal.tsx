import { useEffect, useState } from 'react';
import { api } from '../api';
import { FileTextIcon, XIcon } from './Icons';
import { MarkdownPreview } from './MarkdownPreview';

interface DocViewerModalProps {
  docName: string;
  title: string;
  onClose: () => void;
}

export function DocViewerModal({ docName, title, onClose }: DocViewerModalProps) {
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    api
      .getDoc(docName)
      .then((res) => {
        if (!cancelled) setContent(res.content || '');
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [docName, onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{ zIndex: 70 }}
      onClick={onClose}
    >
      <div
        className="modal-card"
        style={{ maxWidth: 820, maxHeight: '88vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 className="modal-title">
            <FileTextIcon size={15} />
            <span>{title}</span>
            <span className="statusbar-pill" style={{ fontSize: 11 }}>{docName}</span>
          </h3>
          <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        {loading ? (
          <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
            Đang tải tài liệu {docName}...
          </div>
        ) : err ? (
          <div className="banner banner-err" style={{ margin: 0 }}>{err}</div>
        ) : (
          <div style={{ fontFamily: 'var(--font-sans)', fontSize: 13.5, lineHeight: 1.65 }}>
            <MarkdownPreview content={content} />
          </div>
        )}
      </div>
    </div>
  );
}
