import { useEffect, useRef, useState } from 'react';
import type { CliId } from '@aiclistudio/shared';
import {
  api,
  type AgyAccountStatus,
  type AgyConversationItem,
  type AgyModelItem,
  type ClaudeSettingsView,
  type CliTestResult,
  type CodexSettingsView,
} from '../api';
import { PlayIcon, RefreshIcon, SettingsIcon, XIcon, ZapIcon } from './Icons';

interface CliSettingsModalProps {
  initialTab?: 'claude' | 'codex' | 'agy';
  agyModel: string;
  onAgyModelChange: (modelId: string) => void;
  canLaunchAgy: boolean;
  onLaunchAgyLogin: () => void;
  onConversationsChanged?: () => void;
  onClose: () => void;
}

export function formatResetTime(iso: string | null): string {
  if (!iso) return 'Không rõ';
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return iso;
  const diffMs = target - Date.now();
  const localStr = new Date(target).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  if (diffMs <= 0) return `${localStr} (sắp reset)`;
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  const countdown = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${mins}p` : `${mins}p`;
  return `${localStr} (còn ${countdown})`;
}

export function CliSettingsModal({
  initialTab = 'claude',
  agyModel,
  onAgyModelChange,
  canLaunchAgy,
  onLaunchAgyLogin,
  onConversationsChanged,
  onClose,
}: CliSettingsModalProps) {
  const [tab, setTab] = useState<'claude' | 'codex' | 'agy'>(initialTab);
  const [claude, setClaude] = useState<ClaudeSettingsView | null>(null);
  const [codex, setCodex] = useState<CodexSettingsView | null>(null);
  const [agyAccount, setAgyAccount] = useState<AgyAccountStatus | null>(null);
  const [agyModels, setAgyModels] = useState<AgyModelItem[]>([]);
  const [agyConvs, setAgyConvs] = useState<AgyConversationItem[]>([]);
  const [exportConvId, setExportConvId] = useState('');
  const [portBusy, setPortBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [cBaseUrl, setCBaseUrl] = useState('');
  const [cAuthToken, setCAuthToken] = useState('');
  const [cApiKey, setCApiKey] = useState('');
  const [cModel, setCModel] = useState('');

  const [xModel, setXModel] = useState('');
  const [xProvider, setXProvider] = useState('');
  const [xBaseUrl, setXBaseUrl] = useState('');
  const [xEnvPass, setXEnvPass] = useState('');

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<CliTestResult | null>(null);

  const handleTest = async (cli: CliId, model?: string) => {
    setTesting(true);
    setTestResult(null);
    setErr(null);
    try {
      const res = await api.testCliConnection(cli, model);
      setTestResult(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  };

  const loadAll = async () => {
    setErr(null);
    try {
      const [settingsRes, agyRes, modelsRes, convsRes] = await Promise.all([
        api.getCliSettings(),
        api.getAgyAccount(),
        api.listAgyModels().catch(() => ({ models: [] })),
        api.listAgyConversations().catch(() => ({ conversations: [] })),
      ]);
      setClaude(settingsRes.claude);
      setCBaseUrl(settingsRes.claude.baseUrl);
      setCModel(settingsRes.claude.model);

      setCodex(settingsRes.codex);
      setXModel(settingsRes.codex.model);
      setXProvider(settingsRes.codex.modelProvider);
      setXBaseUrl(settingsRes.codex.providerBaseUrl);
      setXEnvPass(settingsRes.codex.envPassthrough.join(', '));

      setAgyAccount(agyRes);
      setAgyModels(modelsRes.models);
      setAgyConvs(convsRes.conversations);
      if (!exportConvId && convsRes.conversations[0]) {
        setExportConvId(convsRes.conversations[0].id);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    loadAll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSaveClaude = async () => {
    setErr(null);
    setMsg(null);
    try {
      const res = await api.saveClaudeSettings({
        baseUrl: cBaseUrl,
        authToken: cAuthToken || undefined,
        apiKey: cApiKey || undefined,
        model: cModel,
      });
      setClaude(res.claude);
      setCAuthToken('');
      setCApiKey('');
      setMsg('Đã lưu cấu hình Claude CLI (~/.claude/settings.json).');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveCodex = async () => {
    setErr(null);
    setMsg(null);
    try {
      const res = await api.saveCodexSettings({
        model: xModel,
        modelProvider: xProvider,
        providerBaseUrl: xBaseUrl,
        envPassthrough: xEnvPass
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setCodex(res.codex);
      setMsg('Đã lưu cấu hình Codex CLI (~/.codex/config.toml & envPassthrough).');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Cấu hình API & Tài khoản CLI">
      <div className="modal-card" style={{ maxWidth: 640 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 className="modal-title">
            <SettingsIcon size={16} />
            Setting API & Tài khoản CLI
          </h3>
          <button className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button className={`btn btn-icon-mini ${tab === 'claude' ? 'btn-primary' : ''}`} onClick={() => { setTab('claude'); setTestResult(null); }}>
            Claude CLI
          </button>
          <button className={`btn btn-icon-mini ${tab === 'codex' ? 'btn-primary' : ''}`} onClick={() => { setTab('codex'); setTestResult(null); }}>
            Codex CLI
          </button>
          <button className={`btn btn-icon-mini ${tab === 'agy' ? 'btn-primary' : ''}`} onClick={() => { setTab('agy'); setTestResult(null); }}>
            Agy (Google Account)
          </button>
        </div>

        {err && <div style={{ fontSize: 12, color: '#fca5a5' }}>Lỗi: {err}</div>}
        {msg && <div style={{ fontSize: 12, color: '#34a87c' }}>{msg}</div>}
        {testResult && (
          <div
            className="summary-cell"
            style={{
              borderColor: testResult.ok ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)',
              background: testResult.ok ? 'rgba(6, 78, 59, 0.25)' : 'var(--danger-soft)',
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 600, color: testResult.ok ? '#34a87c' : '#fca5a5' }}>
              {testResult.ok
                ? `Kết nối thành công (${testResult.latencyMs} ms)`
                : `Kết nối thất bại (${testResult.latencyMs} ms)`}
            </span>
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {testResult.ok ? testResult.output : testResult.error}
            </span>
          </div>
        )}

        {tab === 'claude' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>File: {claude?.path || '~/.claude/settings.json'}</div>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>ANTHROPIC_BASE_URL</span>
              <input className="input" value={cBaseUrl} onChange={(e) => setCBaseUrl(e.target.value)} placeholder="https://api.anthropic.com" />
            </label>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>
                ANTHROPIC_AUTH_TOKEN {claude?.authTokenMasked ? `(đang lưu: ${claude.authTokenMasked})` : ''}
              </span>
              <input
                className="input"
                type="password"
                value={cAuthToken}
                onChange={(e) => setCAuthToken(e.target.value)}
                placeholder={claude?.authTokenMasked ? 'Để trống nếu giữ nguyên token hiện tại' : 'Nhập token mới...'}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>
                ANTHROPIC_API_KEY {claude?.apiKeyMasked ? `(đang lưu: ${claude.apiKeyMasked})` : ''}
              </span>
              <input
                className="input"
                type="password"
                value={cApiKey}
                onChange={(e) => setCApiKey(e.target.value)}
                placeholder={claude?.apiKeyMasked ? 'Để trống nếu giữ nguyên key hiện tại' : 'Nhập API key (tùy chọn)...'}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>Model mặc định (opus / sonnet / haiku)</span>
              <input className="input" value={cModel} onChange={(e) => setCModel(e.target.value)} placeholder="sonnet" />
            </label>
            <div className="modal-actions">
              <button className="btn" disabled={testing} onClick={() => handleTest('claude', cModel)}>
                <ZapIcon size={12} />
                <span>{testing ? 'Đang test...' : 'Test kết nối'}</span>
              </button>
              <button className="btn" onClick={onClose}>Đóng</button>
              <button className="btn btn-primary" onClick={handleSaveClaude}>Lưu Claude Setting</button>
            </div>
          </div>
        )}

        {tab === 'codex' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>File: {codex?.path || '~/.codex/config.toml'}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)' }}>Model</span>
                <input className="input" value={xModel} onChange={(e) => setXModel(e.target.value)} placeholder="gpt-5-codex" />
              </label>
              <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)' }}>Model Provider</span>
                <input className="input" value={xProvider} onChange={(e) => setXProvider(e.target.value)} placeholder="openai" />
              </label>
            </div>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>
                Provider base_url {codex?.providerEnvKey ? `(env_key: ${codex.providerEnvKey})` : ''}
              </span>
              <input className="input" value={xBaseUrl} onChange={(e) => setXBaseUrl(e.target.value)} placeholder="https://..." />
            </label>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>Env Passthrough vào PTY (cách nhau dấu phẩy)</span>
              <input className="input" value={xEnvPass} onChange={(e) => setXEnvPass(e.target.value)} placeholder="OPENAI_API_KEY, CODEX_HOME" />
            </label>
            <div className="modal-actions">
              <button className="btn" disabled={testing} onClick={() => handleTest('codex', xModel)}>
                <ZapIcon size={12} />
                <span>{testing ? 'Đang test...' : 'Test kết nối'}</span>
              </button>
              <button className="btn" onClick={onClose}>Đóng</button>
              <button className="btn btn-primary" onClick={handleSaveCodex}>Lưu Codex Setting</button>
            </div>
          </div>
        )}

        {tab === 'agy' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className={`badge ${agyAccount?.loggedIn ? 'ok' : 'warn'}`}>
                <span className="status-dot" />
                {agyAccount?.loggedIn ? 'Google Account: Đã đăng nhập' : 'Chưa đăng nhập hoặc hết phiên'}
              </span>
              <button
                className="btn btn-icon-mini"
                onClick={async () => {
                  const [acc, mods] = await Promise.all([api.getAgyAccount(), api.listAgyModels()]);
                  setAgyAccount(acc);
                  setAgyModels(mods.models);
                }}
              >
                <RefreshIcon size={12} />
                <span>Làm mới (`agy usage`)</span>
              </button>
            </div>

            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>Model Agy mặc định (`agy models`)</span>
              <select
                className="input"
                style={{ width: '100%', height: 34, fontFamily: 'var(--font-sans)', cursor: 'pointer' }}
                value={agyModel}
                onChange={(e) => {
                  onAgyModelChange(e.target.value);
                  setMsg('Đã lưu model Agy mặc định.');
                }}
              >
                <option value="">Mặc định theo Agy CLI</option>
                {agyModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.id})
                  </option>
                ))}
              </select>
            </label>

            {agyAccount?.quotas && agyAccount.quotas.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {agyAccount.quotas.map((q, idx) => {
                  const barColor = q.remainingPct > 40 ? '#1f8a65' : q.remainingPct > 15 ? '#b4690e' : '#c53030';
                  return (
                    <div key={idx} className="quota-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                        <span style={{ fontWeight: 600 }}>{q.label}</span>
                        <span style={{ fontFamily: 'var(--font-mono)', color: barColor }}>{q.remainingPct}% còn lại</span>
                      </div>
                      <div className="quota-track">
                        <div className="quota-fill" style={{ width: `${q.remainingPct}%`, background: barColor }} />
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Reset: {formatResetTime(q.resetAt)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Export / Import Conversation (Chuyển sang máy khác)
              </span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  className="input"
                  style={{ flex: 1, minWidth: 0 }}
                  value={exportConvId}
                  onChange={(e) => setExportConvId(e.target.value)}
                >
                  {agyConvs.length === 0 ? (
                    <option value="">Chưa có conversation</option>
                  ) : (
                    agyConvs.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.pinned ? '★ ' : ''}
                        {c.title || c.id.slice(0, 8)}
                        {c.workspace ? ` (${c.workspace})` : ''}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={portBusy || !exportConvId}
                  onClick={async () => {
                    if (!exportConvId) return;
                    setPortBusy(true);
                    setErr(null);
                    setMsg(null);
                    try {
                      const res = await api.exportAgyConversation(exportConvId);
                      const binStr = window.atob(res.dataBase64);
                      const bytes = new Uint8Array(binStr.length);
                      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
                      const blob = new Blob([bytes], { type: 'application/gzip' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                      setMsg(`Đã export "${res.title}" (${Math.max(1, Math.round(res.sizeBytes / 1024))} KB).`);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setPortBusy(false);
                    }
                  }}
                >
                  Export
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={portBusy || !agyConvs.some((c) => c.pinned)}
                  title="Xuất toàn bộ các conversation đã Pinned thành 1 file"
                  onClick={async () => {
                    setPortBusy(true);
                    setErr(null);
                    setMsg(null);
                    try {
                      const res = await api.exportPinnedConversations();
                      const binStr = window.atob(res.dataBase64);
                      const bytes = new Uint8Array(binStr.length);
                      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
                      const blob = new Blob([bytes], { type: 'application/gzip' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                      setMsg(`Đã export ${res.count} Pinned conversations (${Math.max(1, Math.round(res.sizeBytes / 1024))} KB).`);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setPortBusy(false);
                    }
                  }}
                >
                  Export Pinned
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={portBusy}
                  onClick={() => importInputRef.current?.click()}
                >
                  Import
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".gz,.aicli-conv.gz,.json"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setPortBusy(true);
                    setErr(null);
                    setMsg(null);
                    try {
                      const buf = await file.arrayBuffer();
                      const bytes = new Uint8Array(buf);
                      let binary = '';
                      const chunkSize = 0x8000;
                      for (let i = 0; i < bytes.length; i += chunkSize) {
                        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
                      }
                      const res = await api.importAgyConversation(window.btoa(binary));
                      setMsg(`Đã import "${res.title}" (${res.restoredFiles} file).`);
                      const updated = await api.listAgyConversations().catch(() => ({ conversations: [] }));
                      setAgyConvs(updated.conversations);
                      setExportConvId(res.id);
                      onConversationsChanged?.();
                    } catch (err2) {
                      setErr(err2 instanceof Error ? err2.message : String(err2));
                    } finally {
                      setPortBusy(false);
                    }
                  }}
                />
              </div>
            </div>

            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Antigravity (`agy`) dùng chung 1 slot đăng nhập Google trên máy (Windows Credential Manager). Để đổi tài khoản: gõ{' '}
              <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-main)' }}>/logout</code> trong TUI Agy, rồi bấm{' '}
              <strong>Kill</strong> và <strong>Start Agy</strong> lại để đăng nhập OAuth mới.
            </p>

            <div className="modal-actions">
              <button className="btn" disabled={testing} onClick={() => handleTest('agy', agyModel)}>
                <ZapIcon size={12} />
                <span>{testing ? 'Đang test...' : 'Test kết nối'}</span>
              </button>
              <button className="btn" onClick={onClose}>Đóng</button>
              <button
                className="btn btn-primary"
                disabled={!canLaunchAgy}
                title={canLaunchAgy ? 'Mở phiên Agy để đăng nhập Google OAuth' : 'Hãy chọn Workspace và Kill phiên đang chạy trước'}
                onClick={() => {
                  onClose();
                  onLaunchAgyLogin();
                }}
              >
                <PlayIcon size={12} />
                <span>Mở Agy để Login Google</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
