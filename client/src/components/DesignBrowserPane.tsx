import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { EyeIcon, RefreshIcon, SendIcon, ZapIcon } from './Icons';

export interface DesignPickedPayload {
  url: string;
  selector: string;
  tagName: string;
  id: string;
  classList: string[];
  textPreview: string;
  outerHTML: string;
  rect: { width: number; height: number; top: number; left: number };
  viewport: { width: number; height: number };
  computedStyles: {
    display: string;
    position: string;
    width: string;
    height: string;
    aspectRatio: string;
    margin: string;
    padding: string;
    fontFamily: string;
    fontSize: string;
    fontWeight: string;
    color: string;
    backgroundColor: string;
    borderRadius: string;
    gap: string;
  };
}

interface DesignBrowserPaneProps {
  onSendDesignToPrompt?: (payload: DesignPickedPayload) => void;
}

type ViewportPreset = 'full' | '1440' | '768' | '390';

const STORAGE_URL_KEY = 'aicli_design_browser_url';

export function DesignBrowserPane({ onSendDesignToPrompt }: DesignBrowserPaneProps) {
  const [urlInput, setUrlInput] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_URL_KEY) || 'http://localhost';
    } catch {
      return 'http://localhost';
    }
  });
  const [currentUrl, setCurrentUrl] = useState('');
  const [previewSrc, setPreviewSrc] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [designMode, setDesignMode] = useState(true);
  const [viewport, setViewport] = useState<ViewportPreset>('full');
  const [picked, setPicked] = useState<DesignPickedPayload | null>(null);
  const [copiedSel, setCopiedSel] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const loadUrl = async (target: string) => {
    const clean = target.trim();
    if (!clean) return;
    setLoading(true);
    setErr(null);
    setPicked(null);
    try {
      localStorage.setItem(STORAGE_URL_KEY, clean);
    } catch {
      // ignore storage errors
    }
    try {
      const res = await api.createPreviewTicket(clean);
      setCurrentUrl(res.url);
      setUrlInput(res.url);
      setPreviewSrc(`/api/preview/page?ticket=${encodeURIComponent(res.ticket)}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setPreviewSrc('');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.postMessage({ type: 'aicli:design-mode', enabled: designMode }, '*');
    }
  }, [designMode, previewSrc]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!ev.data || typeof ev.data !== 'object') return;
      if (ev.data.type === 'aicli:design-picked' && ev.data.payload) {
        setPicked({
          ...ev.data.payload,
          url: currentUrl || urlInput,
        });
      } else if (ev.data.type === 'aicli:preview-navigate' && typeof ev.data.url === 'string') {
        void loadUrl(ev.data.url);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [currentUrl, urlInput]);

  return (
    <div className="design-browser-pane">
      <form
        className="design-browser-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          void loadUrl(urlInput);
        }}
      >
        <input
          type="text"
          className="input design-browser-url"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="Nhập URL (vd: http://localhost/website/...) để Inspect"
        />
        <button type="submit" className="btn btn-icon-mini" disabled={loading} title="Tải trang">
          <RefreshIcon size={12} />
          <span>{loading ? 'Đang tải...' : 'Mở'}</span>
        </button>
        <button
          type="button"
          className={`btn btn-icon-mini ${designMode ? 'btn-primary' : ''}`}
          onClick={() => setDesignMode((v) => !v)}
          title="Bật/Tắt chế độ chọn phần tử (Design Mode)"
        >
          <EyeIcon size={12} />
          <span>{designMode ? 'Design: ON' : 'Design: OFF'}</span>
        </button>
      </form>

      <div className="design-browser-subbar">
        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Viewport:</span>
        {(
          [
            { id: 'full', label: 'Auto' },
            { id: '1440', label: '1440px' },
            { id: '768', label: '768px' },
            { id: '390', label: '390px' },
          ] as Array<{ id: ViewportPreset; label: string }>
        ).map((vp) => (
          <button
            key={vp.id}
            type="button"
            className={`structured-filter-btn ${viewport === vp.id ? 'active' : ''}`}
            style={{ height: 22, padding: '0 8px', fontSize: 11 }}
            onClick={() => setViewport(vp.id)}
          >
            {vp.label}
          </button>
        ))}
        {currentUrl && (
          <span
            style={{
              marginLeft: 'auto',
              fontSize: 11,
              color: 'var(--text-dim)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: 220,
            }}
            title={currentUrl}
          >
            {currentUrl}
          </span>
        )}
      </div>

      {err && (
        <div style={{ padding: '6px 10px', fontSize: 11.5, color: '#fca5a5', background: 'var(--danger-soft)' }}>
          Lỗi tải trang: {err}
        </div>
      )}

      <div className="design-browser-stage">
        {!previewSrc ? (
          <div className="empty-state" style={{ fontSize: 12, padding: 20 }}>
            Nhập URL website (localhost hoặc domain) rồi bấm <strong>Mở</strong>. Bật <strong>Design: ON</strong> và click vào bất kỳ nút/khối nào để lấy Selector, CSS và HTML gửi cho AI sửa.
          </div>
        ) : (
          <iframe
            ref={iframeRef}
            title="Design Mode Browser"
            src={previewSrc}
            sandbox="allow-scripts allow-forms allow-same-origin"
            className="design-browser-iframe"
            style={viewport === 'full' ? { width: '100%' } : { width: `${viewport}px` }}
            onLoad={() => {
              iframeRef.current?.contentWindow?.postMessage(
                { type: 'aicli:design-mode', enabled: designMode },
                '*'
              );
            }}
          />
        )}
      </div>

      {picked && (
        <div className="design-inspector-card">
          <div className="design-inspector-head">
            <span className="badge ok" style={{ fontSize: 10.5 }}>
              <ZapIcon size={11} />
              <span>&lt;{picked.tagName}&gt; {picked.rect.width}×{picked.rect.height}px</span>
            </span>
            <code className="design-inspector-selector" title={picked.selector}>
              {picked.selector}
            </code>
            <button
              type="button"
              className="btn btn-icon-mini"
              style={{ height: 24, padding: '0 7px', fontSize: 11 }}
              onClick={() => {
                navigator.clipboard?.writeText(picked.selector).catch(() => {});
                setCopiedSel(true);
                window.setTimeout(() => setCopiedSel(false), 1400);
              }}
            >
              {copiedSel ? 'Đã copy' : 'Copy Selector'}
            </button>
            {onSendDesignToPrompt && (
              <button
                type="button"
                className="btn btn-primary btn-icon-mini"
                style={{ height: 24, padding: '0 9px', fontSize: 11 }}
                onClick={() => onSendDesignToPrompt(picked)}
              >
                <SendIcon size={11} />
                <span>Gửi vào Prompt</span>
              </button>
            )}
          </div>
          <div className="design-inspector-meta">
            <span>display: <b>{picked.computedStyles.display}</b></span>
            <span>font: <b>{picked.computedStyles.fontSize}</b></span>
            <span>color: <b>{picked.computedStyles.color}</b></span>
            <span>bg: <b>{picked.computedStyles.backgroundColor}</b></span>
            <span>padding: <b>{picked.computedStyles.padding}</b></span>
            {picked.computedStyles.aspectRatio && picked.computedStyles.aspectRatio !== 'auto' && (
              <span>aspect: <b>{picked.computedStyles.aspectRatio}</b></span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
