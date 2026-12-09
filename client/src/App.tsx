import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CliId, PermissionMode, ReasoningEffort, SessionState } from '@aiclistudio/shared';
import { ApiError, api, initSessionToken, type AgyAccountStatus, type AgyConversationItem, type AgyModelItem, type CheckpointStatus, type CliStatusResponse, type SessionInfo, type TelegramBridgeStatus } from './api';
import { CommandPaletteModal, type PaletteCommand } from './components/CommandPaletteModal';
import { ConfirmModal } from './components/ConfirmModal';
import { CliSettingsModal } from './components/CliSettingsModal';
import { CheckpointTimelineModal } from './components/CheckpointTimelineModal';
import { GitManagerModal } from './components/GitManagerModal';
import { TelegramBridgeModal } from './components/TelegramBridgeModal';
import {
  CpuIcon,
  FileTextIcon,
  FolderIcon,
  PaletteIcon,
  PlayIcon,
  PowerIcon,
  RefreshIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  ShieldIcon,
  SquareIcon,
  TerminalIcon,
  UndoIcon,
  ZapIcon,
} from './components/Icons';
import { PillSelect, type PillOption } from './components/PillSelect';
import { LogsModal } from './components/LogsModal';
import { SharedContextModal } from './components/SharedContextModal';
import { SmartPromptComposer } from './components/SmartPromptComposer';
import { SplitResizer } from './components/SplitResizer';
import { StructuredLogPanel } from './components/StructuredLogPanel';
import { TerminalSettingsModal } from './components/TerminalSettingsModal';
import { WorkspacePickerModal } from './components/WorkspacePickerModal';
import { TerminalView } from './terminal/TerminalView';
import {
  loadTerminalAppearance,
  saveTerminalAppearance,
  type TerminalAppearance,
} from './terminal/terminalSettings';
import {
  createEmptyTab,
  restoreTabsState,
  saveTabsState,
  type WorkspaceTab,
} from './types/workspaceTabs';
import { appendStructuredChunk, type StructuredLogCard } from './utils/structuredLogParser';

const CodeWorkspaceDrawer = lazy(() => import('./components/CodeWorkspaceDrawer'));

const IDE_WIDTH_PCT_KEY = 'aiclistudio:ide-width-pct';
const IDE_SIDE_KEY = 'aiclistudio:ide-side';
const IDE_TREE_ONLY_KEY = 'aiclistudio:ide-tree-only';
const IDE_TREE_ONLY_WIDTH_KEY = 'aiclistudio:ide-tree-only-width';
const DEFAULT_IDE_WIDTH_PCT = 48;
const DEFAULT_TREE_ONLY_WIDTH_PX = 250;

function loadIdeWidthPct(): number {
  try {
    const v = Number(localStorage.getItem(IDE_WIDTH_PCT_KEY));
    if (Number.isFinite(v) && v >= 22 && v <= 75) return v;
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_IDE_WIDTH_PCT;
}

function loadIdeSide(): 'left' | 'right' {
  try {
    return localStorage.getItem(IDE_SIDE_KEY) === 'left' ? 'left' : 'right';
  } catch {
    return 'right';
  }
}

function loadIdeTreeOnly(): boolean {
  try {
    return localStorage.getItem(IDE_TREE_ONLY_KEY) === '1';
  } catch {
    return false;
  }
}

function loadIdeTreeOnlyWidth(): number {
  try {
    const v = Number(localStorage.getItem(IDE_TREE_ONLY_WIDTH_KEY));
    if (Number.isFinite(v) && v >= 170 && v <= 480) return v;
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_TREE_ONLY_WIDTH_PX;
}

const CLI_LABELS: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude',
  agy: 'Agy',
};

const PERMISSION_OPTIONS: PillOption<PermissionMode>[] = [
  {
    value: 'default',
    label: 'Default',
    description: 'Giữ nguyên prompt hỏi xác nhận quyền gốc của CLI.',
  },
  {
    value: 'full-access',
    label: 'Full Access',
    description: 'Tự động bỏ qua hỏi quyền khi chạy lệnh/sửa file.',
  },
];

const EFFORT_OPTIONS: PillOption<ReasoningEffort>[] = [
  { value: 'default', label: 'Mặc định', description: 'Dùng mức mặc định của CLI.' },
  { value: 'low', label: 'Low', description: 'Phản hồi nhanh nhất, suy luận ngắn gọn.' },
  { value: 'medium', label: 'Medium', description: 'Cân bằng giữa tốc độ và độ sâu phân tích.' },
  { value: 'high', label: 'High', description: 'Suy luận kỹ cho bài toán phức tạp.' },
  { value: 'xhigh', label: 'XHigh', description: 'Mức suy luận tối đa (chậm hơn).' },
];

export function App() {
  const [tokenReady, setTokenReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [cliStatus, setCliStatus] = useState<CliStatusResponse | null>(null);
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>([]);
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => [
    createEmptyTab((localStorage.getItem('aicli_selected_cli') as CliId) || 'codex', ''),
  ]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [splitTabId, setSplitTabId] = useState<string | null>(null);
  const [codeDrawerTabRequest, setCodeDrawerTabRequest] = useState<{ tab: 'files' | 'git'; tick: number }>({
    tab: 'files',
    tick: 0,
  });
  const tabsInitializedRef = useRef(false);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const selectedCli = activeTab.cli;
  const workspacePath = activeTab.workspacePath;
  const session = activeTab.session;
  const sessionState = activeTab.sessionState;
  const dims = activeTab.dims;
  const reconnectKey = activeTab.reconnectKey;
  const takenOver = activeTab.takenOver;
  const viewMode = activeTab.viewMode;
  const structuredCards = activeTab.structuredCards;
  const agyConversationId = activeTab.agyConversationId;

  const updateTab = useCallback(
    (tabId: string, updater: Partial<WorkspaceTab> | ((prev: WorkspaceTab) => WorkspaceTab)) => {
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          return typeof updater === 'function' ? updater(t) : { ...t, ...updater };
        })
      );
    },
    []
  );

  const setSelectedCli = useCallback(
    (cli: CliId) => updateTab(activeTab.id, { cli }),
    [activeTab.id, updateTab]
  );
  const setWorkspacePath = useCallback(
    (nextPath: string) => updateTab(activeTab.id, { workspacePath: nextPath }),
    [activeTab.id, updateTab]
  );
  const setSession = useCallback(
    (nextSession: SessionInfo | null) => updateTab(activeTab.id, { session: nextSession }),
    [activeTab.id, updateTab]
  );
  const setSessionState = useCallback(
    (nextState: SessionState | null) => updateTab(activeTab.id, { sessionState: nextState }),
    [activeTab.id, updateTab]
  );
  const setDims = useCallback(
    (nextDims: { cols: number; rows: number } | null) => updateTab(activeTab.id, { dims: nextDims }),
    [activeTab.id, updateTab]
  );
  const setReconnectKey = useCallback(
    (updater: number | ((k: number) => number)) =>
      updateTab(activeTab.id, (prev) => ({
        ...prev,
        reconnectKey: typeof updater === 'function' ? updater(prev.reconnectKey) : updater,
      })),
    [activeTab.id, updateTab]
  );
  const setTakenOver = useCallback(
    (nextTakenOver: boolean) => updateTab(activeTab.id, { takenOver: nextTakenOver }),
    [activeTab.id, updateTab]
  );
  const setViewMode = useCallback(
    (updater: 'terminal' | 'structured' | ((m: 'terminal' | 'structured') => 'terminal' | 'structured')) =>
      updateTab(activeTab.id, (prev) => ({
        ...prev,
        viewMode: typeof updater === 'function' ? updater(prev.viewMode) : updater,
      })),
    [activeTab.id, updateTab]
  );
  const setStructuredCards = useCallback(
    (updater: StructuredLogCard[] | ((prev: StructuredLogCard[]) => StructuredLogCard[])) =>
      updateTab(activeTab.id, (prev) => ({
        ...prev,
        structuredCards: typeof updater === 'function' ? updater(prev.structuredCards) : updater,
      })),
    [activeTab.id, updateTab]
  );
  const setAgyConversationId = useCallback(
    (updater: string | ((prev: string) => string)) =>
      updateTab(activeTab.id, (prev) => ({
        ...prev,
        agyConversationId: typeof updater === 'function' ? updater(prev.agyConversationId) : updater,
      })),
    [activeTab.id, updateTab]
  );

  const [restarting, setRestarting] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    'kill' | 'shutdown' | 'full-access' | 'undo' | 'stale-handoff' | 'stale-agy-direct' | null
  >(null);
  const staleHandoffModeRef = useRef<'start' | 'restart'>('start');
  const [undoPreviewStatus, setUndoPreviewStatus] = useState<CheckpointStatus | null>(null);
  const [checkpointRefreshKey, setCheckpointRefreshKey] = useState(0);
  const [serverStopped, setServerStopped] = useState(false);
  const [showAppearance, setShowAppearance] = useState(false);
  const [showCliSettings, setShowCliSettings] = useState(false);
  const [cliSettingsTab, setCliSettingsTab] = useState<'claude' | 'codex' | 'agy' | 'custom'>('claude');
  const [showSharedContext, setShowSharedContext] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  const [showGitManager, setShowGitManager] = useState(false);
  const [showCodePane, setShowCodePane] = useState(false);
  const [ideWidthPct, setIdeWidthPct] = useState<number>(loadIdeWidthPct);
  const [ideSide, setIdeSide] = useState<'left' | 'right'>(loadIdeSide);
  const [ideTreeOnly, setIdeTreeOnly] = useState<boolean>(loadIdeTreeOnly);
  const [ideTreeOnlyWidthPx, setIdeTreeOnlyWidthPx] = useState<number>(loadIdeTreeOnlyWidth);
  const workspaceSplitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(IDE_TREE_ONLY_KEY, ideTreeOnly ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [ideTreeOnly]);

  useEffect(() => {
    try {
      localStorage.setItem(IDE_TREE_ONLY_WIDTH_KEY, String(Math.round(ideTreeOnlyWidthPx)));
    } catch {
      // Ignore storage errors
    }
  }, [ideTreeOnlyWidthPx]);

  useEffect(() => {
    try {
      localStorage.setItem(IDE_WIDTH_PCT_KEY, String(Number(ideWidthPct.toFixed(2))));
    } catch {
      // Ignore storage errors
    }
  }, [ideWidthPct]);

  useEffect(() => {
    try {
      localStorage.setItem(IDE_SIDE_KEY, ideSide);
    } catch {
      // Ignore storage errors
    }
  }, [ideSide]);
  const structuredIdRef = useRef(1);
  const pendingStructuredRef = useRef<string[]>([]);
  const pendingStructuredByTabRef = useRef<Map<string, string[]>>(new Map());
  const terminalReadersByTabRef = useRef<Map<string, () => string>>(new Map());
  const structuredFlushTimerRef = useRef<number | null>(null);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const activeTabIdRef = useRef(activeTab.id);
  activeTabIdRef.current = activeTab.id;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [telegramStatus, setTelegramStatus] = useState<TelegramBridgeStatus | null>(null);
  const [showTelegramModal, setShowTelegramModal] = useState(false);
  const [showLogsModal, setShowLogsModal] = useState(false);
  const [appearance, setAppearance] = useState<TerminalAppearance>(() => loadTerminalAppearance());
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    () => (localStorage.getItem('aicli_perm_mode') as PermissionMode) || 'default'
  );
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    () => (localStorage.getItem('aicli_reasoning_effort') as ReasoningEffort) || 'default'
  );
  const [agyModel, setAgyModel] = useState<string>(() => localStorage.getItem('aicli_agy_model') || '');
  const [agyModels, setAgyModels] = useState<AgyModelItem[]>([]);
  const [agyAccount, setAgyAccount] = useState<AgyAccountStatus | null>(null);
  const lastAgyRefreshRef = useRef<number>(0);
  const [agyConversations, setAgyConversations] = useState<AgyConversationItem[]>([]);
  const [filterConvByWorkspace, setFilterConvByWorkspace] = useState(true);
  const [cliModels, setCliModels] = useState<{ codex: string; claude: string }>({ codex: '', claude: '' });

  const refreshCliModels = useCallback(() => {
    api
      .getCliSettings()
      .then((s) => {
        setCliModels({
          codex: s.codex.model || '',
          claude: s.claude.model || '',
        });
      })
      .catch(() => {});
  }, []);

  const terminalSendersByTabRef = useRef<Map<string, (text: string) => void>>(new Map());
  const terminalSenderRef = useMemo(
    () => ({
      get current(): ((text: string) => void) | null {
        return terminalSendersByTabRef.current.get(activeTabIdRef.current) ?? null;
      },
    }),
    []
  );
  const pendingHandoffPromptRef = useRef<string | null>(null);

  useEffect(() => {
    const tok = initSessionToken();
    if (!tok) {
      setAuthError('Thiếu Session Token. Vui lòng mở lại URL đầy đủ (/#token=...) được in trong console server.');
      return;
    }
    setTokenReady(true);

    Promise.all([api.getConfig(), api.getCliStatus(), api.listSessions()])
      .then(([cfg, status, sessRes]) => {
        setRecentWorkspaces(cfg.recentWorkspaces);
        if (cfg.recentWorkspaces[0]) setWorkspacePath(cfg.recentWorkspaces[0]);
        if (cfg.defaultCli) {
          setSelectedCli(cfg.defaultCli);
          localStorage.setItem('aicli_selected_cli', cfg.defaultCli);
        }
        if (cfg.defaultPermissionMode) {
          setPermissionMode(cfg.defaultPermissionMode);
          localStorage.setItem('aicli_perm_mode', cfg.defaultPermissionMode);
        }
        if (cfg.defaultReasoningEffort) {
          setReasoningEffort(cfg.defaultReasoningEffort);
          localStorage.setItem('aicli_reasoning_effort', cfg.defaultReasoningEffort);
        }
        if (cfg.defaultAgyModel !== undefined) {
          setAgyModel(cfg.defaultAgyModel);
          localStorage.setItem('aicli_agy_model', cfg.defaultAgyModel);
        }
        setCliStatus(status);
        refreshCliModels();
    api.getTelegramStatus().then(setTelegramStatus).catch(() => {});
        if (status.agy?.available) {
          api.getAgyAccount().then(setAgyAccount).catch(() => {});
          api.listAgyModels().then((r) => setAgyModels(r.models)).catch(() => {});
        }
        const restored = restoreTabsState(
          sessRes.sessions,
          cfg.defaultCli || (localStorage.getItem('aicli_selected_cli') as CliId) || 'codex',
          cfg.recentWorkspaces[0] || ''
        );
        setTabs(restored.tabs);
        setActiveTabId(restored.activeTabId);
        setSplitTabId(restored.splitTabId);
        tabsInitializedRef.current = true;
      })
      .catch((err) => {
        setAuthError(
          err.message === 'UNAUTHORIZED_TOKEN'
            ? 'Token đã hết hạn (server có thể đã khởi động lại). Vui lòng mở lại URL mới từ console.'
            : String(err.message)
        );
      });
  }, []);

  useEffect(() => {
    if (!tabsInitializedRef.current) return;
    saveTabsState(tabs, activeTabId, splitTabId);
  }, [tabs, activeTabId, splitTabId]);

  const handleNewTab = useCallback(() => {
    const newTab = createEmptyTab(activeTab.cli, activeTab.workspacePath);
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, [activeTab.cli, activeTab.workspacePath]);

  const handleCloseTab = useCallback(
    async (tabId: string) => {
      const target = tabs.find((t) => t.id === tabId);
      if (target?.session && target.sessionState !== 'exited') {
        await api.killSession(target.session.sessionId).catch(() => {});
      }
      pendingStructuredByTabRef.current.delete(tabId);
      terminalSendersByTabRef.current.delete(tabId);

      setTabs((prev) => {
        const remaining = prev.filter((t) => t.id !== tabId);
        if (remaining.length === 0) {
          const fresh = createEmptyTab(activeTab.cli, activeTab.workspacePath);
          setActiveTabId(fresh.id);
          setSplitTabId(null);
          return [fresh];
        }
        if (activeTabId === tabId) {
          setActiveTabId(remaining[0].id);
        }
        if (splitTabId === tabId) {
          setSplitTabId(null);
        }
        return remaining;
      });
    },
    [tabs, activeTab.cli, activeTab.workspacePath, activeTabId, splitTabId]
  );

  const handleToggleSplit = useCallback(() => {
    if (splitTabId) {
      setSplitTabId(null);
      return;
    }
    const other = tabs.find((t) => t.id !== activeTab.id);
    if (other) {
      setSplitTabId(other.id);
    } else {
      const second = createEmptyTab(activeTab.cli, activeTab.workspacePath);
      setTabs((prev) => [...prev, second]);
      setSplitTabId(second.id);
    }
  }, [splitTabId, tabs, activeTab.id, activeTab.cli, activeTab.workspacePath]);

  useEffect(() => {
    if (!tokenReady || !workspacePath) {
      setGitBranch(null);
      return;
    }
    let cancelled = false;
    api
      .getGitBranch(workspacePath)
      .then((res) => {
        if (!cancelled) setGitBranch(res.branch);
      })
      .catch(() => {
        if (!cancelled) setGitBranch(null);
      });
    return () => {
      cancelled = true;
    };
  }, [tokenReady, workspacePath, session?.sessionId]);

  useEffect(() => {
    if (!tokenReady || selectedCli !== 'agy' || !cliStatus?.agy?.available) return;
    let cancelled = false;
    let staleFollowupTimer: number | null = null;
    const now = Date.now();
    if (!(sessionState === 'exited' && now - lastAgyRefreshRef.current < 120_000)) {
      api
        .getAgyAccount(false)
        .then((acc) => {
          if (cancelled) return;
          lastAgyRefreshRef.current = Date.now();
          setAgyAccount(acc);
          if (acc.fromCache) {
            staleFollowupTimer = window.setTimeout(() => {
              if (cancelled) return;
              api
                .getAgyAccount(false)
                .then((fresh) => {
                  if (!cancelled) {
                    lastAgyRefreshRef.current = Date.now();
                    setAgyAccount(fresh);
                  }
                })
                .catch(() => {});
            }, 3500);
          }
        })
        .catch(() => {});
    }

    const pollId = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      api
        .getAgyAccount(false)
        .then((acc) => {
          if (!cancelled) {
            lastAgyRefreshRef.current = Date.now();
            setAgyAccount(acc);
          }
        })
        .catch(() => {});
    }, 90_000);

    return () => {
      cancelled = true;
      if (staleFollowupTimer !== null) window.clearTimeout(staleFollowupTimer);
      window.clearInterval(pollId);
    };
  }, [tokenReady, selectedCli, cliStatus?.agy?.available, session?.sessionId, sessionState]);

  const activeCliInfo = cliStatus?.[selectedCli] ?? null;

  const getCliLabel = (id: CliId) => CLI_LABELS[id] || cliStatus?.[id]?.name || id;
  const registeredCliIds: CliId[] = cliStatus
    ? Array.from(new Set(['codex', 'claude', 'agy', ...Object.keys(cliStatus)]))
    : ['codex', 'claude', 'agy'];

  const cliOptions: PillOption<CliId>[] = registeredCliIds.map((id) => {
    const st = cliStatus?.[id];
    return {
      value: id,
      label: getCliLabel(id),
      description: st ? (st.available ? st.version || 'Sẵn sàng' : `Chưa cài đặt (${st.error ?? 'Missing'})`) : 'Đang kiểm tra...',
    };
  });

  const handleCliChange = async (next: CliId) => {
    const wasActive = Boolean(session && sessionState !== 'exited');
    const changed = next !== selectedCli;
    setSelectedCli(next);
    localStorage.setItem('aicli_selected_cli', next);
    await api.savePreferences({ cli: next }).catch(() => {});
    if (wasActive && changed) {
      void handleRestart(undefined, false, next);
    }
  };

  const handleStart = async (skipHandoff = false) => {
    if (!workspacePath) {
      setShowPicker(true);
      return;
    }
    setBannerMsg(null);
    const activeConv = skipHandoff ? '' : agyConversationId;

    if (activeConv && selectedCli !== 'agy') {
      try {
        setInfoMsg('Đang trích xuất ngữ cảnh conversation Antigravity sang .agents/context_handoff.md...');
        await api.prepareAgyHandoff(activeConv, workspacePath);
        pendingHandoffPromptRef.current =
          'Hãy đọc kỹ file .agents/context_handoff.md trong workspace và tóm tắt ngắn gọn bước tiếp theo để tiếp tục công việc.';
        setInfoMsg(null);
      } catch (err) {
        pendingHandoffPromptRef.current = null;
        setInfoMsg(null);
        if (err instanceof ApiError && err.code === 'AGY_CONVERSATION_NOT_FOUND') {
          staleHandoffModeRef.current = 'start';
          refreshAgyConversations();
          setConfirmAction('stale-handoff');
          return;
        }
        setBannerMsg(`Lỗi trích xuất Handoff: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }

    setTakenOver(false);
    setStructuredCards([]);
    pendingStructuredRef.current = [];
    try {
      const res = await api.createSession(selectedCli, workspacePath, 100, 30, {
        permissionMode,
        reasoningEffort,
        conversationId: selectedCli === 'agy' && activeConv ? activeConv : undefined,
      });
      setSession(res.session);
      setSessionState(res.session.state);
    } catch (err) {
      pendingHandoffPromptRef.current = null;
      setInfoMsg(null);
      setBannerMsg(`Không thể khởi tạo phiên PTY: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePermissionChange = async (next: PermissionMode) => {
    if (next === 'full-access' && permissionMode !== 'full-access') {
      setConfirmAction('full-access');
      return;
    }
    setPermissionMode(next);
    localStorage.setItem('aicli_perm_mode', next);
    await api.savePreferences({ permissionMode: next }).catch((err) => {
      setBannerMsg(`Lưu cấu hình thất bại: ${err.message}`);
    });
  };

  const handleConfirmFullAccess = async () => {
    setConfirmAction(null);
    setPermissionMode('full-access');
    localStorage.setItem('aicli_perm_mode', 'full-access');
    await api.savePreferences({ permissionMode: 'full-access' }).catch((err) => {
      setBannerMsg(`Lưu cấu hình thất bại: ${err.message}`);
    });
  };

  const handleEffortChange = async (next: ReasoningEffort) => {
    setReasoningEffort(next);
    localStorage.setItem('aicli_reasoning_effort', next);
    await api.savePreferences({ reasoningEffort: next }).catch((err) => {
      setBannerMsg(`Lưu cấu hình thất bại: ${err.message}`);
    });
  };

  const handleAgyModelChange = async (next: string) => {
    const wasActive = Boolean(session && sessionState !== 'exited');
    const changed = next !== agyModel;
    setAgyModel(next);
    localStorage.setItem('aicli_agy_model', next);
    await api.savePreferences({ agyModel: next }).catch(() => {});
    if (wasActive && changed && selectedCli === 'agy') {
      void handleRestart(undefined, false, 'agy');
    }
  };

  const handleConfirmKill = async () => {
    setConfirmAction(null);
    if (!session) return;
    try {
      await api.killSession(session.sessionId);
      setSession(null);
      setSessionState(null);
      setDims(null);
    } catch (err) {
      setBannerMsg(`Lỗi khi đóng phiên: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRestart = async (overrideConversationId?: string, skipHandoff = false, overrideCli?: CliId) => {
    if (restarting) return;
    if (!workspacePath) {
      setShowPicker(true);
      return;
    }
    const targetCli = overrideCli ?? selectedCli;
    const targetConv = skipHandoff
      ? ''
      : overrideConversationId !== undefined
        ? overrideConversationId
        : agyConversationId;
    setRestarting(true);
    setBannerMsg(null);

    if (targetConv && targetCli !== 'agy') {
      try {
        setInfoMsg('Đang trích xuất ngữ cảnh conversation Antigravity sang .agents/context_handoff.md...');
        await api.prepareAgyHandoff(targetConv, workspacePath);
        pendingHandoffPromptRef.current =
          'Hãy đọc kỹ file .agents/context_handoff.md trong workspace và tóm tắt ngắn gọn bước tiếp theo để tiếp tục công việc.';
        setInfoMsg(null);
      } catch (err) {
        pendingHandoffPromptRef.current = null;
        setInfoMsg(null);
        setRestarting(false);
        if (err instanceof ApiError && err.code === 'AGY_CONVERSATION_NOT_FOUND') {
          staleHandoffModeRef.current = 'restart';
          refreshAgyConversations();
          setConfirmAction('stale-handoff');
          return;
        }
        setBannerMsg(`Lỗi trích xuất Handoff (phiên hiện tại vẫn được giữ nguyên): ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }

    try {
      setTakenOver(false);
      setStructuredCards([]);
      pendingStructuredRef.current = [];
      if (session) {
        await api.killSession(session.sessionId).catch(() => {});
        setSession(null);
        setSessionState(null);
        setDims(null);
      }
      const res = await api.createSession(targetCli, workspacePath, 100, 30, {
        permissionMode,
        reasoningEffort,
        conversationId: targetCli === 'agy' && targetConv ? targetConv : undefined,
      });
      setSession(res.session);
      setSessionState(res.session.state);
    } catch (err) {
      pendingHandoffPromptRef.current = null;
      setInfoMsg(null);
      setBannerMsg(`Không thể khởi động lại phiên PTY: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRestarting(false);
    }
  };

  const handleAgyConversationChange = (nextConvId: string) => {
    setAgyConversationId(nextConvId);
    if (isSessionActive) {
      void handleRestart(nextConvId);
    }
  };

  useEffect(() => {
    if (sessionState !== 'running' || !session?.sessionId || !pendingHandoffPromptRef.current) return;
    const promptToSend = pendingHandoffPromptRef.current;
    const timer = window.setTimeout(() => {
      if (terminalSenderRef.current && pendingHandoffPromptRef.current === promptToSend) {
        pendingHandoffPromptRef.current = null;
        terminalSenderRef.current(promptToSend);
      }
    }, 950);
    return () => window.clearTimeout(timer);
  }, [session?.sessionId, sessionState]);

  const handleConfirmShutdown = async () => {
    setConfirmAction(null);
    try {
      await api.shutdownServer();
      setServerStopped(true);
      setSession(null);
      setSessionState(null);
    } catch (err) {
      setBannerMsg(`Lỗi khi tắt server: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleConfirmUndo = async () => {
    setConfirmAction(null);
    if (!session) return;
    try {
      const res = await api.undoCheckpoint(session.sessionId);
      setCheckpointRefreshKey((k) => k + 1);
      if (res.restored) {
        setInfoMsg(`Đã hoàn tác mã nguồn về checkpoint: "${res.restoredLabel ?? 'Trước đó'}".`);
      } else {
        setInfoMsg('Chưa có thay đổi hoặc checkpoint trước đó để hoàn tác.');
      }
    } catch (err) {
      setBannerMsg(`Hoàn tác thất bại: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const flushStructuredChunksForTab = useCallback(
    (tabId: string) => {
      if (structuredFlushTimerRef.current !== null) {
        window.clearTimeout(structuredFlushTimerRef.current);
        structuredFlushTimerRef.current = null;
      }
      const queue = pendingStructuredByTabRef.current.get(tabId);
      if (!queue || queue.length === 0) return;
      const batch = queue.splice(0, queue.length).join('');
      if (!batch) return;
      updateTab(tabId, (prev) => ({
        ...prev,
        structuredCards: appendStructuredChunk(prev.structuredCards, batch, structuredIdRef),
      }));
    },
    [updateTab]
  );

  const handleOutputChunkForTab = useCallback(
    (tabId: string, chunk: string) => {
      if (tabId !== activeTabIdRef.current || viewModeRef.current !== 'structured') {
        return;
      }
      let queue = pendingStructuredByTabRef.current.get(tabId);
      if (!queue) {
        queue = [];
        pendingStructuredByTabRef.current.set(tabId, queue);
      }
      queue.push(chunk);
      if (queue.length > 1000) {
        pendingStructuredByTabRef.current.set(tabId, queue.slice(-600));
      }
      if (structuredFlushTimerRef.current === null) {
        structuredFlushTimerRef.current = window.setTimeout(() => flushStructuredChunksForTab(tabId), 180);
      }
    },
    [flushStructuredChunksForTab]
  );

  useEffect(() => {
    if (viewMode === 'structured') {
      flushStructuredChunksForTab(activeTab.id);
      updateTab(activeTab.id, (prev) => {
        if (prev.structuredCards.length > 0) return prev;
        const snapshot = terminalReadersByTabRef.current.get(activeTab.id)?.() ?? '';
        if (!snapshot.trim()) return prev;
        return {
          ...prev,
          structuredCards: appendStructuredChunk([], snapshot, structuredIdRef),
        };
      });
    }
  }, [viewMode, activeTab.id, flushStructuredChunksForTab, updateTab]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (
        (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === 'i') ||
        ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key === '.')
      ) {
        ev.preventDefault();
        window.dispatchEvent(new CustomEvent('aicli:focus-composer'));
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'g') {
        if (!workspacePath) return;
        ev.preventDefault();
        setShowCodePane((open) => {
          if (open && codeDrawerTabRequest.tab === 'git') {
            return false;
          }
          setCodeDrawerTabRequest((prev) => ({ tab: 'git', tick: prev.tick + 1 }));
          return true;
        });
        return;
      }
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && /^[1-9]$/.test(ev.key)) {
        const idx = Number(ev.key) - 1;
        if (idx >= 0 && idx < tabs.length) {
          ev.preventDefault();
          setActiveTabId(tabs[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [workspacePath, tabs, codeDrawerTabRequest.tab]);

  const refreshAgyConversations = useCallback(() => {
    if (!tokenReady || !cliStatus?.agy?.available) return () => {};
    let cancelled = false;
    setAgyConversations([]);
    api
      .listAgyConversations({
        workspace: workspacePath || undefined,
        includeAll: !filterConvByWorkspace,
      })
      .then((r) => {
        if (cancelled) return;
        setAgyConversations(r.conversations);
        setAgyConversationId((prev) =>
          prev && !r.conversations.some((c) => c.id === prev) ? '' : prev
        );
      })
      .catch(() => {
        if (!cancelled) setAgyConversations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [tokenReady, cliStatus?.agy?.available, workspacePath, filterConvByWorkspace]);

  useEffect(() => {
    return refreshAgyConversations();
  }, [refreshAgyConversations]);

  const isSessionActiveForPalette = Boolean(session && sessionState !== 'exited');
  const cliDisplayNameForPalette = getCliLabel(selectedCli);
  const currentWorkspaceName = useMemo(
    () => workspacePath.split(/[\\/]/).filter(Boolean).pop() || '',
    [workspacePath]
  );
  const visibleAgyConversations = agyConversations;

  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: 'tab-new',
        category: 'Tab',
        label: 'Mở Tab Terminal mới',
        keywords: 'new tab multi tab session',
        icon: <TerminalIcon size={13} />,
        run: handleNewTab,
      },
      {
        id: 'tab-split',
        category: 'Tab',
        label: splitTabId ? 'Đóng Split View' : 'Bật Split View (Chia đôi màn hình)',
        keywords: 'split view dual pane side by side',
        icon: <TerminalIcon size={13} />,
        run: handleToggleSplit,
      },
      {
        id: 'view-toggle-structured',
        category: 'View',
        label: viewMode === 'structured' ? 'Chuyển về Raw Terminal Mode' : 'Chuyển sang Structured Mode',
        keywords: 'structured log cards terminal view mode',
        icon: <TerminalIcon size={13} />,
        run: () => setViewMode((m) => (m === 'terminal' ? 'structured' : 'terminal')),
      },
      {
        id: 'view-toggle-code',
        category: 'View',
        label: showCodePane ? 'Đóng Code & Git Diff Drawer' : 'Mở Code & Git Diff Drawer',
        keywords: 'code explorer monaco editor git diff',
        disabled: !workspacePath,
        icon: <FileTextIcon size={13} />,
        run: () => setShowCodePane((v) => !v),
      },
      {
        id: 'session-start-restart',
        category: 'Session',
        label: isSessionActiveForPalette
          ? `Restart ${cliDisplayNameForPalette} PTY`
          : `Start ${cliDisplayNameForPalette} PTY`,
        keywords: 'start restart pty terminal',
        disabled: !activeCliInfo?.available,
        icon: isSessionActiveForPalette ? <RefreshIcon size={13} /> : <PlayIcon size={13} />,
        run: () => {
          if (isSessionActiveForPalette) void handleRestart();
          else void handleStart();
        },
      },
      {
        id: 'session-reconnect',
        category: 'Session',
        label: 'Reconnect WebSocket & Replay Buffer',
        keywords: 'reconnect websocket buffer',
        disabled: !isSessionActiveForPalette,
        icon: <RefreshIcon size={13} />,
        run: () => setReconnectKey((k) => k + 1),
      },
      {
        id: 'session-kill',
        category: 'Session',
        label: 'Kill phiên PTY hiện tại',
        keywords: 'kill stop terminate session',
        disabled: !isSessionActiveForPalette,
        icon: <SquareIcon size={12} />,
        run: () => setConfirmAction('kill'),
      },
      {
        id: 'slash-undo',
        category: 'Slash',
        label: '/undo — Hoàn tác thay đổi bằng Shadow Git',
        keywords: 'undo shadow git revert checkpoint',
        disabled: !isSessionActiveForPalette,
        icon: <UndoIcon size={13} />,
        run: () => {
          if (!session) return;
          void api
            .getCheckpoints(session.sessionId)
            .then((st) => {
              setUndoPreviewStatus(st);
              setConfirmAction('undo');
            })
            .catch((err) => setBannerMsg(err instanceof Error ? err.message : String(err)));
        },
      },
      {
        id: 'slash-compact',
        category: 'Slash',
        label: '/compact — Thu gọn ngữ cảnh hội thoại',
        keywords: 'compact context slash',
        disabled: !isSessionActiveForPalette,
        icon: <ZapIcon size={13} />,
        run: () => terminalSenderRef.current?.('/compact'),
      },
      {
        id: 'slash-clear',
        category: 'Slash',
        label: '/clear — Xóa ngữ cảnh phiên hiện tại',
        keywords: 'clear reset slash',
        disabled: !isSessionActiveForPalette,
        icon: <ZapIcon size={13} />,
        run: () => terminalSenderRef.current?.('/clear'),
      },
      {
        id: 'cli-codex',
        category: 'CLI',
        label: 'Chọn Codex CLI',
        keywords: 'codex openai',
        disabled: isSessionActiveForPalette,
        icon: <CpuIcon size={13} />,
        run: () => void handleCliChange('codex'),
      },
      {
        id: 'cli-claude',
        category: 'CLI',
        label: 'Chọn Claude Code CLI',
        keywords: 'claude anthropic',
        disabled: isSessionActiveForPalette,
        icon: <CpuIcon size={13} />,
        run: () => void handleCliChange('claude'),
      },
      {
        id: 'cli-agy',
        category: 'CLI',
        label: 'Chọn Antigravity (Agy) CLI',
        keywords: 'agy antigravity gemini',
        disabled: isSessionActiveForPalette,
        icon: <CpuIcon size={13} />,
        run: () => void handleCliChange('agy'),
      },
      {
        id: 'modal-workspace',
        category: 'Tools',
        label: 'Chọn thư mục Workspace',
        keywords: 'workspace folder directory',
        disabled: isSessionActiveForPalette,
        icon: <FolderIcon size={13} />,
        run: () => setShowPicker(true),
      },
      {
        id: 'modal-cli-settings',
        category: 'Settings',
        label: 'Mở Cài đặt API & Tài khoản CLI',
        keywords: 'settings api key model agy claude codex',
        icon: <SettingsIcon size={13} />,
        run: () => {
          setCliSettingsTab(
            selectedCli === 'claude' || selectedCli === 'codex' || selectedCli === 'agy'
              ? selectedCli
              : 'custom'
          );
          setShowCliSettings(true);
        },
      },
      {
        id: 'modal-shared-context',
        category: 'Tools',
        label: 'Mở Shared Context, Rules & Handoff',
        keywords: 'shared context rules handoff memory',
        disabled: !workspacePath,
        icon: <ShieldIcon size={13} />,
        run: () => setShowSharedContext(true),
      },
      {
        id: 'modal-appearance',
        category: 'Settings',
        label: 'Tùy chỉnh Font chữ & Màu sắc Terminal',
        keywords: 'theme font appearance palette',
        icon: <PaletteIcon size={13} />,
        run: () => setShowAppearance(true),
      },
    ],
    [
      viewMode,
      showCodePane,
      workspacePath,
      isSessionActiveForPalette,
      cliDisplayNameForPalette,
      activeCliInfo?.available,
      selectedCli,
      session,
    ]
  );

  if (serverStopped) {
    return (
      <div className="empty-state">
        <div className="empty-card">
          <div className="empty-icon">
            <PowerIcon size={20} />
          </div>
          <h2>Server đã tắt an toàn</h2>
          <p>Toàn bộ tiến trình PTY con đã được dọn dẹp. Bạn có thể đóng tab trình duyệt này.</p>
        </div>
      </div>
    );
  }

  if (authError || !tokenReady) {
    return (
      <div className="empty-state">
        <div className="empty-card">
          <div className="empty-icon" style={{ color: '#fca5a5', borderColor: 'rgba(239,68,68,0.35)', background: 'var(--danger-soft)' }}>
            <TerminalIcon size={20} />
          </div>
          <h2>Không thể xác thực phiên</h2>
          <p>{authError ?? 'Đang kiểm tra token...'}</p>
        </div>
      </div>
    );
  }

  const isSessionActive = Boolean(session && sessionState !== 'exited');
  const cliDisplayName = getCliLabel(selectedCli);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark">
              <TerminalIcon size={15} />
            </span>
            <span>AICliStudio</span>
          </div>

          <span className="divider-v" />

          <button
            className="workspace-trigger"
            onClick={() => setShowPicker(true)}
            disabled={isSessionActive}
            title={workspacePath || 'Chọn thư mục Workspace'}
          >
            <FolderIcon size={14} />
            <span className="workspace-trigger-path">
              {workspacePath || 'Chọn thư mục Workspace...'}
            </span>
          </button>
        </div>

        <div className="topbar-center">
          {activeCliInfo && !isSessionActive && (
            <span className={`badge ${activeCliInfo.available ? 'muted' : 'err'}`}>
              <span className="status-dot" />
              {activeCliInfo.available ? activeCliInfo.version || `${cliDisplayName} Ready` : `${cliDisplayName} Missing`}
            </span>
          )}
          {sessionState && (
            <span className={`badge ${sessionState === 'running' ? 'muted' : sessionState === 'detached' ? 'warn' : ''}`}>
              <span className={`status-dot ${sessionState === 'running' ? 'pulse green' : ''}`} />
              {sessionState}
            </span>
          )}
        </div>

        <div className="topbar-right">
          <PillSelect
            icon={<CpuIcon size={12} />}
            label="CLI"
            value={selectedCli}
            options={cliOptions}
            disabled={restarting}
            variant="ghost"
            title={isSessionActive ? 'Đổi nóng AI CLI (tự động Handoff & khởi động lại phiên)' : 'Chọn AI CLI để khởi chạy'}
            onChange={handleCliChange}
          />

          {selectedCli === 'agy' && agyModels.length > 0 && (
            <PillSelect
              icon={<CpuIcon size={12} />}
              label="Model"
              value={agyModel}
              options={[
                { value: '', label: 'Mặc định' },
                ...agyModels.map((m) => ({ value: m.id, label: m.label, description: m.id })),
              ]}
              disabled={restarting}
              variant="ghost"
              title={isSessionActive ? 'Đổi nóng Model Agy (khởi động lại phiên Agy với model mới)' : 'Chọn model Agy'}
              onChange={handleAgyModelChange}
            />
          )}

          {!isSessionActive && (
            <>
              <PillSelect
                icon={<ShieldIcon size={12} />}
                label="Quyền"
                value={permissionMode}
                options={PERMISSION_OPTIONS}
                disabled={isSessionActive}
                variant="ghost"
                tone={permissionMode === 'full-access' ? 'warn' : 'default'}
                title="Chế độ quyền CLI (tự động lưu cho các phiên sau)"
                onChange={handlePermissionChange}
              />

              <PillSelect
                icon={<ZapIcon size={12} />}
                label="Effort"
                value={reasoningEffort}
                options={EFFORT_OPTIONS}
                disabled={isSessionActive}
                variant="ghost"
                title="Mức độ suy luận Reasoning Effort (tự động lưu cho các phiên sau)"
                onChange={handleEffortChange}
              />

              {cliStatus?.agy?.available && (
                <PillSelect
                  icon={<FileTextIcon size={12} />}
                  label="Chat"
                  value={agyConversationId}
                  options={[
                    { value: '', label: 'Phiên mới' },
                    ...visibleAgyConversations.map((c) => ({
                      value: c.id,
                      label: `[Agy] ${c.title || c.id.slice(0, 8)}`,
                      group: c.pinned ? 'Pinned Conversations' : 'Conversations',
                      description: `${c.workspace ? `${c.workspace} · ` : ''}${c.modified || c.id.slice(0, 8)}`,
                    })),
                  ]}
                  variant="ghost"
                  searchable
                  searchPlaceholder="Tìm conversation..."
                  filterToggle={
                    currentWorkspaceName
                      ? {
                          label: currentWorkspaceName,
                          active: filterConvByWorkspace,
                          onToggle: () => setFilterConvByWorkspace((v) => !v),
                        }
                      : undefined
                  }
                  title="Chọn conversation đã lưu trong Antigravity IDE"
                  onChange={handleAgyConversationChange}
                />
              )}

              <span className="divider-v" />
            </>
          )}

          {isSessionActive && cliStatus?.agy?.available && (
            <PillSelect
              icon={<FileTextIcon size={12} />}
              label="Chat"
              value={agyConversationId}
              options={[
                { value: '', label: 'Phiên mới' },
                ...visibleAgyConversations.map((c) => ({
                  value: c.id,
                  label: `[Agy] ${c.title || c.id.slice(0, 8)}`,
                  group: c.pinned ? 'Pinned Conversations' : 'Conversations',
                  description: `${c.workspace ? `${c.workspace} · ` : ''}${c.modified || c.id.slice(0, 8)}`,
                })),
              ]}
              disabled={restarting}
              variant="ghost"
              searchable
              searchPlaceholder="Tìm conversation..."
              filterToggle={
                currentWorkspaceName
                  ? {
                      label: currentWorkspaceName,
                      active: filterConvByWorkspace,
                      onToggle: () => setFilterConvByWorkspace((v) => !v),
                    }
                  : undefined
              }
              title="Chuyển sang conversation khác của Antigravity IDE (tự động Restart)"
              onChange={handleAgyConversationChange}
            />
          )}

          {isSessionActive && (
            <>
              <button className="btn btn-icon-mini" style={{ height: 30, padding: '0 10px', fontSize: 12 }} onClick={() => setReconnectKey((k) => k + 1)} title="Kết nối lại WebSocket & nạp lại buffer">
                <RefreshIcon size={12} />
                <span>Reconnect</span>
              </button>
              <button
                className="btn btn-icon-mini"
                style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                onClick={() => void handleRestart()}
                disabled={restarting || !activeCliInfo?.available}
                title="Khởi động lại phiên PTY mới (nạp lại Env & cấu hình)"
              >
                <RefreshIcon size={12} />
                <span>{restarting ? 'Restarting...' : 'Restart'}</span>
              </button>
              <button className="btn btn-subtle-gray btn-icon-mini" style={{ height: 30, padding: '0 10px', fontSize: 12 }} onClick={() => setConfirmAction('kill')}>
                <SquareIcon size={11} />
                <span>Kill</span>
              </button>

              <button
                className={`btn btn-icon-mini ${showCodePane ? 'btn-primary' : ''}`}
                style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                disabled={!workspacePath}
                onClick={() => setShowCodePane((v) => !v)}
                title="Mở File Explorer, Monaco Editor & Git Diff"
              >
                <FileTextIcon size={13} />
                <span>Code</span>
              </button>

              <button
                className={`btn btn-icon-mini ${viewMode === 'structured' ? 'btn-primary' : ''}`}
                style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                disabled={!session}
                onClick={() => setViewMode((m) => (m === 'terminal' ? 'structured' : 'terminal'))}
                title="Chuyển đổi giữa Terminal thô và Structured Cards"
              >
                <ZapIcon size={13} />
                <span>Structured</span>
              </button>

              <button
                className="btn btn-icon-mini"
                style={{ height: 30, padding: '0 9px', fontSize: 11.5 }}
                onClick={() => setPaletteOpen(true)}
                title="Mở Command Palette (Ctrl+K)"
              >
                <SearchIcon size={12} />
                <span>Ctrl+K</span>
              </button>
            </>
          )}

          <button
            className="btn btn-icon-mini"
            style={{ height: 30, padding: '0 10px', fontSize: 12 }}
            disabled={!workspacePath}
            onClick={() => setShowGitManager(true)}
            title="Git Manager: Cấu hình Email/Tài khoản, Quản lý Nhánh & Dự án Git"
          >
            <span>Git</span>
          </button>

          <button
            className="btn btn-icon-mini"
            style={{ height: 30, width: 32, padding: 0 }}
            onClick={() => setShowAppearance(true)}
            title="Tùy chỉnh Font chữ & Màu sắc"
            aria-label="Tùy chỉnh Font chữ & Màu sắc"
          >
            <PaletteIcon size={14} />
          </button>

          <button
            className="btn btn-icon-mini"
            style={{ height: 30, width: 32, padding: 0 }}
            onClick={() => {
              setCliSettingsTab(selectedCli === 'agy' ? 'agy' : selectedCli === 'codex' ? 'codex' : 'claude');
              setShowCliSettings(true);
            }}
            title="Setting API & Tài khoản CLI (Claude, Codex, Agy)"
            aria-label="Setting API & Tài khoản CLI"
          >
            <SettingsIcon size={14} />
          </button>

          <button
            className="btn btn-danger btn-icon-mini"
            style={{ height: 30, width: 32, padding: 0 }}
            onClick={() => setConfirmAction('shutdown')}
            title="Tắt server AICliStudio"
            aria-label="Tắt server AICliStudio"
          >
            <PowerIcon size={13} />
          </button>
        </div>
      </header>

      <div className="tabbar" role="tablist" aria-label="Workspace Tabs">
        <div className="tabbar-tabs">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            const isSplit = tab.id === splitTabId;
            const wsLabel = tab.workspacePath.split(/[\\/]/).filter(Boolean).pop() || 'Chưa chọn';
            const dotClass =
              tab.sessionState === 'running'
                ? 'green'
                : tab.sessionState === 'detached'
                  ? 'warn'
                  : '';
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                className={`tabbar-item ${isActive ? 'active' : ''} ${isSplit ? 'split' : ''}`}
                onClick={() => {
                  if (splitTabId === tab.id) {
                    setSplitTabId(activeTab.id);
                  }
                  setActiveTabId(tab.id);
                }}
                title={`${getCliLabel(tab.cli)} · ${tab.workspacePath || 'Chưa chọn Workspace'}`}
              >
                <span className={`status-dot ${dotClass}`} />
                <span className="tabbar-item-title">
                  {getCliLabel(tab.cli)} · {wsLabel}
                </span>
                {isSplit && <span className="tabbar-split-badge">Split</span>}
                <button
                  type="button"
                  className="tabbar-close"
                  aria-label="Đóng tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCloseTab(tab.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="tabbar-add"
            onClick={handleNewTab}
            title="Mở tab mới"
          >
            + Tab
          </button>
        </div>

        <button
          type="button"
          className={`btn btn-icon-mini ${splitTabId ? 'btn-primary' : ''}`}
          style={{ height: 24, padding: '0 8px', fontSize: 11 }}
          onClick={handleToggleSplit}
          title={splitTabId ? 'Tắt chế độ chia đôi màn hình' : 'Chia đôi màn hình (Split View)'}
        >
          <span>{splitTabId ? 'Đóng Split' : 'Split View'}</span>
        </button>
      </div>

      {(activeCliInfo?.versionWarning || takenOver || bannerMsg || infoMsg) && (
        <div className="banner-stack">
          {activeCliInfo?.versionWarning && <div className="banner">{activeCliInfo.versionWarning}</div>}
          {infoMsg && (
            <div className="banner">
              <span>{infoMsg}</span>
              <button className="btn btn-icon-mini" onClick={() => setInfoMsg(null)}>Đóng</button>
            </div>
          )}
          {takenOver && (
            <div className="banner error">
              <span>Phiên này đã được mở ở một tab/kết nối khác (4409 TAKEN_OVER).</span>
              <button className="btn btn-icon-mini" onClick={() => { setTakenOver(false); setReconnectKey((k) => k + 1); }}>
                Chiếm lại quyền điều khiển
              </button>
            </div>
          )}
          {bannerMsg && (
            <div className="banner error">
              <span>{bannerMsg}</span>
              <button className="btn btn-icon-mini" onClick={() => setBannerMsg(null)}>Đóng</button>
            </div>
          )}
        </div>
      )}

      <main className="terminal-stage">
        <div
          ref={workspaceSplitRef}
          className={`workspace-split ${showCodePane && workspacePath && ideSide === 'left' ? 'ide-left' : ''}`}
        >
          <div className={`terminal-panes-grid ${splitTabId && splitTabId !== activeTab.id ? 'is-split' : ''}`}>
            {tabs.map((tab) => {
              const isPrimary = tab.id === activeTab.id;
              const isSecondary = splitTabId === tab.id && splitTabId !== activeTab.id;
              const isVisible = isPrimary || isSecondary;
              const tabCliName = getCliLabel(tab.cli);
              const tabCliInfo = cliStatus?.[tab.cli] ?? null;
              const tabActive = Boolean(tab.session && tab.sessionState !== 'exited');

              if (!isVisible && !tab.session) return null;

              return (
                <div
                  key={tab.id}
                  className={`terminal-column ${!isVisible ? 'terminal-pane-hidden' : ''} ${
                    isPrimary && splitTabId ? 'terminal-pane-focused' : ''
                  }`}
                  onMouseDown={() => {
                    if (isSecondary) {
                      setSplitTabId(activeTab.id);
                      setActiveTabId(tab.id);
                    }
                  }}
                >
                  {tab.session ? (
                    <>
                      <div className={tab.viewMode === 'structured' ? 'terminal-slot-hidden' : 'terminal-slot-visible'}>
                        <TerminalView
                          sessionId={tab.session.sessionId}
                          reconnectKey={tab.reconnectKey}
                          appearance={appearance}
                          onStateChange={(st) => updateTab(tab.id, { sessionState: st })}
                          onDimensionsChange={(cols, rows) => updateTab(tab.id, { dims: { cols, rows } })}
                          onRegisterSender={(fn) => {
                            if (fn) terminalSendersByTabRef.current.set(tab.id, fn);
                            else terminalSendersByTabRef.current.delete(tab.id);
                          }}
                          onRegisterBufferReader={(fn) => {
                            if (fn) terminalReadersByTabRef.current.set(tab.id, fn);
                            else terminalReadersByTabRef.current.delete(tab.id);
                          }}
                          onOutputChunk={(chunk) => handleOutputChunkForTab(tab.id, chunk)}
                          onOpenCommandPalette={() => setPaletteOpen(true)}
                          onExit={(code) => {
                            updateTab(tab.id, { sessionState: 'exited' });
                            setBannerMsg(`Phiên ${tabCliName} đã thoát (exit code: ${code ?? 'null'}).`);
                            if (tab.cli === 'agy' && tab.agyConversationId && code !== 0 && code !== null) {
                              refreshAgyConversations();
                              setActiveTabId(tab.id);
                              setConfirmAction('stale-agy-direct');
                            }
                          }}
                          onTakenOver={() => updateTab(tab.id, { takenOver: true })}
                          onError={(msg) => setBannerMsg(msg)}
                        />
                      </div>
                      {tab.viewMode === 'structured' && (
                        <StructuredLogPanel
                          cards={tab.structuredCards}
                          cliName={tabCliName}
                          onClear={() => updateTab(tab.id, { structuredCards: [] })}
                          onSwitchToTerminal={() => updateTab(tab.id, { viewMode: 'terminal' })}
                        />
                      )}
                      <SmartPromptComposer
                        sessionId={tab.session.sessionId}
                        workspacePath={tab.session.workspaceRoot}
                        cli={tab.session.cli}
                        disabled={!tabActive}
                        checkpointRefreshKey={checkpointRefreshKey}
                        onSendToTerminal={(promptText) =>
                          terminalSendersByTabRef.current.get(tab.id)?.(promptText)
                        }
                        onRequestUndo={(st) => {
                          setActiveTabId(tab.id);
                          setUndoPreviewStatus(st);
                          setConfirmAction('undo');
                        }}
                        onOpenTimeline={() => {
                          setActiveTabId(tab.id);
                          setShowTimeline(true);
                        }}
                        onOpenGitManager={() => {
                          setActiveTabId(tab.id);
                          setShowGitManager(true);
                        }}
                        onOpenSharedContext={() => {
                          setActiveTabId(tab.id);
                          setShowSharedContext(true);
                        }}
                        onError={(msg) => setBannerMsg(msg)}
                      />
                    </>
                  ) : (
                    <div className="empty-state">
                      <div className="empty-card">
                        <div className="empty-icon">
                          <TerminalIcon size={22} />
                        </div>
                        <h2>Sẵn sàng khởi chạy {tabCliName} CLI</h2>
                        <p>Kiểm tra nhanh cấu hình phiên trước khi mở terminal ConPTY.</p>

                        <div className="summary-grid">
                          <div className="summary-cell full">
                            <span className="summary-label">Workspace</span>
                            <span className="summary-val" title={tab.workspacePath || 'Chưa chọn'}>
                              {tab.workspacePath || 'Chưa chọn thư mục'}
                            </span>
                          </div>
                          <div className="summary-cell">
                            <span className="summary-label">AI CLI</span>
                            <span className="summary-val">{tabCliInfo?.version || tabCliName}</span>
                          </div>
                          <div className="summary-cell">
                            <span className="summary-label">Chế độ quyền</span>
                            <span className={`summary-val ${permissionMode === 'full-access' ? 'warn' : ''}`}>
                              {permissionMode === 'full-access' ? 'Full Access' : 'Default'}
                            </span>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                          <button
                            className="btn"
                            onClick={() => {
                              setActiveTabId(tab.id);
                              setShowPicker(true);
                            }}
                          >
                            <FolderIcon size={14} />
                            <span>{tab.workspacePath ? 'Đổi Workspace' : 'Chọn Workspace'}</span>
                          </button>
                          {tab.workspacePath && (
                            <button
                              className="btn"
                              onClick={() => {
                                setActiveTabId(tab.id);
                                setShowSharedContext(true);
                              }}
                            >
                              <span>Memory & Lịch sử</span>
                            </button>
                          )}
                          <button
                            className="btn btn-primary"
                            onClick={() => {
                              setActiveTabId(tab.id);
                              void handleStart();
                            }}
                            disabled={!tabCliInfo?.available || !tab.workspacePath}
                          >
                            <PlayIcon size={13} />
                            <span>Start {tabCliName}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {showCodePane && workspacePath && (
            <>
              <SplitResizer
                ariaLabel="Kéo để chia lại độ rộng Terminal và Code Explorer"
                onDrag={(deltaX) => {
                  const sign = ideSide === 'left' ? 1 : -1;
                  if (ideTreeOnly) {
                    setIdeTreeOnlyWidthPx((prev) => Math.max(170, Math.min(480, prev + sign * deltaX)));
                    return;
                  }
                  const totalWidth = workspaceSplitRef.current?.clientWidth || window.innerWidth;
                  if (totalWidth <= 0) return;
                  const deltaPct = sign * (deltaX / totalWidth) * 100;
                  setIdeWidthPct((prev) => Math.max(22, Math.min(75, prev + deltaPct)));
                }}
                onReset={() => {
                  if (ideTreeOnly) {
                    setIdeTreeOnlyWidthPx(DEFAULT_TREE_ONLY_WIDTH_PX);
                  } else {
                    setIdeWidthPct(DEFAULT_IDE_WIDTH_PCT);
                  }
                }}
              />
              <Suspense
                fallback={
                  <section
                    className="ide-pane"
                    style={ideTreeOnly ? { width: `${ideTreeOnlyWidthPx}px`, flexShrink: 0 } : { width: `${ideWidthPct}%` }}
                  >
                    <div className="empty-state" style={{ fontSize: 12 }}>Đang tải Cây thư mục...</div>
                  </section>
                }
              >
                <CodeWorkspaceDrawer
                  workspacePath={workspacePath}
                  style={ideTreeOnly ? { width: `${ideTreeOnlyWidthPx}px`, flexShrink: 0 } : { width: `${ideWidthPct}%` }}
                  ideSide={ideSide}
                  onToggleSide={() => setIdeSide((s) => (s === 'right' ? 'left' : 'right'))}
                  treeOnly={ideTreeOnly}
                  onToggleTreeOnly={() => setIdeTreeOnly((v) => !v)}
                  requestedSidebarTab={codeDrawerTabRequest.tab}
                  requestedSidebarTick={codeDrawerTabRequest.tick}
                  onClose={() => setShowCodePane(false)}
                />
              </Suspense>
            </>
          )}
        </div>
      </main>

      <footer className="statusbar">
        <div className="statusbar-group">
          <span>127.0.0.1</span>
          <span>ConPTY Binary</span>
          {gitBranch && <span className="statusbar-pill">git:{gitBranch}</span>}
          {dims && <span>{dims.cols} × {dims.rows}</span>}
        </div>
        <div className="statusbar-group">
          <span style={{ color: 'var(--text-muted)' }}>
            {activeCliInfo?.version || cliDisplayName}
          </span>
          <span className={`statusbar-pill ${permissionMode === 'full-access' ? 'warn' : ''}`}>
            {permissionMode === 'full-access' ? 'Full Permission' : 'Default Permission'}
          </span>
          <span className="statusbar-pill">
            Effort: {reasoningEffort === 'default' ? 'Mặc định' : reasoningEffort}
          </span>
          <span className="statusbar-pill" title="Model đang cấu hình">
            Model:{' '}
            {selectedCli === 'agy'
              ? agyModels.find((m) => m.id === agyModel)?.label || agyModel || 'Mặc định'
              : selectedCli === 'claude'
                ? cliModels.claude || 'Mặc định'
                : cliModels.codex || 'Mặc định'}
          </span>
          {selectedCli === 'agy' && agyAccount?.quotas && agyAccount.quotas.length > 0 && (() => {
            const googleQuotas = agyAccount.quotas.filter(
              (q) => q.quotaKey?.startsWith('gemini') || /gemini/i.test(q.label)
            );
            if (googleQuotas.length === 0) return null;
            const minPct = Math.min(...googleQuotas.map((q) => q.remainingPct));
            const isLow = minPct <= 20;
            const tooltipLines = googleQuotas.map((q) => {
              const resetText = q.resetState === 'full'
                ? 'Đầy 100%'
                : q.resetState === 'ready'
                  ? 'Đã tới giờ hồi'
                  : q.resetAt
                    ? new Date(q.resetAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
                    : 'Không rõ';
              return `${q.label}: ${q.remainingPct}% (${resetText})`;
            });
            const emailShort = agyAccount.accountEmail ? agyAccount.accountEmail.split('@')[0] : null;
            const emailLine = agyAccount.accountEmail ? `Tài khoản: ${agyAccount.accountEmail}\n` : '';
            return (
              <button
                type="button"
                className={`statusbar-pill ${isLow ? 'warn' : ''}`}
                style={{ cursor: 'pointer', fontVariantNumeric: 'tabular-nums' }}
                title={`${emailLine}Hạn mức Google Gemini (Agy):\n${tooltipLines.join('\n')}\n(Click để xem đầy đủ & Claude/GPT)`}
                onClick={() => {
                  setCliSettingsTab('agy');
                  setShowCliSettings(true);
                }}
              >
                {emailShort ? `${emailShort} · ` : ''}
                {googleQuotas
                  .map((q) => `${q.label.includes('Weekly') ? 'Tuần' : q.label.includes('Five Hour') ? '5h' : q.label}: ${q.remainingPct}%`)
                  .join(' · ')}
              </button>
            );
          })()}
          <span>{session ? `Session: ${session.sessionId.slice(0, 8)}` : 'Idle'}</span>
          <button
            type="button"
            className="statusbar-pill"
            style={{ cursor: 'pointer' }}
            title="Xem Nhật ký hoạt động & Hiệu năng (server.log)"
            onClick={() => setShowLogsModal(true)}
          >
            Logs
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className={`statusbar-pill ${telegramStatus?.enabled ? 'ok' : ''}`}
              style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              title={
                telegramStatus?.botTokenConfigured && telegramStatus?.chatId
                  ? 'Bật/Tắt nhanh Telegram Bridge (Remote Mode)'
                  : 'Cấu hình Telegram Bridge (Remote Mode)'
              }
              onClick={async () => {
                if (telegramStatus?.botTokenConfigured && telegramStatus?.chatId) {
                  try {
                    const next = await api.toggleTelegramBridge(!telegramStatus.enabled);
                    setTelegramStatus(next);
                  } catch {
                    setShowTelegramModal(true);
                  }
                } else {
                  setShowTelegramModal(true);
                }
              }}
            >
              <SendIcon size={11} />
              <span>{telegramStatus?.enabled ? 'Telegram: ON' : 'Telegram: OFF'}</span>
            </button>
            <button
              type="button"
              className="statusbar-pill"
              style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: '2px 6px' }}
              title="Cấu hình Telegram Bridge (Bot Token & Chat ID)"
              aria-label="Cấu hình Telegram Bridge"
              onClick={() => setShowTelegramModal(true)}
            >
              <SettingsIcon size={11} />
            </button>
          </div>
        </div>
      </footer>

      {showPicker && (
        <WorkspacePickerModal
          initialPath={workspacePath}
          recentWorkspaces={recentWorkspaces}
          onSelect={(p) => {
            setWorkspacePath(p);
            setShowPicker(false);
          }}
          onClose={() => setShowPicker(false)}
        />
      )}

      {confirmAction === 'kill' && (
        <ConfirmModal
          title="Xác nhận Kill phiên PTY"
          message={`Thao tác này sẽ ngắt ngay tiến trình ${cliDisplayName} CLI và toàn bộ tiến trình con trong phiên hiện tại.`}
          confirmLabel="Kill phiên ngay"
          onConfirm={handleConfirmKill}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {confirmAction === 'stale-handoff' && (
        <ConfirmModal
          title="Không tìm thấy Conversation trong Agy CLI"
          message="Conversation bạn chọn không còn tồn tại hoặc chưa được đồng bộ trong Agy CLI (`AGY_CONVERSATION_NOT_FOUND`). Bạn có muốn bỏ chọn conversation này và chạy phiên mới (không Handoff) không?"
          confirmLabel="Bỏ chọn & chạy phiên mới"
          onConfirm={() => {
            setConfirmAction(null);
            setAgyConversationId('');
            if (staleHandoffModeRef.current === 'restart') {
              void handleRestart('', true);
            } else {
              void handleStart(true);
            }
          }}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {confirmAction === 'stale-agy-direct' && (
        <ConfirmModal
          title="Agy không mở được Conversation đã chọn"
          message="Phiên Agy thoát bất thường khi mở bằng `--conversation`. Conversation này có thể không còn khả dụng trong Agy CLI. Bạn có muốn bỏ chọn conversation và khởi chạy phiên Agy mới không?"
          confirmLabel="Khởi chạy phiên Agy mới"
          onConfirm={() => {
            setConfirmAction(null);
            setAgyConversationId('');
            void handleRestart('', true);
          }}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {confirmAction === 'shutdown' && (
        <ConfirmModal
          title="Xác nhận Shutdown Server"
          message={
            isSessionActive
              ? 'Hiện vẫn còn phiên PTY đang chạy. Tắt server sẽ kill toàn bộ tiến trình con và đóng ứng dụng.'
              : 'Bạn có chắc chắn muốn tắt server AICliStudio cục bộ?'
          }
          confirmLabel="Shutdown Server"
          onConfirm={handleConfirmShutdown}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {confirmAction === 'full-access' && (
        <ConfirmModal
          title="Bật chế độ Full Access (Full Permission)?"
          message={`Chế độ này tự động bỏ qua hộp thoại hỏi quyền cho ${cliDisplayName} CLI: AI sẽ tự chạy lệnh và sửa file mà KHÔNG hỏi lại bạn. Tùy chọn này sẽ được lưu cho các phiên sau. Bạn chắc chắn chứ?`}
          confirmLabel="Xác nhận bật Full Access"
          onConfirm={handleConfirmFullAccess}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {confirmAction === 'undo' && (
        <ConfirmModal
          title="Xác nhận Hoàn tác mã nguồn (/undo)"
          message={
            undoPreviewStatus?.dirty
              ? `Khôi phục toàn bộ file đã sửa về checkpoint gần nhất ("${undoPreviewStatus.latestLabel ?? 'Checkpoint'}") bằng Shadow Git? Các thay đổi chưa lưu sau checkpoint sẽ bị hoàn tác.`
              : undoPreviewStatus && undoPreviewStatus.count >= 2
              ? `Đưa mã nguồn lùi về checkpoint trước "${undoPreviewStatus.latestLabel ?? ''}"?`
              : 'Hiện chưa có thay đổi hoặc checkpoint trước đó để hoàn tác.'
          }
          confirmLabel="Hoàn tác ngay"
          onConfirm={handleConfirmUndo}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {showSharedContext && workspacePath && (
        <SharedContextModal
          workspacePath={workspacePath}
          sessionId={session?.sessionId}
          onSendToTerminal={(promptText) => terminalSenderRef.current?.(promptText)}
          onClose={() => setShowSharedContext(false)}
        />
      )}

      {showTimeline && session?.sessionId && (
        <CheckpointTimelineModal
          sessionId={session.sessionId}
          onRestored={(msg) => {
            setCheckpointRefreshKey((k) => k + 1);
            setInfoMsg(msg);
          }}
          onClose={() => setShowTimeline(false)}
        />
      )}

      {showGitManager && workspacePath && (
        <GitManagerModal
          workspacePath={workspacePath}
          onSelectWorkspace={(nextPath) => {
            if (isSessionActive) {
              const newTab = createEmptyTab(activeTab.cli, nextPath);
              setTabs((prev) => [...prev, newTab]);
              setActiveTabId(newTab.id);
            } else {
              setWorkspacePath(nextPath);
            }
          }}
          onClose={() => setShowGitManager(false)}
        />
      )}

      {showCliSettings && (
        <CliSettingsModal
          initialTab={cliSettingsTab}
          agyModel={agyModel}
          onAgyModelChange={handleAgyModelChange}
          canLaunchAgy={Boolean(workspacePath && !isSessionActive && cliStatus?.agy?.available)}
          onAgyAccountUpdated={setAgyAccount}
          onConversationsChanged={() => {
            refreshAgyConversations();
          }}
          onCliRegistryChanged={() => {
            api.getCliStatus(true).then(setCliStatus).catch(() => {});
          }}
          onLaunchAgyLogin={async () => {
            setSelectedCli('agy');
            localStorage.setItem('aicli_selected_cli', 'agy');
            const res = await api.createSession('agy', workspacePath, 100, 30, {
              permissionMode,
              reasoningEffort,
            });
            setSession(res.session);
            setSessionState(res.session.state);
          }}
          onClose={() => {
            setShowCliSettings(false);
            refreshCliModels();
    api.getTelegramStatus().then(setTelegramStatus).catch(() => {});
          }}
        />
      )}

      {showAppearance && (
        <TerminalSettingsModal
          value={appearance}
          onChange={(next) => {
            setAppearance(next);
            saveTerminalAppearance(next);
          }}
          onClose={() => setShowAppearance(false)}
        />
      )}

      <CommandPaletteModal
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
      />

      {showLogsModal && <LogsModal onClose={() => setShowLogsModal(false)} />}

      {showTelegramModal && (
        <TelegramBridgeModal
          initialStatus={telegramStatus}
          onStatusChange={setTelegramStatus}
          onClose={() => setShowTelegramModal(false)}
        />
      )}
    </div>
  );
}
