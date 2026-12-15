import { useEffect, useState } from 'react';
import { api, type TunnelKind, type TunnelProfileView, type TunnelTestResult } from '../api';
import { RefreshIcon, TrashIcon, XIcon } from './Icons';

interface TunnelModalProps {
  onChanged?: () => void;
  onClose: () => void;
}

const DEFAULT_RENEW_URL = 'https://www.vpnjantit.com/free-ssh';

function formatRemaining(t: TunnelProfileView): string {
  if (t.renewDays <= 0 || t.remainingHours === null) return 'Không giới hạn';
  if (t.remainingHours <= 0) return 'Đã hết hạn';
  if (t.remainingHours < 24) return `Còn ${Math.max(1, Math.round(t.remainingHours))} giờ`;
  const days = Math.floor(t.remainingHours / 24);
  const hrs = Math.round(t.remainingHours % 24);
  return hrs > 0 ? `Còn ${days} ngày ${hrs}g` : `Còn ${days} ngày`;
}

function parseSmartTunnelPaste(raw: string): {
  kind?: TunnelKind;
  host?: string;
  port?: string;
  username?: string;
  password?: string;
  proxyUrl?: string;
} {
  const clean = raw.trim();
  if (!clean) return {};

  const proxyMatch = clean.match(/\b(?:https?|socks5h?):\/\/[^\s]+/i);
  if (proxyMatch) {
    return { kind: 'proxy', proxyUrl: proxyMatch[0] };
  }

  const hostMatch = clean.match(/(?:host|server|ip|address)\s*[:=]\s*([^\s,;]+)/i);
  const portMatch = clean.match(/(?:port)\s*[:=]\s*(\d{1,5})/i);
  const userMatch = clean.match(/(?:user(?:name)?|login|account)\s*[:=]\s*([^\s,;]+)/i);
  const passMatch = clean.match(/(?:pass(?:word)?|pwd)\s*[:=]\s*([^\s,;]+)/i);

  return {
    kind: 'ssh',
    host: hostMatch?.[1],
    port: portMatch?.[1],
    username: userMatch?.[1],
    password: passMatch?.[1],
  };
}

export function buildTunnelRenewPrompt(t: TunnelProfileView): string {
  const targetUrl = t.renewUrl || DEFAULT_RENEW_URL;
  return `Đường hầm "${t.name}" (${t.kind.toUpperCase()} ${t.host || t.proxyUrl}) sắp hết hạn hoặc đã hết hạn (${formatRemaining(t)}). Hãy mở giúp tôi trang ${targetUrl} để tôi xác nhận CAPTCHA tạo lại tài khoản free mới (chọn server China cn1/cn2), sau đó hướng dẫn tôi dán vào mục Đường hầm và Test IP xác nhận countryCode = CN.`;
}

export function TunnelModal({ onChanged, onClose }: TunnelModalProps) {
  const [tunnels, setTunnels] = useState<TunnelProfileView[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TunnelKind>('ssh');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [proxyUrl, setProxyUrl] = useState('http://127.0.0.1:10809');
  const [enableJavaProxy, setEnableJavaProxy] = useState(true);
  const [countryHint, setCountryHint] = useState('CN');
  const [renewDays, setRenewDays] = useState<number>(7);
  const [renewUrl, setRenewUrl] = useState(DEFAULT_RENEW_URL);
  const [showSmartPaste, setShowSmartPaste] = useState(false);
  const [smartPasteText, setSmartPasteText] = useState('');

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TunnelTestResult>>({});

  const loadTunnels = async () => {
    setLoading(true);
    try {
      const res = await api.listTunnels();
      setTunnels(Array.isArray(res?.tunnels) ? res.tunnels : []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTunnels();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const resetForm = () => {
    setEditingId(undefined);
    setName('');
    setKind('ssh');
    setHost('');
    setPort('22');
    setUsername('');
    setPassword('');
    setProxyUrl('http://127.0.0.1:10809');
    setEnableJavaProxy(true);
    setCountryHint('CN');
    setRenewDays(7);
    setRenewUrl(DEFAULT_RENEW_URL);
  };

  const applySmartPaste = (rawText: string) => {
    const parsed = parseSmartTunnelPaste(rawText);
    if (parsed.kind) setKind(parsed.kind);
    if (parsed.proxyUrl) setProxyUrl(parsed.proxyUrl);
    if (parsed.host) setHost(parsed.host);
    if (parsed.port) setPort(parsed.port);
    if (parsed.username) setUsername(parsed.username);
    if (parsed.password) setPassword(parsed.password);
    if (!name.trim() && parsed.host) {
      setName(`DevEco ${parsed.host.split('.')[0].toUpperCase()}`);
    }
    setShowSmartPaste(false);
    setSmartPasteText('');
    setMsg('Đã tự động tách thông số từ đoạn text. Kiểm tra lại và bấm Lưu!');
  };

  const handleSave = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api.saveTunnel({
        id: editingId,
        name,
        kind,
        host: kind === 'ssh' ? host : undefined,
        port: kind === 'ssh' ? Number.parseInt(port, 10) || 22 : undefined,
        username: kind === 'ssh' ? username : undefined,
        password: kind === 'ssh' && password ? password : undefined,
        proxyUrl: kind === 'proxy' ? proxyUrl : undefined,
        enableJavaProxy,
        countryHint,
        renewDays,
        renewUrl: renewUrl.trim() || undefined,
        resetExpiry: Boolean(editingId && (password || renewDays > 0)),
      });
      setMsg(editingId ? 'Đã cập nhật đường hầm & reset hạn nhắc.' : 'Đã thêm đường hầm mới.');
      resetForm();
      await loadTunnels();
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setErr(null);
    try {
      const res = await api.testTunnel(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, latencyMs: 0, error: e instanceof Error ? e.message : String(e) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Đường hầm mạng theo Tab (Tunnel)">
      <div className="modal-card" style={{ maxWidth: 680, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 className="modal-title">Đường hầm mạng riêng cho từng Tab (DevEco CN / SSH / Proxy)</h3>
          <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '6px 0 10px' }}>
          Chỉ Tab nào được gắn đường hầm mới đi qua Proxy/SSH này; Windows và các Tab AI khác vẫn giữ nguyên IP hiện tại.
        </p>

        {err && <div style={{ fontSize: 12, color: '#fca5a5', marginBottom: 8 }}>Lỗi: {err}</div>}
        {msg && <div style={{ fontSize: 12, color: '#34d399', marginBottom: 8 }}>{msg}</div>}

        <div className="git-mgr-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>
              {editingId ? 'Chỉnh sửa / Gia hạn đường hầm' : 'Thêm đường hầm mới'}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-icon-mini"
                onClick={async () => {
                  try {
                    const clip = await navigator.clipboard?.readText();
                    if (clip && /(host|server|ip|user|pass|http:|socks5:)/i.test(clip)) {
                      applySmartPaste(clip);
                      return;
                    }
                  } catch {
                    // Fallback to manual paste box
                  }
                  setShowSmartPaste((v) => !v);
                }}
                title="Tự động tách Host, Port, Username, Password từ nội dung copy trên web"
              >
                Dán nhanh từ web
              </button>
              <button
                type="button"
                className="btn btn-icon-mini"
                onClick={() => window.open(renewUrl || DEFAULT_RENEW_URL, '_blank', 'noopener,noreferrer')}
                title="Mở trang tạo tài khoản free SSH/V2Ray"
              >
                Mở web tạo acc
              </button>
              {editingId && (
                <button type="button" className="btn btn-icon-mini" onClick={resetForm}>
                  Hủy sửa
                </button>
              )}
            </div>
          </div>

          {showSmartPaste && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                className="input"
                rows={3}
                value={smartPasteText}
                onChange={(e) => setSmartPasteText(e.target.value)}
                placeholder={'Dán nguyên đoạn copy từ vpnjantit.com vào đây...\nVí dụ:\nHost: cn1.vpnjantit.com\nPort: 22\nUsername: ...\nPassword: ...'}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button type="button" className="btn btn-icon-mini" onClick={() => setShowSmartPaste(false)}>
                  Đóng
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-icon-mini"
                  onClick={() => applySmartPaste(smartPasteText)}
                >
                  Tách thông số
                </button>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ flex: 2, minWidth: 180 }}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Tên (vd: DevEco CN1 Bắc Kinh)"
            />
            <select
              className="input"
              style={{ flex: 1, minWidth: 160 }}
              value={kind}
              onChange={(e) => {
                const nextKind = e.target.value as TunnelKind;
                setKind(nextKind);
                if (!editingId) setRenewDays(nextKind === 'ssh' ? 7 : 0);
              }}
            >
              <option value="ssh">SSH Tunnel (tự mở ssh -D)</option>
              <option value="proxy">HTTP / SOCKS5 Proxy (v2rayN / Clash)</option>
            </select>
            <input
              className="input"
              style={{ width: 64, textAlign: 'center' }}
              value={countryHint}
              onChange={(e) => setCountryHint(e.target.value)}
              placeholder="CN"
              title="Mã quốc gia hiển thị (vd: CN)"
            />
          </div>

          {kind === 'ssh' ? (
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 90px 1.2fr 1.2fr', gap: 8 }}>
              <input
                className="input"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="Host (vd: cn1.vpnjantit.com)"
              />
              <input
                className="input"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="22"
              />
              <input
                className="input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
              />
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={editingId ? 'Để trống nếu giữ pass cũ' : 'Password'}
              />
            </div>
          ) : (
            <input
              className="input"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="http://127.0.0.1:10809 hoặc socks5://127.0.0.1:10808"
            />
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <select
              className="input"
              style={{ width: 210 }}
              value={renewDays}
              onChange={(e) => setRenewDays(Number(e.target.value))}
              title="Chu kỳ nhắc gia hạn tài khoản"
            >
              <option value={7}>Nhắc gia hạn sau 7 ngày (Free)</option>
              <option value={3}>Nhắc gia hạn sau 3 ngày</option>
              <option value={30}>Nhắc gia hạn sau 30 ngày</option>
              <option value={0}>Không nhắc (VPS / Proxy cố định)</option>
            </select>
            <input
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              value={renewUrl}
              onChange={(e) => setRenewUrl(e.target.value)}
              placeholder="Link trang tạo lại acc (https://www.vpnjantit.com/free-ssh)"
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={enableJavaProxy}
                onChange={(e) => setEnableJavaProxy(e.target.checked)}
              />
              <span>Bật JAVA_TOOL_OPTIONS (khuyên dùng cho DevEco / Gradle / ohpm)</span>
            </label>
            <button
              type="button"
              className="btn btn-primary btn-icon-mini"
              disabled={busy || !name.trim()}
              onClick={() => void handleSave()}
            >
              {busy ? 'Đang lưu...' : editingId ? 'Cập nhật' : 'Lưu đường hầm'}
            </button>
          </div>
        </div>

        <div className="git-mgr-box" style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>Danh sách đường hầm ({tunnels.length})</span>
            <button type="button" className="btn btn-icon-mini" disabled={loading} onClick={() => void loadTunnels()}>
              <RefreshIcon size={11} />
              <span>Làm mới</span>
            </button>
          </div>

          {tunnels.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
              Chưa có đường hầm nào. Hãy nhập thông tin SSH hoặc Proxy ở trên.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {tunnels.map((t) => {
                const tr = testResults[t.id];
                const expColor =
                  t.expiringStatus === 'expired'
                    ? '#fca5a5'
                    : t.expiringStatus === 'soon'
                      ? '#fcd34d'
                      : 'var(--text-dim)';
                return (
                  <div key={t.id} className="git-branch-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className="statusbar-pill">{t.countryHint || 'CN'}</span>
                          <span>{t.name}</span>
                          <span style={{ fontSize: 10.5, color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}>
                            [{t.kind.toUpperCase()}]
                          </span>
                          {t.renewDays > 0 && (
                            <span style={{ fontSize: 10.5, color: expColor }}>
                              · {formatRemaining(t)}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                          {t.kind === 'ssh' ? `${t.username}@${t.host}:${t.port}` : t.proxyUrl}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={testingId === t.id}
                          onClick={() => void handleTest(t.id)}
                        >
                          {testingId === t.id ? 'Đang test...' : 'Test IP'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          onClick={() => {
                            void navigator.clipboard?.writeText(buildTunnelRenewPrompt(t)).catch(() => {});
                            setMsg(`Đã copy prompt gia hạn cho "${t.name}".`);
                          }}
                          title="Copy prompt nhờ AI mở trang gia hạn & test lại tunnel"
                        >
                          Copy Prompt
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          onClick={() => {
                            setEditingId(t.id);
                            setName(t.name);
                            setKind(t.kind);
                            setHost(t.host);
                            setPort(String(t.port || 22));
                            setUsername(t.username);
                            setPassword('');
                            setProxyUrl(t.proxyUrl || 'http://127.0.0.1:10809');
                            setEnableJavaProxy(t.enableJavaProxy);
                            setCountryHint(t.countryHint || 'CN');
                            setRenewDays(t.renewDays ?? 7);
                            setRenewUrl(t.renewUrl || DEFAULT_RENEW_URL);
                          }}
                        >
                          Sửa
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          onClick={async () => {
                            await api.deleteTunnel(t.id);
                            await loadTunnels();
                            onChanged?.();
                          }}
                          title="Xóa đường hầm"
                        >
                          <TrashIcon size={11} />
                        </button>
                      </div>
                    </div>
                    {tr && (
                      <div style={{ fontSize: 11, color: tr.ok ? '#34d399' : '#fca5a5', fontFamily: 'var(--font-mono)' }}>
                        {tr.ok
                          ? `OK · IP: ${tr.ip || '?'} (${tr.countryCode || '?'} · ${tr.city || ''}) · ${tr.latencyMs}ms`
                          : `Lỗi (${tr.latencyMs}ms): ${tr.error}`}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
