import { useEffect, useRef, useState } from 'react';
import type { CliId } from '@aiclistudio/shared';
import {
  api,
  type AgyAccountStatus,
  type AgyAccountsCacheStore,
  type AgyConversationItem,
  type AgyModelItem,
  type AgyResetState,
  type AgyUsageHistoryEntry,
  type ClaudeSettingsView,
  type CliTestResult,
  type CodexSettingsView,
  type CustomCliDefinition,
  type McpScope,
  type McpServerView,
  type McpTransport,
  type ModelProfileView,
  type SkillInventoryItem,
  type SkillScope,
  type SyncStatusView,
} from '../api';
import { FileTextIcon, PlayIcon, RefreshIcon, SettingsIcon, TrashIcon, XIcon, ZapIcon } from './Icons';
import { CliUsagePanel } from './CliUsagePanel';
import { MarkdownPreview } from './MarkdownPreview';

const PROVIDER_PRESETS: Array<{ id: string; label: string; baseUrl: string; authHeader: 'bearer' | 'x-api-key' | 'none' }> = [
  { id: 'openai', label: 'OpenAI Official', baseUrl: 'https://api.openai.com/v1', authHeader: 'bearer' },
  { id: 'anthropic', label: 'Anthropic Official', baseUrl: 'https://api.anthropic.com', authHeader: 'x-api-key' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', authHeader: 'bearer' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', authHeader: 'bearer' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', authHeader: 'bearer' },
  { id: 'ollama', label: 'Ollama Local', baseUrl: 'http://127.0.0.1:11434/v1', authHeader: 'none' },
  { id: 'lmstudio', label: 'LM Studio Local', baseUrl: 'http://127.0.0.1:1234/v1', authHeader: 'none' },
  { id: 'custom', label: 'Custom Endpoint', baseUrl: '', authHeader: 'bearer' },
];

export type CliSettingsTab = 'claude' | 'codex' | 'agy' | 'custom' | 'skills' | 'mcp' | 'sync' | `custom:${string}`;

interface CliSettingsModalProps {
  initialTab?: CliSettingsTab;
  agyModel: string;
  onAgyModelChange: (modelId: string) => void;
  canLaunchAgy: boolean;
  onLaunchAgyLogin: () => void;
  onAgyAccountUpdated?: (acc: AgyAccountStatus) => void;
  onConversationsChanged?: () => void;
  onCliRegistryChanged?: () => void;
  onClose: () => void;
}

export function formatResetTime(
  iso: string | null,
  resetState?: AgyResetState,
  nowMs: number = Date.now()
): string {
  if (resetState === 'full') return 'Đầy 100% · Chưa bắt đầu chu kỳ';
  if (resetState === 'ready') return 'Đã tới giờ hồi · Bấm Làm mới';
  if (resetState === 'unknown' || !iso) return 'Không rõ';
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return 'Không rõ';
  const diffMs = target - nowMs;
  const localStr = new Date(target).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  if (diffMs <= 0) return 'Đã tới giờ hồi · Bấm Làm mới';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  const countdown = days > 0 ? `${days}n ${hours}g` : hours > 0 ? `${hours}g ${mins}p` : `${mins}p`;
  return `Hồi sau: ${countdown} (${localStr})`;
}

export function CliSettingsModal({
  initialTab = 'claude',
  agyModel,
  onAgyModelChange,
  canLaunchAgy,
  onLaunchAgyLogin,
  onAgyAccountUpdated,
  onConversationsChanged,
  onCliRegistryChanged,
  onClose,
}: CliSettingsModalProps) {
  const [tab, setTab] = useState<CliSettingsTab>(initialTab);
  const [skills, setSkills] = useState<SkillInventoryItem[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [skillSearch, setSkillSearch] = useState('');
  const [skillFilter, setSkillFilter] = useState<'all' | SkillScope>('all');
  const [skillBusyKey, setSkillBusyKey] = useState<string | null>(null);
  const [skillPreview, setSkillPreview] = useState<{ id: string; content: string; sourcePath: string } | null>(null);

  // MCP Management state
  const [mcpServers, setMcpServers] = useState<McpServerView[]>([]);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpLoaded, setMcpLoaded] = useState(false);
  const [mcpSearch, setMcpSearch] = useState('');
  const [mcpFilter, setMcpFilter] = useState<'all' | McpScope>('all');
  const [mcpBusyKey, setMcpBusyKey] = useState<string | null>(null);
  const [mcpShowForm, setMcpShowForm] = useState(false);
  const [mcpFormMode, setMcpFormMode] = useState<'form' | 'json'>('form');
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgsText, setMcpArgsText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpJsonText, setMcpJsonText] = useState('');
  const [mcpScopes, setMcpScopes] = useState<McpScope[]>(['agy', 'claude', 'codex']);
  const [mcpSaving, setMcpSaving] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatusView | null>(null);
  const [syncLoaded, setSyncLoaded] = useState(false);
  const [syncRepoUrl, setSyncRepoUrl] = useState('');
  const [syncBranch, setSyncBranch] = useState('main');
  const [syncSecretMode, setSyncSecretMode] = useState<'mask' | 'include'>('mask');
  const [syncIncludeSkills, setSyncIncludeSkills] = useState(true);
  const [syncIncludeMcp, setSyncIncludeMcp] = useState(true);
  const [syncBusy, setSyncBusy] = useState(false);
  const [claude, setClaude] = useState<ClaudeSettingsView | null>(null);
  const [codex, setCodex] = useState<CodexSettingsView | null>(null);
  const [agyAccount, setAgyAccount] = useState<AgyAccountStatus | null>(null);
  const [agyAccountsCache, setAgyAccountsCache] = useState<AgyAccountsCacheStore | null>(null);
  const [expandedClaudeAccounts, setExpandedClaudeAccounts] = useState<Record<string, boolean>>({});
  const [accountLabelInput, setAccountLabelInput] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [agyModels, setAgyModels] = useState<AgyModelItem[]>([]);
  const [agyConvs, setAgyConvs] = useState<AgyConversationItem[]>([]);
  const [agyHistory, setAgyHistory] = useState<AgyUsageHistoryEntry[]>([]);
  const [showAgyHistory, setShowAgyHistory] = useState(false);
  const [agyRefreshing, setAgyRefreshing] = useState(false);
  const [agyLoggingOut, setAgyLoggingOut] = useState(false);
  const [agyLoggingIn, setAgyLoggingIn] = useState(false);
  const [creditsSaving, setCreditsSaving] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const agyLoadedRef = useRef(false);
  const mountedRef = useRef(true);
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

  // Custom CLI state
  const [customClis, setCustomClis] = useState<CustomCliDefinition[]>([]);
  const [customClisLoaded, setCustomClisLoaded] = useState(false);
  const [newCliId, setNewCliId] = useState('');
  const [newCliName, setNewCliName] = useState('');
  const [newCliCmd, setNewCliCmd] = useState('');
  const [newCliArgs, setNewCliArgs] = useState('');
  const [newCliModelFlag, setNewCliModelFlag] = useState('--model');
  const [newCliDefaultModel, setNewCliDefaultModel] = useState('');
  const [newCliEnvText, setNewCliEnvText] = useState('');
  const [editCliName, setEditCliName] = useState('');
  const [editCliCmd, setEditCliCmd] = useState('');
  const [editCliArgs, setEditCliArgs] = useState('');
  const [editCliModelFlag, setEditCliModelFlag] = useState('--model');
  const [editCliDefaultModel, setEditCliDefaultModel] = useState('');
  const [editCliModelsText, setEditCliModelsText] = useState('');
  const [editCliBaseUrl, setEditCliBaseUrl] = useState('');
  const [editCliTestArgs, setEditCliTestArgs] = useState('--version');
  const [editCliEnvText, setEditCliEnvText] = useState('');
  const [savingCustomCli, setSavingCustomCli] = useState(false);

  const loadCustomCliIntoEditor = (c: CustomCliDefinition) => {
    setEditCliName(c.name);
    setEditCliCmd(c.command);
    setEditCliArgs(c.args.join(', '));
    setEditCliModelFlag(c.modelFlag || '--model');
    setEditCliDefaultModel(c.defaultModel || '');
    setEditCliModelsText((c.models || []).join(', '));
    setEditCliBaseUrl(c.baseUrl || '');
    setEditCliTestArgs((c.testArgs && c.testArgs.length > 0 ? c.testArgs : ['--version']).join(', '));
    setEditCliEnvText(
      Object.entries(c.envVars || {})
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')
    );
  };

  // Model & Provider Profiles state
  const [profiles, setProfiles] = useState<ModelProfileView[]>([]);
  const [profName, setProfName] = useState('');
  const [profTargetCli, setProfTargetCli] = useState('codex');
  const [profProvider, setProfProvider] = useState('openrouter');
  const [profBaseUrl, setProfBaseUrl] = useState('https://openrouter.ai/api/v1');
  const [profApiKey, setProfApiKey] = useState('');
  const [profAuthHeader, setProfAuthHeader] = useState<'bearer' | 'x-api-key' | 'none'>('bearer');
  const [profModel, setProfModel] = useState('');
  const [probedModels, setProbedModels] = useState<string[]>([]);
  const [probing, setProbing] = useState(false);

  const handleTest = async (cli: CliId, model?: string, mode: 'fast' | 'deep' = 'deep') => {
    setTesting(true);
    setTestResult(null);
    setErr(null);
    try {
      const res = await api.testCliConnection(cli, model, {
        mode,
        baseUrl: cli === 'claude' ? cBaseUrl : cli === 'codex' ? xBaseUrl : undefined,
        apiKey: cli === 'claude' ? (cAuthToken || cApiKey || undefined) : undefined,
      });
      setTestResult(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  };

  const loadAll = () => {
    setErr(null);
    // Fast local configs load immediately (< 5ms) without blocking UI
    api
      .getCliSettings()
      .then((settingsRes) => {
        if (!mountedRef.current) return;
        setClaude(settingsRes.claude);
        setCBaseUrl(settingsRes.claude.baseUrl);
        setCModel(settingsRes.claude.model);
        setCodex(settingsRes.codex);
        setXModel(settingsRes.codex.model);
        setXProvider(settingsRes.codex.modelProvider);
        setXBaseUrl(settingsRes.codex.providerBaseUrl);
        setXEnvPass(settingsRes.codex.envPassthrough.join(', '));
      })
      .catch((e) => {
        if (mountedRef.current) setErr(e instanceof Error ? e.message : String(e));
      });

    api.listCustomClis().then((r) => {
      if (!mountedRef.current) return;
      const list = Array.isArray(r?.clis) ? r.clis : [];
      setCustomClis(list);
      setCustomClisLoaded(true);
      if (tab.startsWith('custom:')) {
        const targetId = tab.slice('custom:'.length);
        const found = list.find((item) => item.id === targetId);
        if (found) loadCustomCliIntoEditor(found);
      }
    }).catch(() => { if (mountedRef.current) setCustomClisLoaded(true); });
    api.listModelProfiles().then((r) => { if (mountedRef.current) setProfiles(Array.isArray(r?.profiles) ? r.profiles : []); }).catch(() => {});
  };

  useEffect(() => {
    if (tab !== 'agy' || agyLoadedRef.current) return;
    agyLoadedRef.current = true;
    api.getAgyAccount().then((acc) => {
      if (!mountedRef.current) return;
      if (acc && typeof acc.loggedIn === 'boolean') {
        setAgyAccount(acc);
        onAgyAccountUpdated?.(acc);
      }
      api.getAgyAccountsCache().then((store) => { if (mountedRef.current && store && Array.isArray(store.accounts)) setAgyAccountsCache(store); }).catch(() => {});
    }).catch(() => {});
    api.getAgyUsageHistory().then((r) => { if (mountedRef.current) setAgyHistory(Array.isArray(r?.entries) ? r.entries : []); }).catch(() => {});
    api.listAgyModels().then((r) => { if (mountedRef.current) setAgyModels(Array.isArray(r?.models) ? r.models : []); }).catch(() => {});
    api
      .listAgyConversations()
      .then((r) => {
        if (!mountedRef.current) return;
        const list = Array.isArray(r?.conversations) ? r.conversations : [];
        setAgyConvs(list);
        if (!exportConvId && list[0]) {
          setExportConvId(list[0].id);
        }
      })
      .catch(() => {});
  }, [tab]);

  useEffect(() => {
    if (tab !== 'skills' || skillsLoaded) return;
    setSkillsLoaded(true);
    setSkillsLoading(true);
    api
      .listSkills()
      .then((res) => setSkills(Array.isArray(res?.skills) ? res.skills : []))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setSkillsLoading(false));
  }, [tab, skillsLoaded]);

  const reloadMcpServers = () => {
    setMcpLoading(true);
    setErr(null);
    api
      .listMcpServers()
      .then((res) => setMcpServers(Array.isArray(res?.servers) ? res.servers : []))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setMcpLoading(false));
  };

  useEffect(() => {
    if (tab !== 'mcp' || mcpLoaded) return;
    setMcpLoaded(true);
    reloadMcpServers();
  }, [tab, mcpLoaded]);

  const reloadSyncStatus = async () => {
    try {
      const st = await api.getSyncStatus();
      if (!mountedRef.current) return;
      setSyncStatus(st);
      setSyncRepoUrl(st.config.repoUrl);
      setSyncBranch(st.config.branch || 'main');
      setSyncSecretMode(st.config.secretMode);
      setSyncIncludeSkills(st.config.includeSkills);
      setSyncIncludeMcp(st.config.includeMcp);
    } catch (e) {
      if (mountedRef.current) setErr(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (tab !== 'sync' || syncLoaded) return;
    setSyncLoaded(true);
    reloadSyncStatus();
  }, [tab, syncLoaded]);

  useEffect(() => {
    mountedRef.current = true;
    loadAll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (tab !== 'agy') return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [tab]);

  useEffect(() => {
    const cd = agyAccount?.cooldownRemainingSec ?? 0;
    if (cd <= 0) return;
    const id = window.setInterval(() => {
      setAgyAccount((prev) =>
        prev && prev.cooldownRemainingSec > 0
          ? { ...prev, cooldownRemainingSec: Math.max(0, prev.cooldownRemainingSec - 1) }
          : prev
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [agyAccount?.cooldownRemainingSec]);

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
      <div className="modal-card" style={{ maxWidth: 680, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 className="modal-title">
            <SettingsIcon size={16} />
            Setting API &amp; Tài khoản CLI
          </h3>
          <button className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
            <XIcon size={13} />
          </button>
        </div>

        <div className="git-mgr-tabs">
          <button className={`git-mgr-tab ${tab === 'claude' ? 'active' : ''}`} onClick={() => { setTab('claude'); setTestResult(null); }}>
            Claude CLI
          </button>
          <button className={`git-mgr-tab ${tab === 'codex' ? 'active' : ''}`} onClick={() => { setTab('codex'); setTestResult(null); }}>
            Codex CLI
          </button>
          <button className={`git-mgr-tab ${tab === 'agy' ? 'active' : ''}`} onClick={() => { setTab('agy'); setTestResult(null); }}>
            Agy (Google Account)
          </button>
          {customClis.map((c) => {
            const tabKey: CliSettingsTab = `custom:${c.id}`;
            return (
              <button
                key={c.id}
                className={`git-mgr-tab ${tab === tabKey ? 'active' : ''}`}
                onClick={() => {
                  loadCustomCliIntoEditor(c);
                  setTab(tabKey);
                  setTestResult(null);
                  setErr(null);
                  setMsg(null);
                }}
              >
                {c.name}
              </button>
            );
          })}
          <button className={`git-mgr-tab ${tab === 'custom' ? 'active' : ''}`} onClick={() => { setTab('custom'); setTestResult(null); }}>
            + Custom CLI &amp; Models
          </button>
          <button className={`git-mgr-tab ${tab === 'skills' ? 'active' : ''}`} onClick={() => { setTab('skills'); setTestResult(null); }}>
            Skills ({skills.length || '...'})
          </button>
          <button className={`git-mgr-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => { setTab('mcp'); setTestResult(null); }}>
            MCP ({mcpServers.length || '...'})
          </button>
          <button className={`git-mgr-tab ${tab === 'sync' ? 'active' : ''}`} onClick={() => { setTab('sync'); setTestResult(null); }}>
            Cloud Sync
          </button>
        </div>

        {err && <div style={{ fontSize: 12, color: '#fca5a5' }}>Lỗi: {err}</div>}
        {msg && <div style={{ fontSize: 12, color: '#34d399' }}>{msg}</div>}
        {testResult && (
          <div
            className="summary-cell"
            style={{
              borderColor: testResult.ok ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)',
              background: testResult.ok ? 'rgba(16, 185, 129, 0.1)' : 'var(--danger-soft)',
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 600, color: testResult.ok ? '#34d399' : '#fca5a5' }}>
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
            <CliUsagePanel key="claude" cli="claude" />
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
              <button className="btn" disabled={testing} onClick={() => handleTest('claude', cModel, 'fast')}>
                <ZapIcon size={12} />
                <span>Ping nhanh</span>
              </button>
              <button className="btn" disabled={testing} onClick={() => handleTest('claude', cModel, 'deep')}>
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
            <CliUsagePanel key="codex" cli="codex" />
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
              <button className="btn" disabled={testing} onClick={() => handleTest('codex', xModel, 'fast')}>
                <ZapIcon size={12} />
                <span>Ping nhanh</span>
              </button>
              <button className="btn" disabled={testing} onClick={() => handleTest('codex', xModel, 'deep')}>
                <ZapIcon size={12} />
                <span>{testing ? 'Đang test...' : 'Test kết nối'}</span>
              </button>
              <button className="btn" onClick={onClose}>Đóng</button>
              <button className="btn btn-primary" onClick={handleSaveCodex}>Lưu Codex Setting</button>
            </div>
          </div>
        )}

        {tab === 'agy' && (() => {
          const accState = agyAccount?.accountState ?? (agyAccount?.loggedIn ? 'authenticated' : 'logged_out');
          const badgeLabel =
            accState === 'authenticated'
              ? agyAccount?.accountEmail
                ? `Google Account: ${agyAccount.accountEmail}`
                : 'Google Account: Đã đăng nhập'
              : accState === 'unavailable'
                ? 'Không thể kiểm tra Agy CLI'
                : accState === 'not_installed'
                  ? 'Chưa cài đặt Agy CLI'
                  : 'Chưa đăng nhập hoặc hết phiên';
          const cooldownSec = agyAccount?.cooldownRemainingSec ?? 0;
          const isClaudeGptModel = /claude|gpt|sonnet|opus|haiku/i.test(agyModel || '');
          const isGeminiModel = /gemini/i.test(agyModel || '');
          const lowSelectedQuotas = (agyAccount?.quotas ?? []).filter((q) => {
            if (q.remainingPct > 15) return false;
            if (isClaudeGptModel) return q.quotaKey.startsWith('claude_gpt');
            if (isGeminiModel) return q.quotaKey.startsWith('gemini');
            return true;
          });
          return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span className={`badge ${accState === 'authenticated' ? 'ok' : 'warn'}`}>
                <span className="status-dot" />
                {badgeLabel}
              </span>
              <button
                type="button"
                className="btn btn-icon-mini"
                disabled={agyRefreshing || cooldownSec > 0}
                title={cooldownSec > 0 ? `Vui lòng chờ ${cooldownSec}s trước khi làm mới lại` : 'Làm mới dữ liệu quota từ agy usage'}
                onClick={async () => {
                  setAgyRefreshing(true);
                  setErr(null);
                  try {
                    const [acc, mods, hist, accCache] = await Promise.all([
                      api.getAgyAccount(true),
                      api.listAgyModels(true),
                      api.getAgyUsageHistory().catch(() => ({ version: 1, entries: [] })),
                      api.getAgyAccountsCache().catch(() => null),
                    ]);
                    setAgyAccount(acc);
                    onAgyAccountUpdated?.(acc);
                    setAgyModels(mods.models);
                    setAgyHistory(Array.isArray(hist.entries) ? hist.entries : []);
                    if (accCache && Array.isArray(accCache.accounts)) setAgyAccountsCache(accCache);
                    setNowMs(Date.now());
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setAgyRefreshing(false);
                  }
                }}
              >
                <RefreshIcon size={12} />
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {agyRefreshing ? 'Đang làm mới...' : cooldownSec > 0 ? `Làm mới (${cooldownSec}s)` : 'Làm mới (agy usage)'}
                </span>
              </button>
            </div>

            {accState === 'unavailable' && agyAccount?.error && (
              <div style={{ fontSize: 11.5, color: '#f59e0b', background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.25)', borderRadius: 6, padding: '6px 10px' }}>
                {agyAccount.error}
              </div>
            )}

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

            {lowSelectedQuotas.length > 0 && (
              <div style={{ fontSize: 12, color: '#ef4444', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.25)', borderRadius: 6, padding: '7px 10px', lineHeight: 1.45 }}>
                Nhóm quota cho model đang chọn còn rất thấp ({lowSelectedQuotas.map((q) => `${q.label}: ${q.remainingPct}%`).join(', ')}). Hãy chuyển sang nhóm model khác hoặc bật G1 Credits.
              </div>
            )}

            {agyAccount?.quotas && agyAccount.quotas.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {agyAccount.quotas.map((q, idx) => {
                  const barColor = q.remainingPct > 40 ? '#10b981' : q.remainingPct > 15 ? '#38bdf8' : '#ef4444';
                  const delta = q.deltaPoints;
                  return (
                    <div key={q.quotaKey || idx} className="quota-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, gap: 8 }}>
                        <span style={{ fontWeight: 600 }}>{q.label}</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: barColor, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {typeof delta === 'number' && delta !== 0 && (
                            <span style={{ fontSize: 11, color: delta > 0 ? '#10b981' : '#38bdf8' }}>
                              ({delta > 0 ? `+${delta}` : delta}%)
                            </span>
                          )}
                          <span>{q.remainingPct}% còn lại</span>
                        </span>
                      </div>
                      <div className="quota-track">
                        <div className="quota-fill" style={{ width: `${q.remainingPct}%`, background: barColor }} />
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        {formatResetTime(q.resetAt, q.resetState, nowMs)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: creditsSaving ? 'wait' : 'pointer', padding: '4px 0' }}>
              <input
                type="checkbox"
                style={{ accentColor: '#047857', width: 15, height: 15, cursor: 'pointer' }}
                checked={Boolean(agyAccount?.useG1Credits)}
                disabled={creditsSaving}
                onChange={async (e) => {
                  const nextVal = e.target.checked;
                  setCreditsSaving(true);
                  setErr(null);
                  try {
                    const res = await api.saveAgyCreditsSetting(nextVal);
                    setAgyAccount((prev) => (prev ? { ...prev, useG1Credits: res.useG1Credits } : prev));
                    setMsg(`Đã ${res.useG1Credits ? 'bật' : 'tắt'} Google One AI Credits (useG1Credits).`);
                  } catch (err2) {
                    setErr(err2 instanceof Error ? err2.message : String(err2));
                  } finally {
                    setCreditsSaving(false);
                  }
                }}
              />
              <span>Sử dụng Google One AI Credits khi hết quota (<code>/credits</code>)</span>
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  style={{ height: 28, fontSize: 11.5 }}
                  onClick={() => setShowAgyHistory((v) => !v)}
                >
                  <span>{showAgyHistory ? 'Ẩn' : 'Xem'} lịch sử sử dụng gần đây ({agyHistory.length})</span>
                </button>
                {agyHistory.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    style={{ height: 28, fontSize: 11.5 }}
                    onClick={async () => {
                      await api.clearAgyUsageHistory().catch(() => {});
                      setAgyHistory([]);
                      setMsg('Đã xoá lịch sử sử dụng Agy.');
                    }}
                  >
                    <TrashIcon size={12} />
                    <span>Xoá lịch sử</span>
                  </button>
                )}
              </div>
              {showAgyHistory && (
                <div style={{ maxHeight: 150, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)' }}>
                  {agyHistory.length === 0 ? (
                    <span>Chưa có bản ghi nào.</span>
                  ) : (
                    agyHistory
                      .slice(-10)
                      .reverse()
                      .map((entry, idx) => (
                        <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 6px', borderRadius: 4, background: 'var(--bg-elevated)' }}>
                          <span style={{ whiteSpace: 'nowrap' }}>
                            {new Date(entry.ts).toLocaleString('vi-VN', {
                              day: '2-digit',
                              month: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          <span style={{ textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {entry.quotas.map((q) => `${q.label.includes('Weekly') ? 'W' : '5h'}:${q.remainingPct}%`).join(' · ')}
                          </span>
                        </div>
                      ))
                  )}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>
                  Tài khoản Google đã đăng nhập (Cache theo dõi hồi 100%)
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`badge ${agyAccount?.loggedIn ? 'ok' : ''}`} style={{ fontSize: 11, padding: '2px 8px' }}>
                    {agyAccount?.loggedIn
                      ? `Đang dùng: ${agyAccount.accountEmail || 'Đã đăng nhập'}`
                      : 'Chưa đăng nhập'}
                  </span>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                    disabled={accountBusy || agyLoggingIn || agyLoggingOut}
                    title="Kiểm tra agy login --status & tự động nhận diện email đang dùng"
                    onClick={async () => {
                      setAccountBusy(true);
                      setErr(null);
                      setMsg(null);
                      try {
                        const res = await api.redetectAgyAccount();
                        setAgyAccount(res.status);
                        setAgyAccountsCache(res.accountsCache);
                        onAgyAccountUpdated?.(res.status);
                        setMsg(
                          res.status.loggedIn
                            ? `Đã nhận diện tài khoản đang dùng: ${res.status.accountEmail || 'Đã đăng nhập'}.`
                            : 'Hiện chưa đăng nhập tài khoản Google nào.'
                        );
                      } catch (e2) {
                        setErr(e2 instanceof Error ? e2.message : String(e2));
                      } finally {
                        setAccountBusy(false);
                      }
                    }}
                  >
                    <RefreshIcon size={11} />
                    <span>Nhận diện lại</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-icon-mini"
                    style={{ height: 26, fontSize: 11, padding: '0 9px' }}
                    disabled={accountBusy || agyLoggingIn || agyLoggingOut}
                    title={agyAccount?.loggedIn ? 'Đăng xuất tài khoản cũ và mở Google OAuth đăng nhập tài khoản mới' : 'Mở trình duyệt đăng nhập Google OAuth cho Agy CLI'}
                    onClick={async () => {
                      const switchAcc = Boolean(agyAccount?.loggedIn);
                      if (switchAcc && !window.confirm('Đăng xuất tài khoản hiện tại và mở trình duyệt để đăng nhập tài khoản Google mới?')) {
                        return;
                      }
                      setAgyLoggingIn(true);
                      setErr(null);
                      setMsg('Đang mở trình duyệt đăng nhập Google... Vui lòng hoàn tất trên trình duyệt.');
                      try {
                        const res = await api.loginAgyAccount({ switchAccount: switchAcc });
                        setAgyAccount(res.status);
                        setAgyAccountsCache(res.accountsCache);
                        onAgyAccountUpdated?.(res.status);
                        setMsg(res.message || 'Đăng nhập Google thành công.');
                      } catch (e2) {
                        setErr(e2 instanceof Error ? e2.message : String(e2));
                        setMsg(null);
                      } finally {
                        setAgyLoggingIn(false);
                      }
                    }}
                  >
                    <span>{agyLoggingIn ? 'Đang chờ đăng nhập...' : agyAccount?.loggedIn ? 'Đổi tài khoản Google' : 'Đăng nhập Google'}</span>
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="input"
                  style={{ flex: 1, height: 32, minWidth: 0 }}
                  placeholder="Gắn email/tên tài khoản đang dùng (vd: dev@gmail.com)"
                  value={accountLabelInput}
                  onChange={(e) => setAccountLabelInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 32, whiteSpace: 'nowrap' }}
                  disabled={accountBusy || !accountLabelInput.trim()}
                  onClick={async () => {
                    const name = accountLabelInput.trim();
                    if (!name) return;
                    setAccountBusy(true);
                    setErr(null);
                    try {
                      const updated = await api.selectAgyCachedAccount(name);
                      setAgyAccountsCache(updated);
                      setAccountLabelInput('');
                      setMsg(`Đã lưu & gắn tài khoản "${name}" vào cache.`);
                    } catch (e2) {
                      setErr(e2 instanceof Error ? e2.message : String(e2));
                    } finally {
                      setAccountBusy(false);
                    }
                  }}
                >
                  Lưu / Cập nhật cache
                </button>
              </div>

              {agyAccountsCache && agyAccountsCache.accounts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                  {agyAccountsCache.accounts.map((accItem) => {
                    const recMs = accItem.fullRecoveryAt ? Date.parse(accItem.fullRecoveryAt) : NaN;
                    const recReady = !accItem.fullRecoveryAt || (Number.isFinite(recMs) && recMs <= nowMs);
                    const recText = !accItem.fullRecoveryAt
                      ? 'Đầy 100%'
                      : recReady
                        ? 'Đã hồi 100% (dự kiến)'
                        : formatResetTime(accItem.fullRecoveryAt, 'countdown', nowMs).replace('Hồi sau:', 'Hồi 100% sau:');
                    const shortPoolName = (qKey: string, label: string) => {
                      if (qKey === 'gemini_weekly') return 'Gemini (Tuần)';
                      if (qKey === 'gemini_5h') return 'Gemini (5 giờ)';
                      if (qKey === 'claude_gpt_weekly') return 'Claude/GPT (Tuần)';
                      if (qKey === 'claude_gpt_5h') return 'Claude/GPT (5 giờ)';
                      return label;
                    };
                    return (
                      <div
                        key={accItem.accountId}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          padding: '8px 10px',
                          borderRadius: 6,
                          background: 'var(--bg-elevated)',
                          border: accItem.isActive ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {accItem.displayName}
                            </span>
                            <span className={`badge ${accItem.isActive ? 'ok' : ''}`} style={{ fontSize: 10.5, padding: '1px 6px' }}>
                              {accItem.isActive ? 'Đang dùng' : 'Đã lưu'}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                            {!accItem.isActive && (
                              <button
                                type="button"
                                className="btn btn-icon-mini"
                                style={{ height: 24, fontSize: 11, padding: '0 7px' }}
                                disabled={accountBusy}
                                title="Gắn tài khoản đang login hiện tại vào mục cache này để cập nhật quota"
                                onClick={async () => {
                                  setAccountBusy(true);
                                  try {
                                    const updated = await api.selectAgyCachedAccount(accItem.displayName);
                                    setAgyAccountsCache(updated);
                                    setMsg(`Đã chuyển tài khoản đang theo dõi sang "${accItem.displayName}".`);
                                  } finally {
                                    setAccountBusy(false);
                                  }
                                }}
                              >
                                Gắn đang dùng
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-icon-mini"
                              style={{ height: 24, width: 24, padding: 0 }}
                              disabled={accountBusy}
                              title="Xoá tài khoản này khỏi cache"
                              onClick={async () => {
                                setAccountBusy(true);
                                try {
                                  const updated = await api.deleteAgyCachedAccount(accItem.accountId);
                                  setAgyAccountsCache(updated);
                                } finally {
                                  setAccountBusy(false);
                                }
                              }}
                            >
                              <TrashIcon size={11} />
                            </button>
                          </div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                          <span style={{ color: recReady ? '#10b981' : '#38bdf8', fontWeight: 500 }}>
                            {recText}
                          </span>
                          <span style={{ color: 'var(--text-dim)' }}>
                            Kiểm tra:{' '}
                            {accItem.lastCheckedAt
                              ? new Date(accItem.lastCheckedAt).toLocaleString('vi-VN', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  day: '2-digit',
                                  month: '2-digit',
                                })
                              : '—'}
                          </span>
                        </div>
                        {accItem.quotas.length > 0 ? (() => {
                          const geminiQuotas = accItem.quotas.filter(
                            (q) => q.quotaKey.startsWith('gemini') || q.label.toLowerCase().includes('gemini')
                          );
                          const claudeQuotas = accItem.quotas.filter((q) => !geminiQuotas.includes(q));
                          const isClaudeOpen = Boolean(expandedClaudeAccounts[accItem.accountId]);
                          const renderQuotaMini = (q: (typeof accItem.quotas)[number], qIdx: number) => {
                            const pctColor = q.remainingPct > 40 ? '#10b981' : q.remainingPct > 15 ? '#38bdf8' : '#ef4444';
                            const liveReset =
                              q.remainingPct >= 100
                                ? 'Đầy 100%'
                                : formatResetTime(q.resetAt, q.resetState, nowMs);
                            return (
                              <div
                                key={q.quotaKey || qIdx}
                                style={{
                                  padding: '6px 8px',
                                  borderRadius: 6,
                                  background: 'var(--bg-canvas)',
                                  border: '1px solid var(--border-subtle)',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 4,
                                  fontSize: 10.8,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                                  <span style={{ color: 'var(--text-main)', fontWeight: 500 }}>
                                    {shortPoolName(q.quotaKey, q.label)}
                                  </span>
                                  <span style={{ color: pctColor, fontWeight: 600 }}>{q.remainingPct}%</span>
                                </div>
                                <div className="quota-track" style={{ height: 4 }}>
                                  <div className="quota-fill" style={{ width: `${q.remainingPct}%`, background: pctColor }} />
                                </div>
                                <div style={{ color: q.remainingPct < 100 ? '#7dd3fc' : 'var(--text-dim)', fontSize: 10.5 }}>
                                  {liveReset}
                                </div>
                              </div>
                            );
                          };

                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              {geminiQuotas.length > 0 && (
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                                  {geminiQuotas.map(renderQuotaMini)}
                                </div>
                              )}
                              {claudeQuotas.length > 0 && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                  <button
                                    type="button"
                                    aria-expanded={isClaudeOpen}
                                    onClick={() =>
                                      setExpandedClaudeAccounts((prev) => ({
                                        ...prev,
                                        [accItem.accountId]: !prev[accItem.accountId],
                                      }))
                                    }
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'space-between',
                                      gap: 8,
                                      width: '100%',
                                      padding: '4px 8px',
                                      borderRadius: 5,
                                      background: 'rgba(255, 255, 255, 0.03)',
                                      border: '1px solid var(--border-subtle)',
                                      color: 'var(--text-muted)',
                                      fontSize: 11,
                                      fontVariantNumeric: 'tabular-nums',
                                      cursor: 'pointer',
                                      textAlign: 'left',
                                    }}
                                  >
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 500 }}>
                                      <span>{isClaudeOpen ? '▾' : '▸'}</span>
                                      <span>Claude/GPT</span>
                                    </span>
                                    <span style={{ color: 'var(--text-dim)', fontSize: 10.5 }}>
                                      {claudeQuotas
                                        .map((q) => {
                                          const tag = q.quotaKey.includes('weekly') || q.label.includes('Weekly') ? 'Tuần' : '5h';
                                          return `${tag}: ${q.remainingPct}%`;
                                        })
                                        .join(' · ')}
                                    </span>
                                  </button>
                                  {isClaudeOpen && (
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                                      {claudeQuotas.map(renderQuotaMini)}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })() : (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Chưa có dữ liệu quota</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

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
                        {c.pinned ? '[Ghim] ' : ''}
                        [Agy] {c.title || c.id.slice(0, 8)}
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
              {agyAccount?.loggedIn && (
                <button
                  className="btn"
                  style={{ color: '#fca5a5', borderColor: 'rgba(239, 68, 68, 0.4)' }}
                  disabled={agyLoggingOut}
                  onClick={async () => {
                    if (!window.confirm('Đăng xuất tài khoản Google hiện tại của Agy CLI?')) return;
                    setAgyLoggingOut(true);
                    setErr(null);
                    setMsg(null);
                    try {
                      const res = await api.logoutAgyAccount();
                      setAgyAccount(res.status);
                      setAgyAccountsCache(res.accountsCache);
                      onAgyAccountUpdated?.(res.status);
                      setMsg(res.message || 'Đã đăng xuất tài khoản Google.');
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setAgyLoggingOut(false);
                    }
                  }}
                >
                  <span>{agyLoggingOut ? 'Đang đăng xuất...' : 'Đăng xuất Google'}</span>
                </button>
              )}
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
          );
        })()}

        {tab.startsWith('custom:') && (() => {
          const activeCustomId = tab.slice('custom:'.length);
          const activeCustom = customClis.find((x) => x.id === activeCustomId);
          if (!customClisLoaded) {
            return (
              <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                Đang tải cấu hình Custom CLI &quot;{activeCustomId}&quot;...
              </div>
            );
          }
          if (!activeCustom) {
            return (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, color: 'var(--text-dim)' }}>
                <span>Không tìm thấy cấu hình Custom CLI &quot;{activeCustomId}&quot;.</span>
                <button type="button" className="btn btn-icon-mini" onClick={() => setTab('custom')}>
                  Mở + Custom CLI &amp; Models
                </button>
              </div>
            );
          }

          const parseEditEnvVars = (): Record<string, string> => {
            const out: Record<string, string> = {};
            for (const line of editCliEnvText.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith('#')) continue;
              const idx = trimmed.indexOf('=');
              if (idx > 0) {
                const k = trimmed.slice(0, idx).trim();
                const v = trimmed.slice(idx + 1).trim();
                if (k) out[k] = v;
              }
            }
            return out;
          };

          const handleSaveActiveCustom = async () => {
            setSavingCustomCli(true);
            setErr(null);
            setMsg(null);
            try {
              const res = await api.saveCustomCli({
                id: activeCustom.id,
                name: editCliName.trim() || activeCustom.name,
                command: editCliCmd.trim(),
                args: editCliArgs.split(',').map((s) => s.trim()).filter(Boolean),
                modelFlag: editCliModelFlag.trim(),
                defaultModel: editCliDefaultModel.trim(),
                models: editCliModelsText.split(',').map((s) => s.trim()).filter(Boolean),
                baseUrl: editCliBaseUrl.trim() || undefined,
                testArgs: editCliTestArgs.split(',').map((s) => s.trim()).filter(Boolean),
                envVars: parseEditEnvVars(),
                enabled: activeCustom.enabled,
              });
              setCustomClis((prev) => prev.map((x) => (x.id === res.cli.id ? res.cli : x)));
              loadCustomCliIntoEditor(res.cli);
              setMsg(`Đã lưu cấu hình "${res.cli.name}".`);
              onCliRegistryChanged?.();
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            } finally {
              setSavingCustomCli(false);
            }
          };

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="git-mgr-box" style={{ gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{activeCustom.name}</span>
                    <span className="badge ok" style={{ fontSize: 10 }}>{activeCustom.id}</span>
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                    {activeCustom.enabled ? 'Đang bật' : 'Đang tắt'}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label className="field" style={{ gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Tên hiển thị</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12 }}
                      value={editCliName}
                      onChange={(e) => setEditCliName(e.target.value)}
                      placeholder="Raon Claude"
                    />
                  </label>
                  <label className="field" style={{ gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Lệnh chạy (Command)</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                      value={editCliCmd}
                      onChange={(e) => setEditCliCmd(e.target.value)}
                      placeholder="claude.cmd"
                    />
                  </label>
                  <label className="field" style={{ gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Tham số mặc định (cách nhau dấu phẩy)</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                      value={editCliArgs}
                      onChange={(e) => setEditCliArgs(e.target.value)}
                      placeholder="Để trống nếu không cần"
                    />
                  </label>
                  <label className="field" style={{ gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Cờ chọn Model</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                      value={editCliModelFlag}
                      onChange={(e) => setEditCliModelFlag(e.target.value)}
                      placeholder="--model"
                    />
                  </label>
                  <label className="field" style={{ gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Model mặc định</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                      value={editCliDefaultModel}
                      onChange={(e) => setEditCliDefaultModel(e.target.value)}
                      placeholder="raon-1-mini"
                    />
                  </label>
                  <label className="field" style={{ gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Tham số Test CLI</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                      value={editCliTestArgs}
                      onChange={(e) => setEditCliTestArgs(e.target.value)}
                      placeholder="--version"
                    />
                  </label>
                </div>

                <label className="field" style={{ gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Base URL (để Ping /models)</span>
                  <input
                    className="input"
                    style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                    value={editCliBaseUrl}
                    onChange={(e) => setEditCliBaseUrl(e.target.value)}
                    placeholder="https://raon-api.krafton.ai/v1"
                  />
                </label>

                <label className="field" style={{ gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Danh sách Models (cách nhau dấu phẩy)</span>
                  <input
                    className="input"
                    style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                    value={editCliModelsText}
                    onChange={(e) => setEditCliModelsText(e.target.value)}
                    placeholder="raon-1-mini"
                  />
                </label>

                <label className="field" style={{ gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Biến môi trường (mỗi dòng KEY=VALUE)</span>
                  <textarea
                    className="input"
                    style={{ minHeight: 96, padding: 8, fontSize: 11.5, fontFamily: 'var(--font-mono)', resize: 'vertical' }}
                    value={editCliEnvText}
                    onChange={(e) => setEditCliEnvText(e.target.value)}
                    placeholder={'ANTHROPIC_BASE_URL=https://raon-api.krafton.ai\nANTHROPIC_AUTH_TOKEN=gw_...'}
                  />
                </label>
              </div>

              <div className="modal-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={testing || !editCliBaseUrl.trim()}
                    onClick={async () => {
                      const envMap = parseEditEnvVars();
                      const key = envMap.ANTHROPIC_AUTH_TOKEN || envMap.ANTHROPIC_API_KEY || envMap.OPENAI_API_KEY || '';
                      setTesting(true);
                      setTestResult(null);
                      setErr(null);
                      try {
                        const res = await api.testCliConnection(activeCustom.id, editCliDefaultModel.trim() || undefined, {
                          mode: 'fast',
                          baseUrl: editCliBaseUrl.trim(),
                          apiKey: key || undefined,
                          authHeader: 'bearer',
                        });
                        setTestResult(res);
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : String(e));
                      } finally {
                        setTesting(false);
                      }
                    }}
                  >
                    <ZapIcon size={12} />
                    <span>{testing ? 'Đang test...' : 'Ping /models'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={testing}
                    onClick={() => void handleTest(activeCustom.id, editCliDefaultModel.trim() || undefined, 'deep')}
                  >
                    <PlayIcon size={12} />
                    <span>Test CLI</span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ color: '#fca5a5' }}
                    onClick={async () => {
                      await api.deleteCustomCli(activeCustom.id);
                      setCustomClis((prev) => prev.filter((x) => x.id !== activeCustom.id));
                      setTab('custom');
                      onCliRegistryChanged?.();
                    }}
                  >
                    <TrashIcon size={12} />
                    <span>Xóa CLI</span>
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn" onClick={onClose}>Đóng</button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={savingCustomCli || !editCliCmd.trim()}
                    onClick={() => void handleSaveActiveCustom()}
                  >
                    {savingCustomCli ? 'Đang lưu...' : 'Lưu cấu hình'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        {tab === 'custom' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="git-mgr-box" style={{ gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Provider &amp; Model Profiles (Kết nối mọi Model)</span>
                <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Ping /models &lt; 300ms · 0 token</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <select
                  className="input"
                  style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
                  value={profProvider}
                  onChange={(e) => {
                    const p = PROVIDER_PRESETS.find((x) => x.id === e.target.value);
                    setProfProvider(e.target.value);
                    if (p) {
                      if (p.baseUrl) setProfBaseUrl(p.baseUrl);
                      setProfAuthHeader(p.authHeader);
                    }
                  }}
                >
                  {PROVIDER_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      Preset: {p.label}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
                  value={profTargetCli}
                  onChange={(e) => setProfTargetCli(e.target.value)}
                >
                  <option value="codex">Áp dụng cho: Codex CLI</option>
                  <option value="claude">Áp dụng cho: Claude CLI</option>
                  {customClis.map((c) => (
                    <option key={c.id} value={c.id}>
                      Áp dụng cho: {c.name} ({c.id})
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={profName}
                  onChange={(e) => setProfName(e.target.value)}
                  placeholder="Tên profile (vd: OpenRouter DeepSeek)"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={profBaseUrl}
                  onChange={(e) => setProfBaseUrl(e.target.value)}
                  placeholder="Base URL (vd: https://openrouter.ai/api/v1)"
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px auto', gap: 8 }}>
                <input
                  type="password"
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={profApiKey}
                  onChange={(e) => setProfApiKey(e.target.value)}
                  placeholder="API Key (để trống nếu dùng Ollama local)"
                />
                <select
                  className="input"
                  style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
                  value={profAuthHeader}
                  onChange={(e) => setProfAuthHeader(e.target.value as 'bearer' | 'x-api-key' | 'none')}
                >
                  <option value="bearer">Bearer</option>
                  <option value="x-api-key">x-api-key</option>
                  <option value="none">No Auth</option>
                </select>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 32 }}
                  disabled={probing || !profBaseUrl.trim()}
                  onClick={async () => {
                    setProbing(true);
                    setErr(null);
                    setTestResult(null);
                    try {
                      const res = await api.probeModelsEndpoint({
                        baseUrl: profBaseUrl,
                        apiKey: profApiKey || undefined,
                        authHeader: profAuthHeader,
                      });
                      setTestResult({
                        ok: res.ok,
                        latencyMs: res.latencyMs,
                        output: res.ok
                          ? `Tìm thấy ${res.models.length} model từ ${res.endpointUsed}`
                          : undefined,
                        error: res.error,
                      });
                      if (res?.ok && Array.isArray(res.models) && res.models.length > 0) {
                        setProbedModels(res.models);
                        if (!profModel) setProfModel(res.models[0]);
                      }
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setProbing(false);
                    }
                  }}
                >
                  <ZapIcon size={12} />
                  <span>{probing ? 'Đang ping...' : 'Ping & Tải Models'}</span>
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                {probedModels.length > 0 && (
                  <select
                    className="input"
                    style={{ height: 32, fontSize: 12, flex: 1 }}
                    value={profModel}
                    onChange={(e) => setProfModel(e.target.value)}
                  >
                    <option value="">-- Chọn model đã tải ({probedModels.length}) --</option>
                    {probedModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12, flex: 1 }}
                  value={profModel}
                  onChange={(e) => setProfModel(e.target.value)}
                  placeholder="Model ID bất kỳ (vd: deepseek-chat, qwen2.5-coder)"
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 32 }}
                  disabled={!profName.trim() || !profBaseUrl.trim()}
                  onClick={async () => {
                    setErr(null);
                    setMsg(null);
                    try {
                      const res = await api.saveModelProfile({
                        name: profName,
                        targetCli: profTargetCli,
                        provider: profProvider,
                        baseUrl: profBaseUrl,
                        apiKey: profApiKey || undefined,
                        model: profModel,
                        authHeader: profAuthHeader,
                      });
                      setProfiles((prev) => [...prev.filter((x) => x.id !== res.profile.id), res.profile]);
                      setProfName('');
                      setProfApiKey('');
                      setMsg(`Đã lưu profile "${res.profile.name}".`);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  Lưu Profile
                </button>
              </div>

              {profiles.length > 0 && (
                <div className="dir-list" style={{ maxHeight: 120 }}>
                  {profiles.map((p) => (
                    <div key={p.id} className="dir-item" style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          {p.name} <span className="badge muted" style={{ fontSize: 10 }}>{p.targetCli}</span>
                        </div>
                        <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.model || '(chưa đặt model)'} · {p.baseUrl}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-icon-mini btn-primary"
                          onClick={async () => {
                            try {
                              const applied = await api.applyModelProfile(p.id);
                              setMsg(`Đã áp dụng "${p.name}" cho ${applied.appliedTo}.`);
                              onCliRegistryChanged?.();
                            } catch (e) {
                              setErr(e instanceof Error ? e.message : String(e));
                            }
                          }}
                        >
                          Áp dụng
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          style={{ color: '#fca5a5' }}
                          onClick={async () => {
                            await api.deleteModelProfile(p.id);
                            setProfiles((prev) => prev.filter((x) => x.id !== p.id));
                          }}
                          aria-label={`Xóa profile ${p.name}`}
                        >
                          <TrashIcon size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="git-mgr-box" style={{ gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>Thêm Custom CLI mới (Hiển thị trên Topbar)</span>
              <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr 1fr', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newCliId}
                  onChange={(e) => setNewCliId(e.target.value)}
                  placeholder="Mã (vd: gemini)"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newCliName}
                  onChange={(e) => setNewCliName(e.target.value)}
                  placeholder="Tên (vd: Gemini CLI)"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newCliCmd}
                  onChange={(e) => setNewCliCmd(e.target.value)}
                  placeholder="Lệnh / Path .exe (vd: gemini)"
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 100px 1fr', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newCliArgs}
                  onChange={(e) => setNewCliArgs(e.target.value)}
                  placeholder="Args mặc định (cách nhau dấu phẩy)"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newCliModelFlag}
                  onChange={(e) => setNewCliModelFlag(e.target.value)}
                  placeholder="--model"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newCliDefaultModel}
                  onChange={(e) => setNewCliDefaultModel(e.target.value)}
                  placeholder="Model mặc định (tùy chọn)"
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12, flex: 1 }}
                  value={newCliEnvText}
                  onChange={(e) => setNewCliEnvText(e.target.value)}
                  placeholder="Env tùy chỉnh (vd: GEMINI_API_KEY=..., OLLAMA_HOST=...)"
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 32 }}
                  disabled={!newCliId.trim() || !newCliName.trim() || !newCliCmd.trim()}
                  onClick={async () => {
                    setErr(null);
                    setMsg(null);
                    const envVars: Record<string, string> = {};
                    for (const pair of newCliEnvText.split(',')) {
                      const idx = pair.indexOf('=');
                      if (idx > 0) {
                        envVars[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
                      }
                    }
                    try {
                      const res = await api.saveCustomCli({
                        id: newCliId,
                        name: newCliName,
                        command: newCliCmd,
                        args: newCliArgs.split(',').map((s) => s.trim()).filter(Boolean),
                        modelFlag: newCliModelFlag,
                        defaultModel: newCliDefaultModel,
                        envVars,
                        enabled: true,
                      });
                      setCustomClis((prev) => [...prev.filter((x) => x.id !== res.cli.id), res.cli]);
                      setNewCliId('');
                      setNewCliName('');
                      setNewCliCmd('');
                      setNewCliArgs('');
                      setNewCliDefaultModel('');
                      setNewCliEnvText('');
                      setMsg(`Đã thêm CLI "${res.cli.name}" — chọn trực tiếp trên Topbar.`);
                      onCliRegistryChanged?.();
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  + Thêm CLI
                </button>
              </div>

              {customClis.length > 0 && (
                <div className="dir-list" style={{ maxHeight: 120 }}>
                  {customClis.map((c) => (
                    <div key={c.id} className="dir-item" style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          {c.name} <span className="badge ok" style={{ fontSize: 10 }}>{c.id}</span>
                        </div>
                        <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {c.command} {c.args.join(' ')}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={testing}
                          onClick={() => void handleTest(c.id, c.defaultModel)}
                        >
                          <ZapIcon size={11} />
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          style={{ color: '#fca5a5' }}
                          onClick={async () => {
                            await api.deleteCustomCli(c.id);
                            setCustomClis((prev) => prev.filter((x) => x.id !== c.id));
                            onCliRegistryChanged?.();
                          }}
                          aria-label={`Xóa CLI ${c.name}`}
                        >
                          <TrashIcon size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Đóng</button>
            </div>
          </div>
        )}

        {tab === 'skills' && (() => {
          const q = skillSearch.trim().toLowerCase();
          const filtered = skills.filter((s) => {
            if (skillFilter !== 'all' && !s.installedIn.includes(skillFilter)) return false;
            if (!q) return true;
            return s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
          });
          const SCOPE_LABELS: Array<{ key: SkillScope; label: string }> = [
            { key: 'shared', label: 'Shared (.agents)' },
            { key: 'claude', label: 'Claude' },
            { key: 'codex', label: 'Codex' },
            { key: 'agy', label: 'Agy' },
          ];
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1, height: 32 }}
                  placeholder="Tìm skill theo tên hoặc mô tả..."
                  value={skillSearch}
                  onChange={(e) => setSkillSearch(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  style={{ height: 32 }}
                  disabled={skillsLoading}
                  onClick={() => {
                    setSkillsLoading(true);
                    api
                      .listSkills()
                      .then((res) => setSkills(Array.isArray(res?.skills) ? res.skills : []))
                      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
                      .finally(() => setSkillsLoading(false));
                  }}
                >
                  <RefreshIcon size={12} />
                  <span>{skillsLoading ? 'Đang quét...' : 'Làm mới'}</span>
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {(['all', 'agy', 'claude', 'codex', 'shared'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`btn btn-icon-mini ${skillFilter === f ? 'btn-primary' : ''}`}
                    style={{ height: 26, fontSize: 11 }}
                    onClick={() => setSkillFilter(f)}
                  >
                    {f === 'all' ? `Tất cả (${skills.length})` : f === 'shared' ? 'Shared (.agents)' : f.toUpperCase()}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 360, overflowY: 'auto' }}>
                {skillsLoading && skills.length === 0 ? (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    Đang quét danh sách Skills trên máy...
                  </div>
                ) : filtered.length === 0 ? (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    Không tìm thấy skill phù hợp.
                  </div>
                ) : (
                  filtered.map((sk) => (
                    <div
                      key={sk.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '8px 10px',
                        borderRadius: 6,
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-main)' }}>{sk.name}</span>
                          <span className="statusbar-pill" style={{ fontSize: 10.5 }}>Gốc: {sk.sourceCli}</span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          style={{ height: 24, fontSize: 11, flexShrink: 0 }}
                          onClick={async () => {
                            try {
                              const doc = await api.getSkillContent(sk.id);
                              setSkillPreview(doc);
                            } catch (e2) {
                              setErr(e2 instanceof Error ? e2.message : String(e2));
                            }
                          }}
                        >
                          <FileTextIcon size={11} />
                          <span>Xem SKILL.md</span>
                        </button>
                      </div>
                      {sk.description && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                          {sk.description}
                        </div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11 }}>
                        {SCOPE_LABELS.map(({ key, label }) => {
                          const installed = sk.installedIn.includes(key);
                          const isOriginal = installed && !sk.linkedIn.includes(key);
                          const busy = skillBusyKey === `${sk.id}:${key}`;
                          return (
                            <label
                              key={key}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                cursor: isOriginal || busy ? 'default' : 'pointer',
                                opacity: isOriginal ? 0.85 : 1,
                              }}
                              title={isOriginal ? `Thư mục gốc nằm tại ${key}` : installed ? `Bỏ liên kết khỏi ${label}` : `Gắn liên kết dùng chung sang ${label}`}
                            >
                              <input
                                type="checkbox"
                                checked={installed}
                                disabled={isOriginal || busy}
                                onChange={async (e) => {
                                  const next = e.target.checked;
                                  setSkillBusyKey(`${sk.id}:${key}`);
                                  setErr(null);
                                  try {
                                    const res = await api.syncSkill(sk.id, key, next);
                                    setSkills(res.skills);
                                  } catch (e2) {
                                    setErr(e2 instanceof Error ? e2.message : String(e2));
                                  } finally {
                                    setSkillBusyKey(null);
                                  }
                                }}
                              />
                              <span>{label}{isOriginal ? ' (Gốc)' : ''}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="modal-actions">
                <button className="btn" onClick={onClose}>Đóng</button>
              </div>
            </div>
          );
        })()}

        {tab === 'mcp' && (() => {
          const MCP_SCOPES: Array<{ key: McpScope; label: string }> = [
            { key: 'agy', label: 'Agy' },
            { key: 'claude', label: 'Claude' },
            { key: 'codex', label: 'Codex' },
          ];
          const q = mcpSearch.trim().toLowerCase();
          const filtered = mcpServers.filter((srv) => {
            if (mcpFilter !== 'all' && !srv.scopes[mcpFilter]?.installed) return false;
            if (!q) return true;
            return (
              srv.name.toLowerCase().includes(q) ||
              (srv.command || '').toLowerCase().includes(q) ||
              (srv.url || '').toLowerCase().includes(q)
            );
          });

          const openEditMcp = (srv: McpServerView) => {
            setMcpFormMode('form');
            setMcpName(srv.name);
            setMcpTransport(srv.transport);
            setMcpCommand(srv.command || '');
            setMcpArgsText((srv.args || []).join(' '));
            setMcpUrl(srv.url || '');
            setMcpEnvText(
              Object.entries(srv.envMasked || {})
                .map(([k, v]) => `${k}=${v}`)
                .join('\n')
            );
            const activeScopes = MCP_SCOPES.filter((s) => srv.scopes[s.key]?.installed).map((s) => s.key);
            setMcpScopes(activeScopes.length > 0 ? activeScopes : ['agy', 'claude', 'codex']);
            setMcpShowForm(true);
          };

          const openNewMcp = () => {
            setMcpFormMode('form');
            setMcpName('');
            setMcpTransport('stdio');
            setMcpCommand('');
            setMcpArgsText('');
            setMcpUrl('');
            setMcpEnvText('');
            setMcpJsonText('');
            setMcpScopes(['agy', 'claude', 'codex']);
            setMcpShowForm(true);
          };

          const handleSaveMcp = async () => {
            setMcpSaving(true);
            setErr(null);
            setMsg(null);
            try {
              if (mcpFormMode === 'json') {
                const res = await api.upsertMcpServer({
                  scopes: mcpScopes,
                  jsonSnippet: mcpJsonText,
                });
                setMcpServers(res.servers);
                setMsg(`Đã lưu ${res.saved.length} MCP (${res.saved.join(', ')}) vào ${mcpScopes.join(', ')}.`);
              } else {
                const env: Record<string, string> = {};
                for (const line of mcpEnvText.split(/\r?\n/)) {
                  const idx = line.indexOf('=');
                  if (idx > 0) {
                    const k = line.slice(0, idx).trim();
                    const v = line.slice(idx + 1).trim();
                    if (k) env[k] = v;
                  }
                }
                const args = mcpArgsText
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean);
                const res = await api.upsertMcpServer({
                  name: mcpName.trim(),
                  transport: mcpTransport,
                  command: mcpCommand.trim(),
                  args,
                  url: mcpUrl.trim(),
                  env: Object.keys(env).length > 0 ? env : undefined,
                  scopes: mcpScopes,
                  enabled: true,
                });
                setMcpServers(res.servers);
                setMsg(`Đã lưu MCP "${mcpName.trim()}" vào ${mcpScopes.join(', ')}.`);
              }
              setMcpShowForm(false);
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            } finally {
              setMcpSaving(false);
            }
          };

          const handleToggleMcpScope = async (srv: McpServerView, scope: McpScope) => {
            const busyKey = `${srv.name}:${scope}`;
            setMcpBusyKey(busyKey);
            setErr(null);
            setMsg(null);
            try {
              const nextEnabled = !(srv.scopes[scope]?.installed && srv.scopes[scope]?.enabled);
              const res = await api.toggleMcpServer(srv.name, scope, nextEnabled);
              setMcpServers(res.servers);
              setMsg(`${nextEnabled ? 'Đã bật' : 'Đã tắt'} MCP "${srv.name}" trên ${scope.toUpperCase()}.`);
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            } finally {
              setMcpBusyKey(null);
            }
          };

          const handleSyncAllMcp = async (srv: McpServerView) => {
            const busyKey = `sync:${srv.name}`;
            setMcpBusyKey(busyKey);
            setErr(null);
            setMsg(null);
            try {
              const targets = MCP_SCOPES.map((s) => s.key).filter((k) => k !== srv.primaryScope);
              const res = await api.syncMcpServer(srv.name, srv.primaryScope, targets);
              setMcpServers(res.servers);
              setMsg(`Đã đồng bộ MCP "${srv.name}" từ ${srv.primaryScope.toUpperCase()} sang ${targets.map((t) => t.toUpperCase()).join(', ')}.`);
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            } finally {
              setMcpBusyKey(null);
            }
          };

          const handleTestMcp = async (srv: McpServerView) => {
            const busyKey = `test:${srv.name}`;
            setMcpBusyKey(busyKey);
            setErr(null);
            setMsg(null);
            try {
              const res = await api.testMcpServer({ name: srv.name });
              if (res.ok) {
                setMsg(`Test MCP "${srv.name}" OK (${res.latencyMs}ms): ${res.detail}`);
              } else {
                setErr(`Test MCP "${srv.name}" lỗi (${res.latencyMs}ms): ${res.detail}`);
              }
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            } finally {
              setMcpBusyKey(null);
            }
          };

          const handleDeleteMcp = async (srv: McpServerView) => {
            if (!window.confirm(`Xóa MCP "${srv.name}" khỏi tất cả CLI (Agy, Claude, Codex)?`)) return;
            const busyKey = `del:${srv.name}`;
            setMcpBusyKey(busyKey);
            setErr(null);
            setMsg(null);
            try {
              const res = await api.deleteMcpServer(srv.name);
              setMcpServers(res.servers);
              setMsg(`Đã xóa MCP "${srv.name}".`);
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            } finally {
              setMcpBusyKey(null);
            }
          };

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                Quản lý tập trung MCP Servers của <strong>Agy</strong> (<code>~/.gemini/config/mcp_config.json</code>),{' '}
                <strong>Claude</strong> (<code>~/.claude.json</code>) và <strong>Codex</strong> (<code>~/.codex/config.toml</code>).
                Mọi chỉnh sửa đều tự sao lưu <code>.bak</code> và giữ nguyên secret thật.
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 180 }}
                  value={mcpSearch}
                  onChange={(e) => setMcpSearch(e.target.value)}
                  placeholder="Tìm MCP theo tên, lệnh hoặc URL..."
                />
                {(['all', 'agy', 'claude', 'codex'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`btn btn-icon-mini ${mcpFilter === f ? 'btn-primary' : ''}`}
                    style={{ height: 30, padding: '0 10px', fontSize: 11.5 }}
                    onClick={() => setMcpFilter(f)}
                  >
                    {f === 'all' ? `Tất cả (${mcpServers.length})` : f.toUpperCase()}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  style={{ height: 30, padding: '0 10px', fontSize: 11.5 }}
                  disabled={mcpLoading}
                  onClick={reloadMcpServers}
                >
                  <RefreshIcon size={12} />
                  <span>{mcpLoading ? 'Đang quét...' : 'Làm mới'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-icon-mini"
                  style={{ height: 30, padding: '0 10px', fontSize: 11.5 }}
                  onClick={openNewMcp}
                >
                  <span>+ Thêm MCP</span>
                </button>
              </div>

              {mcpShowForm && (
                <div className="summary-cell" style={{ padding: 12, gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className={`btn btn-icon-mini ${mcpFormMode === 'form' ? 'btn-primary' : ''}`}
                        onClick={() => setMcpFormMode('form')}
                      >
                        Nhập theo Form
                      </button>
                      <button
                        type="button"
                        className={`btn btn-icon-mini ${mcpFormMode === 'json' ? 'btn-primary' : ''}`}
                        onClick={() => setMcpFormMode('json')}
                      >
                        Dán JSON (mcpServers)
                      </button>
                    </div>
                    <button type="button" className="btn btn-icon-mini" onClick={() => setMcpShowForm(false)}>
                      <XIcon size={12} />
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 12 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Áp dụng cho CLI:</span>
                    {MCP_SCOPES.map((s) => {
                      const checked = mcpScopes.includes(s.key);
                      return (
                        <label key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setMcpScopes((prev) =>
                                checked ? prev.filter((k) => k !== s.key) : [...prev, s.key]
                              )
                            }
                          />
                          <span>{s.label}</span>
                        </label>
                      );
                    })}
                  </div>

                  {mcpFormMode === 'json' ? (
                    <textarea
                      className="input"
                      rows={6}
                      style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                      value={mcpJsonText}
                      onChange={(e) => setMcpJsonText(e.target.value)}
                      placeholder={'{\n  "mcpServers": {\n    "my-mcp": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"] }\n  }\n}'}
                    />
                  ) : (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: 8 }}>
                        <input
                          className="input"
                          value={mcpName}
                          onChange={(e) => setMcpName(e.target.value)}
                          placeholder="Tên MCP (vd: figma, chrome_devtools)"
                        />
                        <select
                          className="input"
                          value={mcpTransport}
                          onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                        >
                          <option value="stdio">stdio</option>
                          <option value="http">http</option>
                          <option value="sse">sse</option>
                        </select>
                      </div>
                      {mcpTransport === 'stdio' ? (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8 }}>
                          <input
                            className="input"
                            value={mcpCommand}
                            onChange={(e) => setMcpCommand(e.target.value)}
                            placeholder="Command (vd: npx, node, uvx)"
                          />
                          <input
                            className="input"
                            value={mcpArgsText}
                            onChange={(e) => setMcpArgsText(e.target.value)}
                            placeholder="Args cách nhau bởi khoảng trắng (vd: -y @pkg/mcp)"
                          />
                        </div>
                      ) : (
                        <input
                          className="input"
                          value={mcpUrl}
                          onChange={(e) => setMcpUrl(e.target.value)}
                          placeholder="URL (vd: http://127.0.0.1:3845/mcp)"
                        />
                      )}
                      <textarea
                        className="input"
                        rows={3}
                        style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                        value={mcpEnvText}
                        onChange={(e) => setMcpEnvText(e.target.value)}
                        placeholder="Biến môi trường ENV (mỗi dòng KEY=VALUE; giữ nguyên •••• để không ghi đè secret cũ)"
                      />
                    </>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button type="button" className="btn" onClick={() => setMcpShowForm(false)}>
                      Hủy
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={mcpSaving || mcpScopes.length === 0}
                      onClick={() => void handleSaveMcp()}
                    >
                      {mcpSaving ? 'Đang lưu...' : 'Lưu MCP'}
                    </button>
                  </div>
                </div>
              )}

              <div style={{ maxHeight: 360, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {mcpLoading && mcpServers.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', padding: 12 }}>Đang quét cấu hình MCP...</div>
                ) : filtered.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', padding: 12 }}>Không tìm thấy MCP nào phù hợp.</div>
                ) : (
                  filtered.map((srv) => (
                    <div
                      key={srv.name}
                      className="summary-cell"
                      style={{ padding: '9px 11px', gap: 6 }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <strong style={{ fontSize: 12.5, color: 'var(--text-main)' }}>{srv.name}</strong>
                          <span
                            style={{
                              fontSize: 10,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'var(--bg-surface)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-muted)',
                              textTransform: 'uppercase',
                            }}
                          >
                            {srv.transport}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                          {MCP_SCOPES.map((s) => {
                            const st = srv.scopes[s.key];
                            const active = Boolean(st?.installed && st?.enabled);
                            const busy = mcpBusyKey === `${srv.name}:${s.key}`;
                            return (
                              <button
                                key={s.key}
                                type="button"
                                className={`btn btn-icon-mini ${active ? 'btn-primary' : ''}`}
                                style={{
                                  height: 24,
                                  padding: '0 7px',
                                  fontSize: 11,
                                  opacity: st?.installed ? (active ? 1 : 0.65) : 0.45,
                                }}
                                disabled={busy}
                                title={
                                  active
                                    ? `Đang bật trên ${s.label} — Bấm để tắt`
                                    : st?.installed
                                      ? `Đang tắt trên ${s.label} — Bấm để bật lại`
                                      : `Chưa cài trên ${s.label} — Bấm để cài & bật`
                                }
                                onClick={() => void handleToggleMcpScope(srv, s.key)}
                              >
                                {busy ? '...' : s.label}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                            disabled={mcpBusyKey === `sync:${srv.name}`}
                            title="Đồng bộ sang tất cả CLI (Agy, Claude, Codex)"
                            onClick={() => void handleSyncAllMcp(srv)}
                          >
                            Sync All
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                            disabled={mcpBusyKey === `test:${srv.name}`}
                            title="Kiểm tra binary/URL của MCP"
                            onClick={() => void handleTestMcp(srv)}
                          >
                            Test
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                            onClick={() => openEditMcp(srv)}
                          >
                            Sửa
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            style={{ height: 24, padding: '0 6px', color: '#fca5a5' }}
                            disabled={mcpBusyKey === `del:${srv.name}`}
                            title="Xóa MCP khỏi tất cả CLI"
                            onClick={() => void handleDeleteMcp(srv)}
                          >
                            <TrashIcon size={12} />
                          </button>
                        </div>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--text-dim)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={
                          srv.transport === 'stdio'
                            ? `${srv.command || ''} ${(srv.args || []).join(' ')}`
                            : srv.url || ''
                        }
                      >
                        {srv.transport === 'stdio'
                          ? `${srv.command || ''} ${(srv.args || []).join(' ')}`.trim()
                          : srv.url || ''}
                      </div>
                      {Object.keys(srv.envMasked || {}).length > 0 && (
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                          ENV: {Object.entries(srv.envMasked).map(([k, v]) => `${k}=${v}`).join(' · ')}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="modal-actions">
                <button className="btn" onClick={onClose}>Đóng</button>
              </div>
            </div>
          );
        })()}

        {tab === 'sync' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Đồng bộ toàn bộ <strong>Skills</strong> (<code>~/.agents</code>, <code>~/.gemini</code>, <code>~/.claude</code>, <code>~/.codex</code>) và cấu hình <strong>MCP</strong> giữa máy công ty &amp; máy nhà qua một <strong>GitHub Private Repo</strong> riêng.
            </div>

            {syncStatus && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                <div className="summary-cell" style={{ padding: '8px 10px' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Skills trên máy</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>
                    {syncStatus.localSkillsCount}
                  </div>
                </div>
                <div className="summary-cell" style={{ padding: '8px 10px' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>File MCP trên máy</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: '#38bdf8', fontVariantNumeric: 'tabular-nums' }}>
                    {syncStatus.localMcpFilesCount}
                  </div>
                </div>
                <div className="summary-cell" style={{ padding: '8px 10px' }}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Skills trong Vault</div>
                  <div style={{ fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                    {syncStatus.vaultSkillsCount}
                  </div>
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>GitHub Private Repo URL (HTTPS hoặc SSH)</span>
                <input
                  type="text"
                  className="input"
                  placeholder="https://github.com/username/aicli-sync-vault.git"
                  value={syncRepoUrl}
                  onChange={(e) => setSyncRepoUrl(e.target.value)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span style={{ color: 'var(--text-muted)' }}>Nhánh (Branch)</span>
                <input
                  type="text"
                  className="input"
                  placeholder="main"
                  value={syncBranch}
                  onChange={(e) => setSyncBranch(e.target.value)}
                />
              </label>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>Bảo vệ API Key / Token trong MCP</span>
              <select
                className="input"
                value={syncSecretMode}
                onChange={(e) => setSyncSecretMode(e.target.value === 'include' ? 'include' : 'mask')}
              >
                <option value="mask">Ẩn secret thành {'${KEY}'} khi đẩy (an toàn, giữ nguyên key có sẵn trên từng máy khi kéo)</option>
                <option value="include">Đồng bộ cả API Key / Token (chỉ dùng cho Repo Private của riêng bạn)</option>
              </select>
            </label>

            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={syncIncludeSkills}
                  onChange={(e) => setSyncIncludeSkills(e.target.checked)}
                  style={{ accentColor: '#047857' }}
                />
                <span>Đồng bộ Skills</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={syncIncludeMcp}
                  onChange={(e) => setSyncIncludeMcp(e.target.checked)}
                  style={{ accentColor: '#047857' }}
                />
                <span>Đồng bộ MCP Servers (Agy, Claude, Codex)</span>
              </label>
            </div>

            {syncStatus?.config && (syncStatus.config.lastPushAt || syncStatus.config.lastPullAt) && (
              <div style={{ fontSize: 11, color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums', display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                {syncStatus.config.lastPullAt && (
                  <span>Kéo gần nhất: {new Date(syncStatus.config.lastPullAt).toLocaleString('vi-VN')}</span>
                )}
                {syncStatus.config.lastPushAt && (
                  <span>Đẩy gần nhất: {new Date(syncStatus.config.lastPushAt).toLocaleString('vi-VN')}</span>
                )}
                {syncStatus.config.lastHost && <span>Máy: {syncStatus.config.lastHost}</span>}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={syncBusy || !syncRepoUrl.trim()}
                onClick={async () => {
                  setSyncBusy(true);
                  setErr(null);
                  setMsg(null);
                  try {
                    await api.saveSyncConfig({
                      repoUrl: syncRepoUrl,
                      branch: syncBranch,
                      secretMode: syncSecretMode,
                      includeSkills: syncIncludeSkills,
                      includeMcp: syncIncludeMcp,
                    });
                    const res = await api.pullSyncVault();
                    setSyncStatus(res.status);
                    setMsg(res.message);
                    setSkillsLoaded(false);
                    setMcpLoaded(false);
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setSyncBusy(false);
                  }
                }}
              >
                {syncBusy ? 'Đang xử lý...' : 'Kéo về máy (Pull)'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={syncBusy || !syncRepoUrl.trim()}
                onClick={async () => {
                  setSyncBusy(true);
                  setErr(null);
                  setMsg(null);
                  try {
                    await api.saveSyncConfig({
                      repoUrl: syncRepoUrl,
                      branch: syncBranch,
                      secretMode: syncSecretMode,
                      includeSkills: syncIncludeSkills,
                      includeMcp: syncIncludeMcp,
                    });
                    const res = await api.pushSyncVault();
                    setSyncStatus(res.status);
                    setMsg(res.message);
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setSyncBusy(false);
                  }
                }}
              >
                {syncBusy ? 'Đang xử lý...' : 'Đẩy lên GitHub (Push)'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={syncBusy}
                onClick={async () => {
                  setSyncBusy(true);
                  setErr(null);
                  setMsg(null);
                  try {
                    const st = await api.saveSyncConfig({
                      repoUrl: syncRepoUrl,
                      branch: syncBranch,
                      secretMode: syncSecretMode,
                      includeSkills: syncIncludeSkills,
                      includeMcp: syncIncludeMcp,
                    });
                    setSyncStatus(st);
                    setMsg('Đã lưu cấu hình Cloud Sync.');
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setSyncBusy(false);
                  }
                }}
              >
                Lưu cấu hình
              </button>
            </div>

            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Đóng</button>
            </div>
          </div>
        )}
      </div>

      {skillPreview && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Skill ${skillPreview.id}`}
          style={{ zIndex: 75 }}
          onClick={() => setSkillPreview(null)}
        >
          <div
            className="modal-card"
            style={{ maxWidth: 780, maxHeight: '86vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <h3 className="modal-title">
                <FileTextIcon size={15} />
                <span>{skillPreview.id} / SKILL.md</span>
              </h3>
              <button type="button" className="btn btn-icon-mini" onClick={() => setSkillPreview(null)} aria-label="Đóng">
                <XIcon size={13} />
              </button>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}>
              {skillPreview.sourcePath}
            </div>
            <div style={{ fontFamily: 'var(--font-sans)', fontSize: 13.5, lineHeight: 1.65 }}>
              <MarkdownPreview content={skillPreview.content} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
