import { isShellCli, SHELL_LABELS } from '@aiclistudio/shared';
import { FooterSessionStatus, TabActivity } from './components/TabActivity';
import type { PromptSender, ActiveMenu, QuickSender } from './terminal/terminalSend';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CliId, InsightSessionItem, PermissionMode, ReasoningEffort, SessionState } from '@aiclistudio/shared';
import { ApiError, api, initSessionToken, type AgyAccountStatus, type AgyConversationItem, type AgyModelItem, type CheckpointStatus, type CliStatusResponse, type GitScheduleStatusView, type GitSyncStatus, type SavedChatItem, type SessionInfo, type TelegramBridgeStatus, type TrashedConversationItem, type TunnelProfileView } from './api';
import { CommandPaletteModal, type PaletteCommand } from './components/CommandPaletteModal';
import { WorkspaceLayoutsModal } from './components/WorkspaceLayoutsModal';
import { ConfirmModal } from './components/ConfirmModal';
import { CliQuotaPill } from './components/CliUsagePanel';
import { LiveContextPill } from './components/LiveContextPill';
import { CliSettingsModal } from './components/CliSettingsModal';
import { CheckpointTimelineModal } from './components/CheckpointTimelineModal';
import { GitManagerModal } from './components/GitManagerModal';
import { TelegramBridgeModal } from './components/TelegramBridgeModal';
import { TunnelModal, buildTunnelRenewPrompt } from './components/TunnelModal';
import {
  ClaudeBrandIcon,
  CpuIcon,
  EditIcon,
  EyeIcon,
  FileTextIcon,
  FolderIcon,
  GoogleStarIcon,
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
  TrashIcon,
  UndoIcon,
  XIcon,
  ZapIcon,
} from './components/Icons';
import { CLAUDE_MODEL_ALIASES, claudeModelLabel } from './utils/claudeModels';
import { PillSelect, type PillOption } from './components/PillSelect';
import { LogsModal } from './components/LogsModal';
import { SessionInsightsModal } from './components/SessionInsightsModal';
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
  applyWorkspaceLayout,
  captureWorkspaceLayout,
  restoreTabsState,
  saveTabsState,
  type WorkspaceTab,
  chatIdOf,
  isChatCli,
  withChatId,
  type ChatCli,
} from './types/workspaceTabs';
import { appendStructuredChunk, appendUserPromptCard, type StructuredLogCard } from './utils/structuredLogParser';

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

function parseSizeToBytes(sizeStr?: string): number {
  if (!sizeStr) return 0;
  const m = sizeStr.trim().match(/^([\d.]+)\s*(B|KB|MB|GB|TB)$/i);
  if (!m) return 0;
  const val = Number.parseFloat(m[1]);
  if (!Number.isFinite(val)) return 0;
  const unit = m[2].toUpperCase();
  const mult =
    unit === 'TB'
      ? 1024 ** 4
      : unit === 'GB'
        ? 1024 ** 3
        : unit === 'MB'
          ? 1024 ** 2
          : unit === 'KB'
            ? 1024
            : 1;
  return Math.round(val * mult);
}

function formatBytesClient(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

const CLI_LABELS: Record<string, string> = {
  ...SHELL_LABELS,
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
  const [gitSyncStatus, setGitSyncStatus] = useState<GitSyncStatus | null>(null);
  const [gitSyncBusy, setGitSyncBusy] = useState(false);
  const [gitSyncMenuOpen, setGitSyncMenuOpen] = useState(false);
  const [tunnels, setTunnels] = useState<TunnelProfileView[]>([]);
  const [showTunnelModal, setShowTunnelModal] = useState(false);
  const [tunnelSnoozeUntil, setTunnelSnoozeUntil] = useState<number>(() => {
    try {
      return Number(localStorage.getItem('aicli_tunnel_snooze_until')) || 0;
    } catch {
      return 0;
    }
  });
  const [showPicker, setShowPicker] = useState(false);

  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => [
    createEmptyTab((localStorage.getItem('aicli_selected_cli') as CliId) || 'codex', ''),
  ]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [splitTabId, setSplitTabId] = useState<string | null>(null);
  const [codeDrawerTabRequest, setCodeDrawerTabRequest] = useState<{ tab: 'files' | 'git' | 'browser'; tick: number }>({
    tab: 'files',
    tick: 0,
  });
  const [tabsRestored, setTabsRestored] = useState(false);
  const tabTrackRef = useRef<HTMLDivElement>(null);
  const [tabTrackWidth, setTabTrackWidth] = useState<number | null>(null);
  useEffect(() => {
    const track = tabTrackRef.current;
    if (!track) return;
    const measure = () => setTabTrackWidth(track.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    measure();
    return () => observer.disconnect();
  }, [tabsRestored]);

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
  const shellActive = isShellCli(activeTab.session?.cli ?? activeTab.cli);
  const structuredCards = activeTab.structuredCards;
  const agyConversationId = activeTab.agyConversationId;
  const activeChatId = chatIdOf(activeTab, selectedCli);

  const updateTab = useCallback(
    (tabId: string, updater: Partial<WorkspaceTab> | ((prev: WorkspaceTab) => WorkspaceTab)) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx < 0) return prev;
        const current = prev[idx];
        const next =
          typeof updater === 'function'
            ? updater(current)
            : (Object.keys(updater) as Array<keyof WorkspaceTab>).every((k) => Object.is(current[k], updater[k]))
              ? current
              : { ...current, ...updater };
        // Keep the same reference when nothing changed so React can skip re-rendering the whole app
        if (next === current) return prev;
        const copy = prev.slice();
        copy[idx] = next;
        return copy;
      });
    },
    []
  );

  const setSelectedCli = useCallback(
    (cli: CliId) => updateTab(activeTab.id, isShellCli(cli) ? { cli, viewMode: 'terminal' } : { cli }),
    [activeTab.id, updateTab]
  );
  const [administratorTab, setAdministratorTab] = useState<string | null>(null);
  const [elevationPendingTab, setElevationPendingTab] = useState<string | null>(null);
  const [elevationResults, setElevationResults] = useState<Record<string, { message: string; verified?: boolean; error?: boolean }>>({});
  const [preparingSystemTabs, setPreparingSystemTabs] = useState<ReadonlySet<string>>(new Set());
  const [systemWorkspaceErrors, setSystemWorkspaceErrors] = useState<Record<string, string>>({});

  const setWorkspacePath = useCallback(
    (nextPath: string) =>
      updateTab(activeTab.id, (prev) =>
        prev.workspacePath === nextPath
          ? prev
          : // A chat can only be resumed from the folder it was started in
            { ...prev, projectBeforeSystem: undefined, workspacePath: nextPath, agyConversationId: '', claudeConversationId: '', codexConversationId: '' }
      ),
    [activeTab.id, updateTab]
  );
  const setSession = useCallback(
    (nextSession: SessionInfo | null) => updateTab(activeTab.id, { session: nextSession, controllerReady: false, takenOver: false }),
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
        controllerReady: false,
        reconnectKey: typeof updater === 'function' ? updater(prev.reconnectKey) : updater,
      })),
    [activeTab.id, updateTab]
  );
  const setTakenOver = useCallback(
    (nextTakenOver: boolean) => updateTab(activeTab.id, { takenOver: nextTakenOver }),
    [activeTab.id, updateTab]
  );
  const setViewMode = useCallback(
    (updater: WorkspaceTab['viewMode'] | ((mode: WorkspaceTab['viewMode']) => WorkspaceTab['viewMode'])) =>
      updateTab(activeTab.id, (prev) => ({
        ...prev,
        viewMode: isShellCli(prev.session?.cli ?? prev.cli)
          ? 'terminal'
          : typeof updater === 'function' ? updater(prev.viewMode) : updater,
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

  /**
   * Notes which chat a terminal is writing to, so a restart opens it again. Returns that chat, '' for a new one.
   * `fresh` is for the moment before the terminal is closed: it looks again, but never holds that up for long.
   */
  const rememberChat = useCallback(
    async (tab: WorkspaceTab, fresh = false): Promise<string> => {
      const live = tab.session;
      if (!live || !isChatCli(live.cli)) return chatIdOf(tab, live?.cli ?? tab.cli);
      const cli = live.cli;
      const found = await Promise.race([
        api.getLiveContext(live.sessionId, fresh).catch(() => null),
        new Promise<null>((resolve) => window.setTimeout(resolve, 3000, null)),
      ]);
      const id = found?.session?.id ?? (found?.empty ? '' : null);
      if (id === null) return chatIdOf(tab, cli);
      updateTab(tab.id, (prev) =>
        prev.session?.sessionId === live.sessionId && chatIdOf(prev, cli) !== id ? { ...prev, ...withChatId(cli, id) } : prev
      );
      return id;
    },
    [updateTab]
  );
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  useEffect(() => {
    if (!tabsRestored) return;
    // Every tab, not only the visible one: the server or the machine may stop without warning.
    const note = () => {
      for (const tab of tabsRef.current) {
        if (tab.session && tab.sessionState !== 'exited' && isChatCli(tab.session.cli)) void rememberChat(tab);
      }
    };
    note();
    const timer = window.setInterval(note, 10_000);
    return () => window.clearInterval(timer);
  }, [tabsRestored, rememberChat]);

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
  const [cliSettingsTab, setCliSettingsTab] = useState<'claude' | 'codex' | 'agy' | 'custom' | 'skills' | 'mcp' | `custom:${string}`>('claude');
  const [showSharedContext, setShowSharedContext] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  const [showLayouts, setShowLayouts] = useState(false);
  const [showGitManager, setShowGitManager] = useState(false);
  const [showCodePane, setShowCodePane] = useState(false);
  const [ideWidthPct, setIdeWidthPct] = useState<number>(loadIdeWidthPct);
  const [ideSide, setIdeSide] = useState<'left' | 'right'>(loadIdeSide);
  const [ideTreeOnly, setIdeTreeOnly] = useState<boolean>(loadIdeTreeOnly);
  const [ideTreeOnlyWidthPx, setIdeTreeOnlyWidthPx] = useState<number>(loadIdeTreeOnlyWidth);
  const workspaceSplitRef = useRef<HTMLDivElement | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [convModal, setConvModal] = useState<{
    type: 'rename' | 'detail' | 'delete' | 'delete-all' | 'manage';
    id: string;
    title: string;
    ids?: string[];
    detail?: {
      id: string;
      title: string;
      workspace?: string;
      workspacePaths?: string[];
      modified?: string;
      status?: string;
      size?: string;
      pinned?: boolean;
      preview?: string;
    } | null;
    loading?: boolean;
  } | null>(null);
  const [convRenameDraft, setConvRenameDraft] = useState('');
  const [convActionBusy, setConvActionBusy] = useState(false);
  const [convSelectedIds, setConvSelectedIds] = useState<string[]>([]);
  const [convManageFilter, setConvManageFilter] = useState('');
  const [convManageTab, setConvManageTab] = useState<'active' | 'trash'>('active');
  const [trashedConvs, setTrashedConvs] = useState<TrashedConversationItem[]>([]);
  const [convManageErr, setConvManageErr] = useState<string | null>(null);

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
  const pendingStructuredByTabRef = useRef<Map<string, { chunks: string[]; chars: number }>>(new Map());
  const terminalReadersByTabRef = useRef<Map<string, () => string>>(new Map());
  const structuredFlushTimersRef = useRef<Map<string, number>>(new Map());
  const visibleStructuredTabsRef = useRef<Set<string>>(new Set());
  visibleStructuredTabsRef.current = new Set(
    tabs
      .filter(t => t.viewMode !== 'terminal' && !isShellCli(t.session?.cli ?? t.cli) && (t.id === activeTab.id || t.id === splitTabId))
      .map((t) => t.id)
  );
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const activeTabIdRef = useRef(activeTab.id);
  activeTabIdRef.current = activeTab.id;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [telegramStatus, setTelegramStatus] = useState<TelegramBridgeStatus | null>(null);
  const [showTelegramModal, setShowTelegramModal] = useState(false);
  const [showLogsModal, setShowLogsModal] = useState(false);
  const [showInsights, setShowInsights] = useState(false);
  const [insightChat, setInsightChat] = useState<InsightSessionItem | null>(null);
  const closeInsights = useCallback(() => {
    setShowInsights(false);
    setInsightChat(null);
  }, []);
  const [appearance, setAppearance] = useState<TerminalAppearance>(() => loadTerminalAppearance());
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    () => (localStorage.getItem('aicli_perm_mode') as PermissionMode) || 'default'
  );
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    () => (localStorage.getItem('aicli_reasoning_effort') as ReasoningEffort) || 'default'
  );
  const [agyModel, setAgyModel] = useState<string>(() => localStorage.getItem('aicli_agy_model') || '');
  const [selectedCliModels, setSelectedCliModels] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('aicli_cli_models');
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [agyModels, setAgyModels] = useState<AgyModelItem[]>([]);
  const [agyAccount, setAgyAccount] = useState<AgyAccountStatus | null>(null);
  const lastAgyRefreshRef = useRef<number>(0);
  const [agyConversations, setAgyConversations] = useState<AgyConversationItem[]>([]);
  const [savedChats, setSavedChats] = useState<Record<string, SavedChatItem[]>>({});
  const [filterConvByWorkspace, setFilterConvByWorkspace] = useState(true);
  const [cliModels, setCliModels] = useState<{ codex: string; claude: string }>({ codex: '', claude: '' });

  const [latestClaudeModels, setLatestClaudeModels] = useState<Record<string, string>>({});
  const [codexModels, setCodexModels] = useState<string[]>([]);
  const refreshCliModels = useCallback(() => {
    api
      .getCliSettings()
      .then((s) => {
        setCodexModels(s.codex.models ?? []);
        setLatestClaudeModels(s.claude.latestModels ?? {});
        setCliModels({
          codex: s.codex.model || '',
          claude: s.claude.model || '',
        });
      })
      .catch(() => {});
  }, []);

  const terminalSendersByTabRef = useRef<Map<string, PromptSender>>(new Map());
  const terminalRawSendersByTabRef = useRef<Map<string, QuickSender>>(new Map());
  const [quickNotice, setQuickNotice] = useState<{ sessionId: string; message: string } | null>(null);
  useEffect(() => {
    if (!quickNotice) return;
    const timer = window.setTimeout(() => setQuickNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [quickNotice]);
  const [menus, setMenus] = useState<Record<string, ActiveMenu | null>>({});
  useEffect(() => {
    const timers = structuredFlushTimersRef.current;
    return () => { timers.forEach(id => window.clearTimeout(id)); timers.clear(); };
  }, []);
  const [composerDraftInjection, setComposerDraftInjection] = useState<{ id: number; text: string } | null>(null);
  const draftInjectSeqRef = useRef(0);
  const [dueGitSchedule, setDueGitSchedule] = useState<GitScheduleStatusView | null>(null);
  const [dueGitCommitDraft, setDueGitCommitDraft] = useState('');
  const [dueGitBusy, setDueGitBusy] = useState(false);
  const autoRunSlotRef = useRef<string | null>(null);

  useEffect(() => {
    if (!tokenReady || !workspacePath) {
      setDueGitSchedule(null);
      return;
    }
    let cancelled = false;
    const checkSchedule = async () => {
      try {
        const res = await api.getDueGitSchedule(workspacePath);
        if (cancelled) return;
        if (!res.dueAction) {
          setDueGitSchedule(null);
          return;
        }
        if (res.config.mode === 'auto') {
          if (autoRunSlotRef.current === res.dueAction.slotKey) return;
          autoRunSlotRef.current = res.dueAction.slotKey;
          const runRes = await api.runGitSchedule({
            workspace: workspacePath,
            kind: res.dueAction.kind,
            commitMessage: res.config.commitMessage,
            slotKey: res.dueAction.slotKey,
          });
          if (cancelled) return;
          if (runRes.ok) {
            setInfoMsg(`Lịch Git tự động (${res.dueAction.kind.toUpperCase()}): ${runRes.message}`);
          } else {
            setBannerMsg(`Lịch Git tự động (${res.dueAction.kind.toUpperCase()}) lỗi: ${runRes.message}`);
          }
          return;
        }
        setDueGitCommitDraft((prev) => prev || res.config.commitMessage);
        setDueGitSchedule(res);
      } catch {
        // Ignore schedule polling error
      }
    };
    void checkSchedule();
    const timer = window.setInterval(() => void checkSchedule(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tokenReady, workspacePath]);
  const terminalSenderRef = useMemo(
    () => ({
      get current(): PromptSender | null {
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

    const showStartupError = (err: Error) => {
      setAuthError(
        err.message === 'UNAUTHORIZED_TOKEN'
          ? 'Token đã hết hạn (server có thể đã khởi động lại). Vui lòng mở lại URL mới từ console.'
          : String(err.message)
      );
    };

    // Restoring replaces every tab and saved preference, so the page stays closed until it is done.
    // The CLI check starts each CLI and can take seconds, so it must not hold this up.
    Promise.all([api.getConfig(), api.listSessions()])
      .then(([cfg, sessRes]) => {
        setRecentWorkspaces(cfg.recentWorkspaces);
        if (cfg.defaultCli) {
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
        refreshCliModels();
        api.getTelegramStatus().then(setTelegramStatus).catch(() => {});
        const restored = restoreTabsState(
          sessRes.sessions,
          cfg.defaultCli || (localStorage.getItem('aicli_selected_cli') as CliId) || 'codex',
          cfg.recentWorkspaces[0] || ''
        );
        setTabs(restored.tabs);
        setActiveTabId(restored.activeTabId);
        setSplitTabId(restored.splitTabId);
        setTabsRestored(true);
      })
      .catch(showStartupError);

    api
      .getCliStatus()
      .then((status) => {
        setCliStatus(status);
        if (status.agy?.available) {
          api.getAgyAccount().then(setAgyAccount).catch(() => {});
          api.listAgyModels().then((r) => setAgyModels(r.models)).catch(() => {});
        }
      })
      .catch(showStartupError);
  }, []);

  useEffect(() => {
    if (!tabsRestored) return;
    saveTabsState(tabs, activeTabId, splitTabId);
  }, [tabsRestored, tabs, activeTabId, splitTabId]);

  const changeWorkspaceKind = async (tab: WorkspaceTab, kind: 'project' | 'system') => {
    setSystemWorkspaceErrors(previous => ({ ...previous, [tab.id]: '' }));
    if (kind === 'project') {
      const project = tab.projectBeforeSystem;
      if (!project) return;
      updateTab(tab.id, previous => ({
        ...previous,
        ...project,
        projectBeforeSystem: undefined,
      }));
      return;
    }

    setPreparingSystemTabs(previous => new Set(previous).add(tab.id));
    try {
      const { workspacePath: systemPath } = await api.prepareSystemWorkspace();
      updateTab(tab.id, previous => {
        if (previous.session || previous.workspacePath !== tab.workspacePath) return previous;
        return {
          ...previous,
          projectBeforeSystem: {
            cli: previous.cli,
            workspacePath: previous.workspacePath,
            agyConversationId: previous.agyConversationId,
            claudeConversationId: previous.claudeConversationId,
            codexConversationId: previous.codexConversationId,
            tunnelId: previous.tunnelId,
          },
          workspacePath: systemPath,
          cli: cliStatus?.['shell-powershell']?.available ? 'shell-powershell' : previous.cli,
          viewMode: 'terminal',
          agyConversationId: '',
          claudeConversationId: '',
          codexConversationId: '',
          tunnelId: '',
        };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setSystemWorkspaceErrors(previous => ({
        ...previous,
        [tab.id]: message === 'HTTP_404'
          ? 'Máy chủ cần được khởi động lại để hỗ trợ workspace Hệ thống.'
          : message || 'Không chuẩn bị được workspace Hệ thống.',
      }));
    } finally {
      setPreparingSystemTabs(previous => {
        const next = new Set(previous);
        next.delete(tab.id);
        return next;
      });
    }
  };

  const launchAdministrator = async (tab: WorkspaceTab) => {
    if (!isShellCli(tab.cli) || !tab.workspacePath || elevationPendingTab) return;
    setElevationPendingTab(tab.id);
    setElevationResults(previous => ({ ...previous, [tab.id]: { message: 'Đang chờ xác nhận UAC của Windows…' } }));
    try {
      const result = await api.openElevatedShell(tab.cli, tab.workspacePath);
      const verified = result.status === 'opened' && result.elevated;
      setElevationResults(previous => ({
        ...previous,
        [tab.id]: { verified, message: verified
          ? 'Đã xác nhận quyền Administrator và mở shell trong cửa sổ Windows. Bạn có thể đóng shell từ cửa sổ đó.'
          : 'Yêu cầu UAC đã hủy.' },
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setElevationResults(previous => ({
        ...previous,
        [tab.id]: { error: true, message: message === 'HTTP_404'
          ? 'Máy chủ cần được khởi động lại để hỗ trợ mở shell Administrator.'
          : message || 'Không mở được shell Administrator.' },
      }));
    } finally {
      setElevationPendingTab(null);
      setAdministratorTab(previous => previous === tab.id ? null : previous);
    }
  };

  const handleNewTab = useCallback(() => {
    const project = activeTab.projectBeforeSystem ?? activeTab;
    const newTab = createEmptyTab(project.cli, project.workspacePath);
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, [activeTab.cli, activeTab.workspacePath, activeTab.projectBeforeSystem]);

  const handleCloseTab = useCallback(
    async (tabId: string) => {
      const target = tabs.find((t) => t.id === tabId);
      if (target?.session && target.sessionState !== 'exited') {
        await api.killSession(target.session.sessionId).catch(() => {});
      }
      window.clearTimeout(structuredFlushTimersRef.current.get(tabId));
      structuredFlushTimersRef.current.delete(tabId);
      pendingStructuredByTabRef.current.delete(tabId);
      terminalSendersByTabRef.current.delete(tabId);
      terminalRawSendersByTabRef.current.delete(tabId);
      terminalReadersByTabRef.current.delete(tabId);
      if (target?.session) {
        try { sessionStorage.removeItem('aicli.draft.' + target.session.sessionId); } catch { /* unavailable */ }
      }
      setMenus(prev => { const next = { ...prev }; delete next[tabId]; return next; });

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
      setGitSyncStatus(null);
      return;
    }
    let cancelled = false;
    api
      .getGitSyncStatus(workspacePath, false)
      .then((res) => {
        if (cancelled) return;
        setGitBranch(res.branch);
        setGitSyncStatus(res);
      })
      .catch(() => {
        if (cancelled) return;
        setGitBranch(null);
        setGitSyncStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [tokenReady, workspacePath, session?.sessionId]);

  const missingTunnel = (tab: WorkspaceTab) =>
    Boolean(tab.tunnelId && !tunnels.some(tunnel => tunnel.id === tab.tunnelId));

  const refreshTunnels = useCallback(() => {
    if (!tokenReady) return;
    api
      .listTunnels()
      .then((res) => setTunnels(Array.isArray(res?.tunnels) ? res.tunnels : []))
      .catch(() => {});
  }, [tokenReady]);

  useEffect(() => {
    refreshTunnels();
  }, [refreshTunnels]);

  const handleQuickGitSync = async (action: 'fetch' | 'pull' | 'push') => {
    if (!workspacePath || gitSyncBusy) return;
    setGitSyncBusy(true);
    try {
      const res = await api.runGitSyncAction(workspacePath, action);
      setGitSyncStatus(res.status);
      setGitBranch(res.status.branch);
      setGitSyncMenuOpen(false);
    } catch (e) {
      setBannerMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setGitSyncBusy(false);
    }
  };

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
    const isBuiltin = id === 'codex' || id === 'claude' || id === 'agy';
    return {
      value: id,
      label: getCliLabel(id),
      group: isShellCli(id) ? 'Terminal thuần' : isBuiltin ? 'CLI mặc định' : 'Custom CLI',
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

  const estimateInitialTerminalDims = (): { cols: number; rows: number } => {
    const known = activeTab.dims || tabs.find((t) => t.dims)?.dims;
    if (known && known.cols >= 40 && known.rows >= 12) {
      return known;
    }
    const stageEl = document.querySelector('.terminal-stage') as HTMLElement | null;
    const availW = stageEl ? Math.max(320, stageEl.clientWidth - 48) : Math.max(480, window.innerWidth - 320);
    const availH = stageEl ? Math.max(200, stageEl.clientHeight - 130) : Math.max(260, window.innerHeight - 240);
    const charW = Math.max(6, appearance.fontSize * 0.602);
    const lineH = Math.max(14, appearance.fontSize * 1.35);
    const cols = Math.max(40, Math.min(260, Math.floor(availW / charW) - 1));
    const rows = Math.max(12, Math.min(120, Math.floor(availH / lineH)));
    return { cols, rows };
  };

  const handleStart = async (skipHandoff = false) => {
    if (administratorTab === activeTab.id && isShellCli(activeTab.cli)) {
      await launchAdministrator(activeTab);
      return;
    }
    if (missingTunnel(activeTab)) return;
    if (elevationResults[activeTab.id]) {
      setElevationResults(previous => {
        const next = { ...previous };
        delete next[activeTab.id];
        return next;
      });
    }
    if (!workspacePath) {
      setShowPicker(true);
      return;
    }
    setBannerMsg(null);
    const activeConv = skipHandoff ? '' : activeChatId;

    setTakenOver(false);
    setStructuredCards([]);
    pendingStructuredByTabRef.current.delete(activeTab.id);
    try {
      const activeModel = selectedCli === 'agy' ? agyModel : (selectedCliModels[selectedCli] || '');
      const initDims = estimateInitialTerminalDims();
      const res = await api.createSession(selectedCli, workspacePath, initDims.cols, initDims.rows, {
        model: activeModel || undefined,
        permissionMode,
        reasoningEffort,
        conversationId: activeConv || undefined,
        tunnelId: activeTab.tunnelId || undefined,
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
    const wasActive = Boolean(session && sessionState !== 'exited');
    const changed = next !== permissionMode;
    setPermissionMode(next);
    localStorage.setItem('aicli_perm_mode', next);
    await api.savePreferences({ permissionMode: next }).catch((err) => {
      setBannerMsg(`Lưu cấu hình thất bại: ${err.message}`);
    });
    if (wasActive && changed) {
      void handleRestart(undefined, false, undefined, next);
    }
  };

  const handleConfirmFullAccess = async () => {
    const wasActive = Boolean(session && sessionState !== 'exited');
    setConfirmAction(null);
    setPermissionMode('full-access');
    localStorage.setItem('aicli_perm_mode', 'full-access');
    await api.savePreferences({ permissionMode: 'full-access' }).catch((err) => {
      setBannerMsg(`Lưu cấu hình thất bại: ${err.message}`);
    });
    if (wasActive) {
      void handleRestart(undefined, false, undefined, 'full-access');
    }
  };

  const handleEffortChange = async (next: ReasoningEffort) => {
    setReasoningEffort(next);
    localStorage.setItem('aicli_reasoning_effort', next);
    await api.savePreferences({ reasoningEffort: next }).catch((err) => {
      setBannerMsg(`Lưu cấu hình thất bại: ${err.message}`);
    });
  };

  const getModelIcon = (idOrLabel: string) => {
    const lower = idOrLabel.toLowerCase();
    if (lower.includes('gemini') || lower.includes('google')) {
      return <GoogleStarIcon size={13} />;
    }
    if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) {
      return <ClaudeBrandIcon size={13} />;
    }
    return <CpuIcon size={12} />;
  };

  const getModelToneClass = (idOrLabel: string) => {
    const lower = idOrLabel.toLowerCase();
    if (lower.includes('gemini') || lower.includes('google')) return 'model-tone-google';
    if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) {
      return 'model-tone-claude';
    }
    if (lower.includes('gpt') || lower.includes('codex') || lower.startsWith('o3') || lower.startsWith('o4')) {
      return 'model-tone-openai';
    }
    return 'model-tone-default';
  };

  const getModelGroup = (idOrLabel: string): { group: string; rank: number } => {
    const lower = idOrLabel.toLowerCase();
    if (lower.includes('neon')) return { group: 'Google · Neon', rank: 1 };
    if (lower.includes('hydrogen')) return { group: 'Google · Hydrogen', rank: 2 };
    if (lower.includes('carbon')) return { group: 'Google · Carbon', rank: 3 };
    if (lower.includes('gemini') || lower.includes('google')) return { group: 'Google · Gemini', rank: 4 };
    if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) {
      return { group: 'Claude', rank: 5 };
    }
    if (lower.includes('gpt') || lower.includes('codex') || lower.startsWith('o3') || lower.startsWith('o4')) {
      return { group: 'OpenAI / Codex', rank: 6 };
    }
    return { group: 'Khác', rank: 7 };
  };

  const getModelIconByGroup = (idOrLabel: string, rank: number) => {
    if (rank <= 4) return <GoogleStarIcon size={13} />;
    return getModelIcon(idOrLabel);
  };

  const getModelToneByGroup = (idOrLabel: string, rank: number) => {
    if (rank <= 4) return 'model-tone-google';
    return getModelToneClass(idOrLabel);
  };

  const splitModelEffort = (label: string): { base: string; effort: string | null } => {
    const parenMatch = label.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    if (parenMatch && parenMatch[1].trim()) {
      return { base: parenMatch[1].trim(), effort: parenMatch[2].trim() };
    }
    const tailMatch = label.match(/^(.*?)\s+(Minimal|Low|Medium|High|Max|Thinking)$/i);
    if (tailMatch && tailMatch[1].trim()) {
      return { base: tailMatch[1].trim(), effort: tailMatch[2].trim() };
    }
    return { base: label.trim(), effort: null };
  };

  const getModelOptionsForCli = (cli: CliId): PillOption<string>[] => {
    if (cli === 'agy') {
      const grouped = new Map<
        string,
        {
          base: string;
          group: string;
          rank: number;
          icon: ReturnType<typeof getModelIconByGroup>;
          toneClass: string;
          variants: Array<{ id: string; label: string; effort: string }>;
        }
      >();

      for (const m of agyModels) {
        const key = `${m.id} ${m.label}`;
        const { group, rank } = getModelGroup(key);
        const { base, effort } = splitModelEffort(m.label);
        const mapKey = `${rank}::${base.toLowerCase()}`;
        const existing = grouped.get(mapKey);
        const variant = { id: m.id, label: m.label, effort: effort || 'Mặc định' };
        if (existing) {
          existing.variants.push(variant);
        } else {
          grouped.set(mapKey, {
            base,
            group,
            rank,
            icon: getModelIconByGroup(key, rank),
            toneClass: getModelToneByGroup(key, rank),
            variants: [variant],
          });
        }
      }

      const sortedGroups = Array.from(grouped.values()).sort((a, b) => a.rank - b.rank);
      const options: PillOption<string>[] = sortedGroups.map((entry) => {
        const activeVariant = entry.variants.find((v) => v.id === agyModel);
        if (entry.variants.length <= 1) {
          const single = entry.variants[0];
          return {
            value: single.id,
            label: single.label,
            icon: entry.icon,
            toneClass: entry.toneClass,
            group: entry.group,
            subOptions: EFFORT_OPTIONS.filter((ef) => ef.value !== 'default').map((ef) => ({
              key: `${single.id}-${ef.value}`,
              label: ef.label,
              active: agyModel === single.id && reasoningEffort === ef.value,
              onSelect: () => {
                void handleModelChange(single.id, 'agy', ef.value);
              },
            })),
          };
        }
        return {
          value: activeVariant ? activeVariant.id : entry.variants[0].id,
          label: activeVariant ? `${entry.base} (${activeVariant.effort})` : entry.base,
          icon: entry.icon,
          toneClass: entry.toneClass,
          group: entry.group,
          subOptions: entry.variants.map((v) => ({
            key: v.id,
            label: v.effort,
            active: v.id === agyModel,
            onSelect: () => {
              void handleModelChange(v.id, 'agy');
            },
          })),
        };
      });

      return [
        { value: '', label: 'Model', icon: <GoogleStarIcon size={13} />, toneClass: 'model-tone-default' },
        ...options,
      ];
    }
    if (cli === 'codex') {
      const ids = new Set(codexModels);
      if (cliModels.codex) ids.add(cliModels.codex);
      if (selectedCliModels.codex) ids.add(selectedCliModels.codex);
      const codexList = [
        { value: '', label: cliModels.codex ? `Mặc định · ${cliModels.codex}` : 'Mặc định', toneClass: 'model-tone-default' },
        ...Array.from(ids, (id) => ({
          value: id, label: id, toneClass: 'model-tone-openai', group: 'OpenAI / Codex',
        })),
      ];
      return codexList.map((item) => ({
        ...item,
        icon: <CpuIcon size={12} />,
        subOptions: EFFORT_OPTIONS.map((ef) => ({
          key: `${item.value || 'default'}-${ef.value}`,
          label: ef.label,
          active: getActiveModelForCli('codex') === item.value && reasoningEffort === ef.value,
          onSelect: () => {
            void handleModelChange(item.value, 'codex', ef.value);
          },
        })),
      }));
    }
    if (cli === 'claude') {
      const claudeList = [
        {
          value: '',
          label: cliModels.claude ? `Mặc định · ${claudeModelLabel(cliModels.claude, latestClaudeModels)}` : 'Mặc định',
          icon: <ClaudeBrandIcon size={13} />,
          toneClass: 'model-tone-default',
        },
        ...CLAUDE_MODEL_ALIASES.map((alias) => ({
          value: alias,
          label: claudeModelLabel(alias, latestClaudeModels),
          icon: <ClaudeBrandIcon size={13} />,
          toneClass: 'model-tone-claude',
          group: 'Claude',
        })),
      ];
      return claudeList.map((item) => ({
        ...item,
        subOptions: EFFORT_OPTIONS.map((ef) => ({
          key: `${item.value || 'default'}-${ef.value}`,
          label: ef.label,
          active: getActiveModelForCli('claude') === item.value && reasoningEffort === ef.value,
          onSelect: () => {
            void handleModelChange(item.value, 'claude', ef.value);
          },
        })),
      }));
    }
    const customModels = cliStatus?.[cli]?.models ?? [];
    const mappedCustom = customModels.map((m) => {
      const { group, rank } = getModelGroup(m);
      return {
        value: m,
        label: m,
        icon: getModelIconByGroup(m, rank),
        toneClass: getModelToneByGroup(m, rank),
        group,
        _rank: rank,
      };
    });
    mappedCustom.sort((a, b) => a._rank - b._rank);
    return [
      { value: '', label: 'Model', icon: <CpuIcon size={12} />, toneClass: 'model-tone-default' },
      ...mappedCustom.map(({ _rank: _, ...opt }) => opt),
    ];
  };

  const getActiveModelForCli = (cli: CliId): string =>
    cli === 'agy' ? agyModel : (selectedCliModels[cli] || '');

  const handleModelChange = async (
    next: string,
    targetCli: CliId = selectedCli,
    nextEffort: ReasoningEffort = reasoningEffort
  ) => {
    const wasActive = Boolean(session && sessionState !== 'exited');
    const prevModel = getActiveModelForCli(targetCli);
    const changed = next !== prevModel || nextEffort !== reasoningEffort;
    if (nextEffort !== reasoningEffort) void handleEffortChange(nextEffort);
    if (targetCli === 'agy') {
      setAgyModel(next);
      localStorage.setItem('aicli_agy_model', next);
      await api.savePreferences({ agyModel: next }).catch(() => {});
    } else {
      const nextMap = { ...selectedCliModels, [targetCli]: next };
      setSelectedCliModels(nextMap);
      try {
        localStorage.setItem('aicli_cli_models', JSON.stringify(nextMap));
      } catch {
        // ignore storage error
      }
    }
    if (wasActive && changed && targetCli === selectedCli) {
      void handleRestart(undefined, false, targetCli, undefined, next, nextEffort);
    }
  };

  const handleAgyModelChange = (next: string) => handleModelChange(next, 'agy');

  const handleConfirmKill = async () => {
    setConfirmAction(null);
    if (!session) return;
    try {
      await rememberChat(activeTab, true);
      await api.killSession(session.sessionId);
      setSession(null);
      setSessionState(null);
      setDims(null);
    } catch (err) {
      setBannerMsg(`Lỗi khi đóng phiên: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRestart = async (
    overrideConversationId?: string,
    skipHandoff = false,
    overrideCli?: CliId,
    overridePermissionMode?: PermissionMode,
    overrideModel?: string,
    targetEffort: ReasoningEffort = reasoningEffort
  ) => {
    if (restarting) return;
    if (!workspacePath) {
      setShowPicker(true);
      return;
    }
    const targetCli = overrideCli ?? selectedCli;
    const targetPerm = overridePermissionMode ?? permissionMode;
    const targetModel = overrideModel !== undefined ? overrideModel : getActiveModelForCli(targetCli);
    if (missingTunnel(activeTab)) {
      setShowTunnelModal(true);
      return;
    }
    setRestarting(true);
    setBannerMsg(null);

    try {
      setTakenOver(false);
      setStructuredCards([]);
      pendingStructuredByTabRef.current.delete(activeTab.id);
      const running = session && sessionState !== 'exited' ? await rememberChat(activeTab, true) : null;
      const targetConv = skipHandoff
        ? ''
        : overrideConversationId ??
          (running !== null && session?.cli === targetCli ? running : chatIdOf(activeTab, targetCli));
      if (session) {
        await api.killSession(session.sessionId).catch(() => {});
        setSession(null);
        setSessionState(null);
        setDims(null);
      }
      const initDims = estimateInitialTerminalDims();
      const res = await api.createSession(targetCli, workspacePath, initDims.cols, initDims.rows, {
        model: targetModel || undefined,
        permissionMode: targetPerm,
        reasoningEffort: targetEffort,
        conversationId: targetConv || undefined,
        tunnelId: activeTab.tunnelId || undefined,
      });
      if (isChatCli(targetCli)) updateTab(activeTab.id, withChatId(targetCli, targetConv));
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
    if (isSessionActive && selectedCli === 'agy') {
      void handleRestart(nextConvId);
    }
  };

  const handleSavedChatChange = (tab: WorkspaceTab, cli: ChatCli, nextConvId: string) => {
    setActiveTabId(tab.id);
    updateTab(tab.id, withChatId(cli, nextConvId));
    if (tab.id === activeTab.id && session && sessionState !== 'exited') {
      void handleRestart(nextConvId);
    }
  };

  const renderSavedChatSelect = (tab: WorkspaceTab, cli: ChatCli, label: string) => {
    const items = savedChats[`${cli}:${tab.workspacePath}`] ?? [];
    const selected = chatIdOf(tab, cli);
    const name = cli === 'claude' ? 'Claude' : 'Codex';
    return (
      <PillSelect
        icon={<FileTextIcon size={12} />}
        label={label}
        value={selected}
        options={[
          { value: '', label: 'Phiên mới' },
          // The list may still be loading right after a page reload
          ...(selected && !items.some((c) => c.id === selected)
            ? [{ value: selected, label: `[${name}] ${selected.slice(0, 8)}` }]
            : []),
          ...items.map((c) => ({
            value: c.id,
            label: `[${name}] ${c.title}`,
            group: `Phiên ${name} của workspace`,
            description: `${c.size} · ${c.modified}`,
          })),
        ]}
        disabled={restarting}
        variant="ghost"
        searchable
        searchPlaceholder={`Tìm phiên ${name}...`}
        title={`Chọn phiên ${name} đã lưu của workspace này để mở lại`}
        onOpen={() => refreshSavedChats(cli, tab.workspacePath)}
        onChange={(next) => handleSavedChatChange(tab, cli, next)}
      />
    );
  };

  const handleOpenConvRename = (id: string) => {
    const found = agyConversations.find((c) => c.id === id);
    const title = found?.title || id.slice(0, 8);
    setConvRenameDraft(title);
    setConvModal({ type: 'rename', id, title });
  };

  const handleOpenConvDetail = async (id: string) => {
    const found = agyConversations.find((c) => c.id === id);
    const title = found?.title || id.slice(0, 8);
    setConvModal({ type: 'detail', id, title, detail: null, loading: true });
    try {
      const detail = await api.getAgyConversationDetail(id);
      setConvModal({ type: 'detail', id, title: detail.title, detail, loading: false });
    } catch (err) {
      setConvModal(null);
      setBannerMsg(`Không thể xem chi tiết phiên: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenConvDelete = (id: string) => {
    const found = agyConversations.find((c) => c.id === id);
    const title = found?.title || id.slice(0, 8);
    setConvModal({ type: 'delete', id, title });
  };

  const handleOpenConvDeleteAll = () => {
    const ids = visibleAgyConversations.map((c) => c.id).filter(Boolean);
    if (ids.length === 0) return;
    setConvModal({
      type: 'delete-all',
      id: 'all',
      ids,
      title: currentWorkspaceName || 'workspace hiện tại',
    });
  };

  const refreshTrashedConvs = useCallback(() => {
    if (!tokenReady || !cliStatus?.agy?.available) return;
    api
      .listTrashedAgyConversations()
      .then((res) => setTrashedConvs(Array.isArray(res?.items) ? res.items : []))
      .catch(() => {});
  }, [tokenReady, cliStatus?.agy?.available]);

  const handleOpenConvManage = (initialTab: 'active' | 'trash' = 'active') => {
    setConvSelectedIds([]);
    setConvManageFilter('');
    setConvManageErr(null);
    setConvManageTab(initialTab);
    refreshTrashedConvs();
    setConvModal({
      type: 'manage',
      id: 'manage',
      title: currentWorkspaceName || 'Tất cả workspace',
    });
  };

  const handleDeleteSelectedConvs = async () => {
    if (convSelectedIds.length === 0) return;
    const targetIds = [...convSelectedIds];
    setConvActionBusy(true);
    setConvManageErr(null);
    try {
      const res = await api.deleteAgyConversationsBatch(targetIds);
      if (res.count === 0) {
        setConvManageErr('Không tìm thấy tệp phiên chat trên ổ đĩa để chuyển vào thùng rác (có thể phiên đã bị xóa trước đó hoặc chỉ nằm trong bộ nhớ tạm IDE).');
        refreshAgyConversations();
        return;
      }
      const deletedSet = new Set(res.deletedIds);
      setTabs((prev) =>
        prev.map((t) =>
          t.agyConversationId && deletedSet.has(t.agyConversationId)
            ? { ...t, agyConversationId: '' }
            : t
        )
      );
      setConvSelectedIds([]);
      refreshTrashedConvs();
      refreshAgyConversations();
      setInfoMsg(`Đã chuyển ${res.count} phiên chat vào Thùng rác 30 ngày.`);
      setConvModal(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const friendly =
        msg === 'API_ROUTE_NOT_FOUND' || msg.includes('404')
          ? 'Server đang chạy bản cũ chưa có API mới. Hãy khởi động lại server AICliStudio (Restart Server) rồi thử lại.'
          : msg;
      setConvManageErr(friendly);
      setBannerMsg(`Xóa phiên đã chọn thất bại: ${friendly}`);
    } finally {
      setConvActionBusy(false);
    }
  };

  const handleSaveConvRename = async () => {
    if (!convModal || convModal.type !== 'rename') return;
    setConvActionBusy(true);
    try {
      await api.renameAgyConversation(convModal.id, convRenameDraft);
      setConvModal(null);
      refreshAgyConversations();
    } catch (err) {
      setBannerMsg(`Đổi tên phiên thất bại: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setConvActionBusy(false);
    }
  };

  const handleConfirmConvDelete = async () => {
    if (!convModal || convModal.type !== 'delete') return;
    const targetId = convModal.id;
    setConvActionBusy(true);
    try {
      await api.deleteAgyConversation(targetId);
      setTabs((prev) =>
        prev.map((t) => (t.agyConversationId === targetId ? { ...t, agyConversationId: '' } : t))
      );
      setConvModal(null);
      refreshTrashedConvs();
      refreshAgyConversations();
    } catch (err) {
      setBannerMsg(`Xóa phiên thất bại: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setConvActionBusy(false);
    }
  };

  const handleConfirmConvDeleteAll = async () => {
    if (!convModal || convModal.type !== 'delete-all' || !convModal.ids?.length) return;
    setConvActionBusy(true);
    try {
      const res = await api.deleteAgyConversationsBatch(convModal.ids);
      if (res.count === 0) {
        setConvModal(null);
        setBannerMsg('Không có phiên chat nào được chuyển vào Thùng rác (có thể đã bị xóa trước đó).');
        refreshAgyConversations();
        return;
      }
      const deletedSet = new Set(res.deletedIds);
      setTabs((prev) =>
        prev.map((t) =>
          t.agyConversationId && deletedSet.has(t.agyConversationId)
            ? { ...t, agyConversationId: '' }
            : t
        )
      );
      setConvModal(null);
      setInfoMsg(`Đã chuyển ${res.count} phiên chat vào Thùng rác 30 ngày.`);
      refreshTrashedConvs();
      refreshAgyConversations();
    } catch (err) {
      setBannerMsg(`Xóa tất cả phiên thất bại: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setConvActionBusy(false);
    }
  };

  const handleReorderTabs = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    setTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.id === sourceId);
      const toIdx = prev.findIndex((t) => t.id === targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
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
        setInfoMsg(`Đã hoàn tác mã nguồn về checkpoint: "${res.restoredLabel ?? 'Trước đó'}". Muốn lấy lại bản vừa hoàn tác, mở /timeline.`);
      } else {
        setInfoMsg('Chưa có thay đổi hoặc checkpoint trước đó để hoàn tác.');
      }
    } catch (err) {
      setBannerMsg(`Hoàn tác thất bại: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const flushStructuredChunksForTab = useCallback(
    (tabId: string) => {
      const timer = structuredFlushTimersRef.current.get(tabId);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        structuredFlushTimersRef.current.delete(tabId);
      }
      const queue = pendingStructuredByTabRef.current.get(tabId);
      if (!queue) return;
      pendingStructuredByTabRef.current.delete(tabId);
      const batch = queue.chunks.join('');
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
      let queue = pendingStructuredByTabRef.current.get(tabId);
      if (!queue) {
        queue = { chunks: [], chars: 0 };
        pendingStructuredByTabRef.current.set(tabId, queue);
      }
      queue.chunks.push(chunk);
      queue.chars += chunk.length;
      if (queue.chunks.length > 1000 || queue.chars > 1_000_000) {
        queue.chunks = queue.chunks.slice(-Math.min(600, Math.max(1, Math.floor(queue.chunks.length / 2))));
        queue.chars = queue.chunks.reduce((sum, c) => sum + c.length, 0);
      }
      // Only touch React state while the structured log is on screen; otherwise keep buffering in the ref
      if (visibleStructuredTabsRef.current.has(tabId) && !structuredFlushTimersRef.current.has(tabId)) {
        structuredFlushTimersRef.current.set(
          tabId,
          window.setTimeout(() => flushStructuredChunksForTab(tabId), 180)
        );
      }
    },
    [flushStructuredChunksForTab]
  );

  useEffect(() => {
    if (visibleStructuredTabsRef.current.has(activeTab.id)) {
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
    if (splitTabId && visibleStructuredTabsRef.current.has(splitTabId)) {
      flushStructuredChunksForTab(splitTabId);
    }
  }, [splitTabId, flushStructuredChunksForTab]);

  const hasSessionRef = useRef(false);
  hasSessionRef.current = Boolean(session);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.key.toLowerCase() === 'm') {
        if (hasSessionRef.current) {
          ev.preventDefault();
          setViewMode((m) => (m === 'terminal' ? 'structured' : 'terminal'));
        }
        return;
      }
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

  // With many tabs open the active one can sit outside the scrolled tab bar.
  useEffect(() => {
    document.querySelector('.tabbar-item.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [activeTabId]);

  const conversationRequest = useRef(0);
  const refreshAgyConversations = useCallback(() => {
    const request = ++conversationRequest.current;
    // Listing starts the Agy CLI, which takes seconds, and only Agy tabs show the list.
    if (!tokenReady || selectedCli !== 'agy' || !cliStatus?.agy?.available) return () => {};
    setAgyConversations([]);
    api
      .listAgyConversations({
        workspace: workspacePath || undefined,
        includeAll: !filterConvByWorkspace,
      })
      .then((r) => {
        if (request !== conversationRequest.current) return;
        setAgyConversations(r.conversations);
        setAgyConversationId((prev) =>
          prev && !r.conversations.some((c) => c.id === prev) ? '' : prev
        );
      })
      .catch(() => {
        if (request === conversationRequest.current) setAgyConversations([]);
      });
    return () => {
      conversationRequest.current++;
    };
  }, [tokenReady, selectedCli, cliStatus?.agy?.available, workspacePath, filterConvByWorkspace]);

  const refreshSavedChats = useCallback(
    (cli: ChatCli, workspace: string) => {
      if (!tokenReady || !workspace) return;
      api
        .listSavedChats(cli, workspace)
        .then(({ conversations }) => {
          setSavedChats((prev) => ({ ...prev, [`${cli}:${workspace}`]: conversations }));
          // Forget chats that were deleted, otherwise the CLI exits with an error when asked to resume them
          const ids = new Set(conversations.map((c) => c.id));
          const gone = (t: WorkspaceTab) => t.workspacePath === workspace && chatIdOf(t, cli) !== '' && !ids.has(chatIdOf(t, cli));
          setTabs((prev) => (prev.some(gone) ? prev.map((t) => (gone(t) ? { ...t, ...withChatId(cli, '') } : t)) : prev));
        })
        .catch(() => {});
    },
    [tokenReady]
  );

  useEffect(() => {
    if (isChatCli(selectedCli)) refreshSavedChats(selectedCli, workspacePath);
  }, [selectedCli, workspacePath, sessionState, activeChatId, refreshSavedChats]);

  useEffect(() => {
    refreshTrashedConvs();
  }, [refreshTrashedConvs]);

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
        disabled: shellActive,
        keywords: 'structured log cards terminal view mode',
        icon: <TerminalIcon size={13} />,
        run: () => setViewMode((m) => (m === 'terminal' ? 'structured' : 'terminal')),
      },
      {
        id: 'view-toggle-side-by-side',
        category: 'View',
        label: viewMode === 'side-by-side' ? 'Đóng Chat và Terminal song song' : 'Xem Chat và Terminal song song',
        keywords: 'song song chat terminal',
        icon: <TerminalIcon size={13} />,
        disabled: !session || shellActive,
        run: () => setViewMode(mode => mode === 'side-by-side' ? 'terminal' : 'side-by-side'),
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
        id: 'modal-insights',
        category: 'Tools',
        label: 'Thống kê phiên chat & tiết kiệm token',
        keywords: 'insights token usage session thong ke tiet kiem toi uu',
        disabled: !workspacePath,
        icon: <ZapIcon size={13} />,
        run: () => setShowInsights(true),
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
              : `custom:${selectedCli}`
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
      shellActive,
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

  if (!authError && !tabsRestored) {
    return (
      <div className="empty-state">
        <div className="empty-card">
          <div className="empty-icon">
            <TerminalIcon size={20} />
          </div>
          <h2>Đang mở AICliStudio...</h2>
        </div>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="empty-state">
        <div className="empty-card">
          <div className="empty-icon" style={{ color: '#fca5a5', borderColor: 'rgba(239,68,68,0.35)', background: 'var(--danger-soft)' }}>
            <TerminalIcon size={20} />
          </div>
          <h2>Không thể xác thực phiên</h2>
          <p>{authError}</p>
        </div>
      </div>
    );
  }

  const isSessionActive = Boolean(session && sessionState !== 'exited');
  const cliDisplayName = getCliLabel(selectedCli);

  const tabCapacity = tabTrackWidth === null ? tabs.length :
    Math.max(1, Math.floor((tabTrackWidth + 4 - (tabs.length * 154 - 4 > tabTrackWidth ? 68 : 0)) / 154));
  const visibleTabIds = new Set([activeTab.id]);
  if (splitTabId && tabCapacity > 1) visibleTabIds.add(splitTabId);
  for (const tab of tabs) {
    if (visibleTabIds.size >= tabCapacity) break;
    visibleTabIds.add(tab.id);
  }
  const shownTabs = tabs.filter(tab => visibleTabIds.has(tab.id));
  const hiddenTabs = tabs.filter(tab => !visibleTabIds.has(tab.id));

  function selectWorkspaceTab(id: string) {
    if (id === splitTabId) setSplitTabId(activeTab.id);
    setActiveTabId(id);
  }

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
              {activeTab.projectBeforeSystem ? 'Hệ thống' : currentWorkspaceName || workspacePath || 'Chọn workspace'}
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
          {sessionState && sessionState !== 'running' && (
            <span className={`badge ${sessionState === 'detached' ? 'warn' : 'muted'}`}>
              <span className="status-dot" />
              {sessionState === 'detached' ? 'Mất kết nối' : sessionState === 'exited' ? 'Đã thoát' : sessionState === 'closing' ? 'Đang đóng' : 'Đang kết nối'}
            </span>
          )}
        </div>

        <div className="topbar-right">
          {isSessionActive && (
            <>
              {isChatCli(selectedCli) && (
                <>
                  {renderSavedChatSelect(activeTab, selectedCli, 'Chat')}


                </>
              )}
              {selectedCli === 'agy' && cliStatus?.agy?.available && (
                <>
                  <PillSelect
                    icon={<FileTextIcon size={12} />}
                    label="Chat"
                    value={agyConversationId}
                    options={[
                      { value: '', label: 'Phiên mới' },
                      ...visibleAgyConversations.map((c) => ({
                        value: c.id,
                        label: `[Agy] ${c.title || c.id.slice(0, 8)}${c.size ? ` (${c.size})` : ''}`,
                        group: c.pinned ? 'Pinned Conversations' : 'Conversations',
                        description: `${c.workspace ? `${c.workspace} · ` : ''}${c.size ? `${c.size} · ` : ''}${c.modified || c.id.slice(0, 8)}`,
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
                    title="Chọn conversation đã lưu trong Antigravity IDE"
                    footer={
                      visibleAgyConversations.length > 0 || trashedConvs.length > 0
                        ? (close) => (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                              {visibleAgyConversations.length > 0 && (
                                <button
                                  type="button"
                                  className="btn btn-icon-mini"
                                  onClick={() => {
                                    close();
                                    handleOpenConvManage('active');
                                  }}
                                >
                                  <TrashIcon size={12} />
                                  <span>Chọn xóa ({visibleAgyConversations.length})</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-icon-mini"
                                onClick={() => {
                                  close();
                                  handleOpenConvManage('trash');
                                }}
                              >
                                <span>Thùng rác ({trashedConvs.length})</span>
                              </button>
                            </div>
                          )
                        : undefined
                    }
                    onChange={handleAgyConversationChange}
                  />


                </>
              )}
            </>
          )}

          {isSessionActive && (takenOver || !activeTab.controllerReady) && (
            <button className="btn btn-icon-mini" onClick={() => setReconnectKey(k => k + 1)}>
              <RefreshIcon size={13} /> Kết nối lại
            </button>
          )}
          {isSessionActive && !shellActive && (
            <PillSelect<WorkspaceTab['viewMode']>
              icon={<TerminalIcon size={13} />} label="Hiển thị" value={viewMode}
              options={[
                { value: 'terminal', label: 'Terminal' },
                { value: 'structured', label: 'Chat' },
                { value: 'side-by-side', label: 'Song song' },
              ]}
              title="Chế độ hiển thị phiên" onChange={setViewMode}
            />
          )}
          <button className={`btn btn-icon-mini ${showCodePane ? 'btn-primary' : ''}`}
            disabled={!workspacePath} onClick={() => setShowCodePane(open => !open)}>
            <FileTextIcon size={13} /> Code
          </button>
          <button className="btn btn-icon-mini" disabled={!workspacePath} onClick={() => setShowGitManager(true)}>Git</button>
          <button className="btn btn-icon-mini" onClick={() => setPaletteOpen(true)}
            title="Tìm lệnh (Ctrl+K)" aria-label="Tìm lệnh (Ctrl+K)">
            <SearchIcon size={14} />
          </button>
          <div className="topbar-more">
            <PillSelect
              icon={<SettingsIcon size={14} />} label="Thao tác" value=""
              options={[
                ...(isSessionActive ? [
                  { value: 'reconnect', label: 'Kết nối lại', icon: <RefreshIcon size={13} /> },
                  ...(!restarting && activeCliInfo?.available ? [{ value: 'restart', label: 'Khởi động lại CLI' }] : []),
                  { value: 'kill', label: 'Dừng phiên CLI', icon: <SquareIcon size={13} /> },
                ] : []),
                ...(workspacePath ? [{ value: 'design', label: 'Design', icon: <EyeIcon size={13} /> }] : []),
                { value: 'appearance', label: 'Giao diện', icon: <PaletteIcon size={13} /> },
                { value: 'settings', label: 'Cài đặt CLI', icon: <SettingsIcon size={13} /> },
                { value: 'shutdown', label: 'Tắt máy chủ', icon: <PowerIcon size={13} /> },
              ]}
              onChange={action => {
                switch (action) {
                  case 'reconnect': setReconnectKey(k => k + 1); break;
                  case 'restart': void handleRestart(); break;
                  case 'kill': setConfirmAction('kill'); break;
                  case 'design':
                    setCodeDrawerTabRequest(prev => ({ tab: 'browser', tick: prev.tick + 1 }));
                    setShowCodePane(true);
                    setIdeTreeOnly(false);
                    break;
                  case 'appearance': setShowAppearance(true); break;
                  case 'settings':
                    setCliSettingsTab(selectedCli === 'agy' || isChatCli(selectedCli) ? selectedCli : `custom:${selectedCli}`);
                    setShowCliSettings(true);
                    break;
                  case 'shutdown': setConfirmAction('shutdown'); break;
                }
              }}
            />
          </div>

        </div>
      </header>

      <div className="tabbar" role="tablist" aria-label="Workspace Tabs">
        <div className="tabbar-track" ref={tabTrackRef}>
        <div className="tabbar-tabs">
          {shownTabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            const isSplit = tab.id === splitTabId;
            const wsLabel = tab.workspacePath.split(/[\\/]/).filter(Boolean).pop() || 'Chưa chọn';
            const workspaceLabel = tab.projectBeforeSystem ? 'Hệ thống' : wsLabel;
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
                draggable
                onDragStart={(e) => {
                  setDraggingTabId(tab.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', tab.id);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverTabId !== tab.id) setDragOverTabId(tab.id);
                }}
                onDragLeave={() => {
                  if (dragOverTabId === tab.id) setDragOverTabId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const srcId = draggingTabId || e.dataTransfer.getData('text/plain');
                  handleReorderTabs(srcId, tab.id);
                  setDraggingTabId(null);
                  setDragOverTabId(null);
                }}
                onDragEnd={() => {
                  setDraggingTabId(null);
                  setDragOverTabId(null);
                }}
                className={`tabbar-item ${isActive ? 'active' : ''} ${isSplit ? 'split' : ''} ${draggingTabId === tab.id ? 'dragging' : ''} ${dragOverTabId === tab.id && draggingTabId !== tab.id ? 'drag-over' : ''}`}
                onClick={() => selectWorkspaceTab(tab.id)}
                tabIndex={isActive ? 0 : -1}
                onKeyDown={event => {
                  if (event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                  event.preventDefault();
                  const index = tabs.findIndex(item => item.id === tab.id);
                  const step = event.key === 'ArrowRight' ? 1 : tabs.length - 1;
                  selectWorkspaceTab(tabs[(index + step) % tabs.length].id);
                  requestAnimationFrame(() => document.querySelector<HTMLElement>('.tabbar-item.active')?.focus());
                }}
                title={`${getCliLabel(tab.cli)} · ${tab.workspacePath || 'Chưa chọn Workspace'} (Kéo để sắp xếp vị trí tab)`}
              >
                <span className={`status-dot ${dotClass}`} />
                <span className="tabbar-item-title">
                  {getCliLabel(tab.cli)} · {workspaceLabel}
                  {elevationResults[tab.id]?.verified && <span className="badge warn" title="Đã mở cửa sổ Administrator từ tab này">ADMIN</span>}
                </span>
                {tab.session && <TabActivity activity={tab.activity} offline={
                  tab.takenOver ? 'Chỉ xem' : tab.sessionState === 'exited' ? 'Đã thoát' :
                  !tab.controllerReady ? 'Mất kết nối' : undefined
                } />}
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
                  <XIcon size={12} />
                </button>
              </div>
            );
          })}
        </div>
        {hiddenTabs.length > 0 && (
          <div className="tabbar-overflow">
            <PillSelect
              icon={null} label={`+${hiddenTabs.length} tab`} value=""
              options={hiddenTabs.map(tab => ({
                value: tab.id,
                label: getCliLabel(tab.cli) + ' · ' + (tab.workspacePath.split(/[\\/]/).filter(Boolean).pop() || 'Chưa chọn'),
                description: tab.workspacePath,
              }))}
              title="Chuyển đến tab khác" searchable onChange={selectWorkspaceTab}
            />
          </div>
        )}
        </div>
          <button
            type="button"
            className="tabbar-add"
            onClick={handleNewTab}
            title="Mở tab mới"
          >
            + Tab
          </button>

        <button
          type="button"
          className={`btn btn-icon-mini ${splitTabId ? 'btn-primary' : ''}`}
          style={{ height: 24, padding: '0 8px', fontSize: 11 }}
          onClick={handleToggleSplit}
          title={splitTabId ? 'Tắt chế độ chia đôi màn hình' : 'Chia đôi màn hình (Split View)'}
        >
          <span>{splitTabId ? 'Đóng Split' : 'Split View'}</span>
        </button>
        <button type="button" className="btn btn-icon-mini" disabled={!tabsRestored}
          onClick={() => setShowLayouts(true)}>Bố cục</button>
      </div>

      {/* Đã khóa hiển thị banner-stack trên TUI theo yêu cầu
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
      */}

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
              const isShell = isShellCli(tab.session?.cli ?? tab.cli);
              const showChat = !isShell && tab.viewMode !== 'terminal';
              const showTerminal = isShell || tab.viewMode !== 'structured';
              const sideBySide = showChat && showTerminal;
              const tabCliInfo = cliStatus?.[tab.cli] ?? null;
              const tabActive = Boolean(tab.session && tab.sessionState !== 'exited' && tab.sessionState !== 'closing');
              const canSend = tabActive && tab.controllerReady && !tab.takenOver;

              if (!isVisible && !tab.session) return null;
              const menu = menus[tab.id];
              const sendQuick: QuickSender = async (raw, id, expected = menu?.screen ?? null) => {
                const send = terminalRawSendersByTabRef.current.get(tab.id);
                const result = canSend && send ? await send(raw, id, expected) : 'blocked';
                if (result !== 'sent') {
                  const message = result === 'busy' ? 'Đang xử lý phím hoặc cập nhật màn hình. Hãy kiểm tra TUI.'
                    : result === 'blocked' ? 'Phiên chưa kết nối hoặc đã mất quyền điều khiển.'
                    : result === 'stale' ? 'Menu đã thay đổi hoặc chưa rõ lựa chọn. Hãy kiểm tra trong TUI.'
                    : 'Chưa rõ CLI đã nhận phím hay chưa. Hãy kiểm tra TUI trước khi gửi lại.';
                  if (tab.session) setQuickNotice({ sessionId: tab.session.sessionId, message });
                }
                // Only the next rendered screen can confirm that the menu closed.
                return result;
              };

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
                      {tabActive && !canSend && (
                        <div className="banner" role="status">
                          <span>{tab.takenOver ? 'Cửa sổ khác đang điều khiển phiên này.' : 'Đang chờ kết nối terminal…'}</span>
                          {(tab.takenOver || tab.sessionState === 'detached') && (
                            <button className="btn btn-icon-mini" onClick={() =>
                              updateTab(tab.id, prev => ({ ...prev, reconnectKey: prev.reconnectKey + 1 }))
                            }>
                              {tab.takenOver ? 'Chiếm lại quyền' : 'Kết nối lại'}
                            </button>
                          )}
                        </div>
                      )}
                      <div className={`session-views${sideBySide ? ' session-views-dual' : ''}`}>
                        <div className={showTerminal ? 'terminal-slot-visible' : 'terminal-slot-hidden'}>
                          <TerminalView
                            layout={!isVisible || !showTerminal ? 'hidden' : sideBySide || splitTabId ? 'split' : 'full'}
                            activity={tab.activity}
                            onMenuChange={next => setMenus(prev => {
                              if (next) return { ...prev, [tab.id]: next };
                              if (!prev[tab.id]) return prev;
                              const copy = { ...prev };
                              delete copy[tab.id];
                              return copy;
                            })}
                            cli={tab.session.cli}
                            sessionId={tab.session.sessionId}
                            reconnectKey={tab.reconnectKey}
                            appearance={appearance}
                            onStateChange={(st) => updateTab(tab.id, {
                              sessionState: st,
                              controllerReady: st === 'running',
                              takenOver: false,
                            })}
                            onDimensionsChange={(cols, rows) =>
                              updateTab(tab.id, (prev) =>
                                prev.dims?.cols === cols && prev.dims?.rows === rows
                                  ? prev
                                  : { ...prev, dims: { cols, rows } }
                              )
                            }
                            onRegisterSender={(fn) => {
                              if (fn) terminalSendersByTabRef.current.set(tab.id, fn);
                              else terminalSendersByTabRef.current.delete(tab.id);
                            }}
                            onRegisterRawSender={(fn) => {
                              if (fn) terminalRawSendersByTabRef.current.set(tab.id, fn);
                              else terminalRawSendersByTabRef.current.delete(tab.id);
                            }}
                            onRegisterBufferReader={(fn) => {
                              if (fn) terminalReadersByTabRef.current.set(tab.id, fn);
                              else terminalReadersByTabRef.current.delete(tab.id);
                            }}
                            onOutputChunk={isShell ? undefined : (chunk) => handleOutputChunkForTab(tab.id, chunk)}
                            onOpenCommandPalette={() => setPaletteOpen(true)}
                            onExit={(code) => {
                              updateTab(tab.id, { sessionState: 'exited', controllerReady: false });
                              setBannerMsg(`Phiên ${tabCliName} đã thoát (exit code: ${code ?? 'null'}).`);
                              if (tab.cli === 'agy' && tab.agyConversationId && code !== 0 && code !== null) {
                                refreshAgyConversations();
                                setActiveTabId(tab.id);
                                setConfirmAction('stale-agy-direct');
                              }
                            }}
                            onTakenOver={() => updateTab(tab.id, { takenOver: true, controllerReady: false })}
                            onError={(msg) => setBannerMsg(msg)}
                          />
                        </div>
                        <StructuredLogPanel
                          key={`chat-${tab.session.sessionId}`}
                          visible={isVisible && showChat}
                          cards={tab.structuredCards}
                          cliName={tabCliName}
                          activity={tab.activity}
                          menu={menu}
                          onQuickConfirm={canSend ? sendQuick : undefined}
                          onClear={() => {
                            pendingStructuredByTabRef.current.delete(tab.id);
                            updateTab(tab.id, { structuredCards: [] });
                          }}
                          onSwitchToTerminal={() => updateTab(tab.id, { viewMode: 'terminal' })}
                        />
                      </div>
                      {!isShell && <SmartPromptComposer
                        key={tab.session.sessionId}
                        activity={tab.activity}
                        sessionId={tab.session.sessionId}
                        workspacePath={tab.session.workspaceRoot}
                        cli={tab.session.cli}
                        gitBranch={tab.id === activeTab.id ? gitBranch : undefined}
                        disabled={!canSend}
                        checkpointRefreshKey={checkpointRefreshKey}
                        onSendToTerminal={async (promptText, saveCheckpoint, guard) => {
                          const send = terminalSendersByTabRef.current.get(tab.id);
                          if (!canSend || !send || menu) return 'blocked';
                          const result = await send(promptText, saveCheckpoint, guard);
                          if (result !== 'sent') return result;
                          // Output buffered before this prompt must come before it in the log
                          flushStructuredChunksForTab(tab.id);
                          updateTab(tab.id, (prev) => ({
                            ...prev,
                            structuredCards: appendUserPromptCard(prev.structuredCards, promptText, structuredIdRef),
                          }));
                          return result;
                        }}
                        quickNotice={quickNotice?.sessionId === tab.session.sessionId ? quickNotice.message : undefined}
                        onSendRawToTerminal={sendQuick}
                        onGrabTerminalError={() => {
                          const raw = terminalReadersByTabRef.current.get(tab.id)?.() ?? '';
                          const lines = raw.split(/\r?\n/).filter((l) => l.trim());
                          return lines.slice(-20).join('\n');
                        }}
                        externalDraftInjection={tab.id === activeTab.id ? composerDraftInjection : null}
                        menu={menu}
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
                        sessionConfigLabel={tabCliName}
                        sessionConfigContent={
                          <>
                            <div className="composer-config-row">
                              <span className="composer-config-label">CLI</span>
                              <PillSelect
                                icon={<CpuIcon size={12} />}
                                label="CLI"
                                value={tab.cli}
                                options={cliOptions}
                                disabled={restarting}
                                variant="ghost"
                                placement="up"
                                title="Đổi nóng AI CLI"
                                onChange={(nextCli) => {
                                  setActiveTabId(tab.id);
                                  void handleCliChange(nextCli);
                                }}
                              />
                            </div>
                            <div className="composer-config-row">
                              <span className="composer-config-label">Model</span>
                              <PillSelect
                                icon={<CpuIcon size={12} />}
                                label="Model"
                                value={getActiveModelForCli(tab.cli)}
                                options={getModelOptionsForCli(tab.cli)}
                                onOpen={tab.cli === 'codex' || tab.cli === 'claude' ? refreshCliModels : undefined}
                                disabled={restarting}
                                variant="ghost"
                                placement="up"
                                title={`Đổi Model ${tabCliName}`}
                                onChange={(nextModel) => {
                                  setActiveTabId(tab.id);
                                  void handleModelChange(nextModel, tab.cli);
                                }}
                              />
                            </div>
                            <div className="composer-config-row">
                              <span className="composer-config-label">Quyền</span>
                              <PillSelect
                                icon={<ShieldIcon size={12} />}
                                label="Quyền"
                                value={permissionMode}
                                options={PERMISSION_OPTIONS}
                                disabled={restarting}
                                variant="ghost"
                                placement="up"
                                tone={permissionMode === 'full-access' ? 'warn' : 'default'}
                                title="Đổi chế độ quyền CLI"
                                onChange={handlePermissionChange}
                              />
                            </div>
                          </>
                        }
                      />}
                    </>
                  ) : (
                    <div className="empty-state">
                      <div className="empty-card">
                        <div className="empty-head-row">
                          <div className="empty-icon">
                            <TerminalIcon size={20} />
                          </div>
                          <div className="empty-head-text">
                            <h2>Sẵn sàng khởi chạy {tabCliName}{isShell ? '' : ' CLI'}</h2>
                            <p title={tab.workspacePath || 'Chưa chọn thư mục'}>
                              {tab.workspacePath || 'Chưa chọn thư mục Workspace'}
                            </p>
                          </div>
                        </div>

                        <div className="launch-config-grid">
                          <div className="launch-config-item full">
                            <PillSelect<'project' | 'system'>
                              icon={<FolderIcon size={12} />}
                              label="Workspace"
                              value={tab.projectBeforeSystem ? 'system' : 'project'}
                              options={[
                                { value: 'project', label: 'Dự án' },
                                { value: 'system', label: 'Hệ thống', description: 'Thư mục riêng để kiểm tra môi trường Windows' },
                              ]}
                              disabled={preparingSystemTabs.has(tab.id)}
                              variant="ghost"
                              onChange={kind => void changeWorkspaceKind(tab, kind)}
                            />
                            {preparingSystemTabs.has(tab.id) && <p role="status">Đang chuẩn bị thư mục Hệ thống…</p>}
                            {systemWorkspaceErrors[tab.id] && (
                              <div className="banner error" role="alert">{systemWorkspaceErrors[tab.id]}</div>
                            )}
                          </div>
                          {!isShell && <div className="launch-config-item full">
                            <div className="launch-conv-row">
                              {isChatCli(tab.cli) ? renderSavedChatSelect(tab, tab.cli, 'Phiên chat') : (
                              <>
                              <PillSelect
                                icon={<FileTextIcon size={12} />}
                                label="Phiên chat"
                                value={tab.agyConversationId}
                                options={[
                                  { value: '', label: 'Phiên mới' },
                                  ...visibleAgyConversations.map((c) => ({
                                    value: c.id,
                                    label: `[Agy] ${c.title || c.id.slice(0, 8)}${c.size ? ` (${c.size})` : ''}`,
                                    group: c.pinned ? 'Pinned Conversations' : 'Conversations',
                                    description: `${c.workspace ? `${c.workspace} · ` : ''}${c.size ? `${c.size} · ` : ''}${c.modified || c.id.slice(0, 8)}`,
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
                                title="Chọn phiên chat (tự đồng bộ tay bằng Memory & Lịch sử nếu cần)"
                                footer={
                                  visibleAgyConversations.length > 0 || trashedConvs.length > 0
                                    ? (close) => (
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                                          {visibleAgyConversations.length > 0 && (
                                            <button
                                              type="button"
                                              className="btn btn-icon-mini"
                                              onClick={() => {
                                                close();
                                                handleOpenConvManage('active');
                                              }}
                                            >
                                              <TrashIcon size={12} />
                                              <span>Chọn xóa ({visibleAgyConversations.length})</span>
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            className="btn btn-icon-mini"
                                            onClick={() => {
                                              close();
                                              handleOpenConvManage('trash');
                                            }}
                                          >
                                            <span>Thùng rác ({trashedConvs.length})</span>
                                          </button>
                                        </div>
                                      )
                                    : undefined
                                }
                                onChange={(nextConv) => {
                                  setActiveTabId(tab.id);
                                  handleAgyConversationChange(nextConv);
                                }}
                              />
                              {(tab.agyConversationId || visibleAgyConversations.length > 0) && (
                                <div className="launch-conv-actions">
                                  {tab.agyConversationId && (
                                    <>
                                      <button
                                        type="button"
                                        className="btn btn-icon-mini"
                                        title="Đổi tên phiên chat"
                                        onClick={() => handleOpenConvRename(tab.agyConversationId)}
                                      >
                                        <EditIcon size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-icon-mini"
                                        title="Xem chi tiết phiên chat"
                                        onClick={() => void handleOpenConvDetail(tab.agyConversationId)}
                                      >
                                        <EyeIcon size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-icon-mini"
                                        title="Xóa phiên chat"
                                        onClick={() => handleOpenConvDelete(tab.agyConversationId)}
                                      >
                                        <TrashIcon size={12} />
                                      </button>
                                    </>
                                  )}
                                  {visibleAgyConversations.length > 0 && (
                                    <>
                                      <button
                                        type="button"
                                        className="btn btn-icon-mini"
                                        title="Tick chọn nhiều phiên chat để xóa"
                                        onClick={() => handleOpenConvManage('active')}
                                      >
                                        <span>Chọn xóa</span>
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        title={`Xóa tất cả ${visibleAgyConversations.length} phiên chat của tab/workspace này`}
                                        onClick={handleOpenConvDeleteAll}
                                      >
                                        <span style={{ color: '#ef4444', display: 'inline-flex' }}>
                                          <TrashIcon size={12} />
                                        </span>
                                        <span>Xóa tất cả ({visibleAgyConversations.length})</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                              </>
                              )}
                            </div>
                          </div>}

                          <div className="launch-config-item">
                            <PillSelect
                              icon={<CpuIcon size={12} />}
                              label="CLI"
                              value={tab.cli}
                              options={cliOptions}
                              disabled={restarting}
                              variant="ghost"
                              title="Chọn AI CLI hoặc terminal thuần"
                              onChange={(nextCli) => {
                                setActiveTabId(tab.id);
                                void handleCliChange(nextCli);
                              }}
                            />
                          </div>

                          {!isShell && <>
                          <div className="launch-config-item">
                            <PillSelect
                              icon={<CpuIcon size={12} />}
                              label="Model"
                              value={getActiveModelForCli(tab.cli)}
                              options={getModelOptionsForCli(tab.cli)}
                              onOpen={tab.cli === 'codex' || tab.cli === 'claude' ? refreshCliModels : undefined}
                              disabled={restarting}
                              variant="ghost"
                              menuMaxHeight="min(230px, 36vh)"
                              title={`Chọn Model cho ${tabCliName}`}
                              onChange={(nextModel) => {
                                setActiveTabId(tab.id);
                                void handleModelChange(nextModel, tab.cli);
                              }}
                            />
                          </div>

                          <div className="launch-config-item">
                            <PillSelect
                              icon={<ShieldIcon size={12} />}
                              label="Quyền"
                              value={permissionMode}
                              options={PERMISSION_OPTIONS}
                              variant="ghost"
                              tone={permissionMode === 'full-access' ? 'warn' : 'default'}
                              title="Chế độ quyền CLI"
                              onChange={handlePermissionChange}
                            />
                          </div>

                          <div className="launch-config-item">
                            <PillSelect
                              icon={<ZapIcon size={12} />}
                              label="Effort"
                              value={reasoningEffort}
                              options={EFFORT_OPTIONS}
                              variant="ghost"
                              title="Mức độ suy luận Reasoning Effort"
                              onChange={handleEffortChange}
                            />
                          </div>
                          </>}

                          <div className="launch-config-item full">
                            <PillSelect
                              icon={<ShieldIcon size={12} />}
                              label="Đường hầm mạng"
                              value={tab.tunnelId || ''}
                              options={[
                                { value: '', label: 'Mặc định (IP máy hiện tại)', description: 'Không dùng proxy/SSH riêng cho tab này' },
                                ...tunnels.map((t) => ({
                                  value: t.id,
                                  label: `[${t.countryHint || 'CN'}] ${t.name}${
                                    t.expiringStatus === 'expired'
                                      ? ' (Hết hạn)'
                                      : t.expiringStatus === 'soon'
                                        ? ' (Sắp hết hạn)'
                                        : ''
                                  }`,
                                  description: t.kind === 'ssh' ? `SSH: ${t.username}@${t.host}:${t.port}` : `Proxy: ${t.proxyUrl}`,
                                })),
                                ...(missingTunnel(tab) && tab.tunnelId
                                  ? [{ value: tab.tunnelId, label: 'Đường hầm đã lưu không còn', description: 'Chọn đường hầm khác hoặc Mặc định để khởi chạy' }]
                                  : []),
                              ]}
                              variant="ghost"
                              title="Chọn đường hầm riêng (SSH/Proxy) chỉ áp dụng cho Tab này"
                              onChange={(nextTunnelId) => {
                                updateTab(tab.id, (prev) => ({ ...prev, tunnelId: nextTunnelId }));
                              }}
                            />
                            {(() => {
                              const expiring = tunnels.filter(
                                (t) => t.expiringStatus === 'expired' || t.expiringStatus === 'soon'
                              );
                              if (expiring.length === 0 || Date.now() < tunnelSnoozeUntil) return null;
                              const first = expiring[0];
                              return (
                                <div
                                  style={{
                                    marginTop: 6,
                                    padding: '6px 9px',
                                    borderRadius: 6,
                                    border: '1px solid rgba(251, 191, 36, 0.4)',
                                    background: 'rgba(251, 191, 36, 0.08)',
                                    fontSize: 11.5,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    flexWrap: 'wrap',
                                    gap: 6,
                                  }}
                                >
                                  <span style={{ color: '#fcd34d' }}>
                                    Đường hầm <strong>{first.name}</strong>{' '}
                                    {first.expiringStatus === 'expired'
                                      ? 'đã hết hạn 7 ngày.'
                                      : `sắp hết hạn (còn ~${Math.max(1, Math.round(first.remainingHours ?? 1))}g).`}
                                  </span>
                                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="btn btn-icon-mini"
                                      onClick={() =>
                                        window.open(
                                          first.renewUrl || 'https://www.vpnjantit.com/free-ssh',
                                          '_blank',
                                          'noopener,noreferrer'
                                        )
                                      }
                                    >
                                      Mở web tạo lại
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-icon-mini"
                                      onClick={() => setShowTunnelModal(true)}
                                    >
                                      Cập nhật
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-icon-mini"
                                      onClick={() => {
                                        void navigator.clipboard?.writeText(buildTunnelRenewPrompt(first)).catch(() => {});
                                        setInfoMsg(`Đã copy prompt gia hạn "${first.name}".`);
                                      }}
                                    >
                                      Copy Prompt
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-icon-mini"
                                      onClick={() => {
                                        const until = Date.now() + 86_400_000;
                                        setTunnelSnoozeUntil(until);
                                        try {
                                          localStorage.setItem('aicli_tunnel_snooze_until', String(until));
                                        } catch {
                                          // ignore
                                        }
                                      }}
                                    >
                                      Hoãn 1 ngày
                                    </button>
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        </div>

                        {isShell && <PillSelect<'standard' | 'administrator'>
                          icon={<ShieldIcon size={12} />}
                          label="Quyền Windows"
                          value={administratorTab === tab.id ? 'administrator' : 'standard'}
                          options={[
                            { value: 'standard', label: 'Quyền hiện tại' },
                            { value: 'administrator', label: 'Administrator · UAC', description: 'Mở shell trong cửa sổ Windows riêng' },
                          ]}
                          disabled={elevationPendingTab !== null}
                          variant="ghost"
                          onChange={value => setAdministratorTab(value === 'administrator' ? tab.id : null)}
                        />}
                        {isShell && elevationResults[tab.id] && (
                          <div className={elevationResults[tab.id].error ? 'banner error' : 'banner'}
                            role={elevationResults[tab.id].error ? 'alert' : 'status'}>
                            {elevationResults[tab.id].message}
                          </div>
                        )}

                        <div className="launch-actions-row">
                          <div className="launch-actions-left">
                            {!tab.projectBeforeSystem && <button
                              className="btn btn-sm"
                              onClick={() => {
                                setActiveTabId(tab.id);
                                setShowPicker(true);
                              }}
                            >
                              <FolderIcon size={13} />
                              <span>{tab.workspacePath ? 'Đổi Workspace' : 'Chọn Workspace'}</span>
                            </button>}
                            <button
                              className="btn btn-sm"
                              onClick={() => setShowTunnelModal(true)}
                              title="Cấu hình SSH / Proxy theo từng Tab (DevEco Trung Quốc)"
                            >
                              <span>Đường hầm ({tunnels.length})</span>
                            </button>
                            {tab.workspacePath && (
                              <button
                                className="btn btn-sm"
                                onClick={() => {
                                  setActiveTabId(tab.id);
                                  setShowSharedContext(true);
                                }}
                              >
                                <span>Memory & Lịch sử</span>
                              </button>
                            )}
                          </div>
                          {missingTunnel(tab) && (
                            <span className="badge warn">Chọn lại đường hầm hoặc chọn Mặc định.</span>
                          )}
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setActiveTabId(tab.id);
                              if (isShell && administratorTab === tab.id) void launchAdministrator(tab);
                              else void handleStart();
                            }}
                            disabled={elevationPendingTab === tab.id || !tabCliInfo?.available || !tab.workspacePath ||
                              (administratorTab !== tab.id && missingTunnel(tab)) || preparingSystemTabs.has(tab.id)}
                          >
                            <PlayIcon size={13} />
                            <span>{isShell && administratorTab === tab.id ? 'Mở Administrator' : `Start ${tabCliName}`}</span>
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
                  onSendSelectionToPrompt={({ filePath, startLine, endLine, code }) => {
                    draftInjectSeqRef.current += 1;
                    const text = `@${filePath}#L${startLine}-L${endLine} Kiểm tra đoạn code này:\n\`\`\`\n${code}\n\`\`\``;
                    setComposerDraftInjection({ id: draftInjectSeqRef.current, text });
                  }}
                  onSendDesignToPrompt={(picked) => {
                    draftInjectSeqRef.current += 1;
                    const text = [
                      `[Design Inspect @ ${picked.viewport.width}px | ${picked.url}]`,
                      `- Selector: \`${picked.selector}\``,
                      `- Size: ${picked.rect.width}x${picked.rect.height}px | Display: ${picked.computedStyles.display} | Font: ${picked.computedStyles.fontSize} | Color: ${picked.computedStyles.color} | Bg: ${picked.computedStyles.backgroundColor} | Padding: ${picked.computedStyles.padding}`,
                      `- HTML:\n\`\`\`html\n${picked.outerHTML}\n\`\`\``,
                      'Yêu cầu sửa: ',
                    ].join('\n');
                    setComposerDraftInjection({ id: draftInjectSeqRef.current, text });
                  }}
                  onClose={() => setShowCodePane(false)}
                />
              </Suspense>
            </>
          )}
        </div>
      </main>

      <footer className="statusbar">
        <div className="statusbar-group statusbar-summary">

          {gitBranch && (
            <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
              <button
                type="button"
                className={`statusbar-pill ${gitSyncStatus?.conflictFiles?.length ? 'warn' : ''}`}
                style={{ cursor: 'pointer', border: 'none', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                onClick={() => setGitSyncMenuOpen((v) => !v)}
                title="Trạng thái đồng bộ GitHub (Bấm để Fetch / Pull / Push nhanh)"
              >
                <span>git:{gitBranch}</span>
                {gitSyncStatus?.hasRemote && (
                  <span style={{ opacity: 0.9, fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                    {gitSyncStatus.ahead > 0 ? ` ↑${gitSyncStatus.ahead}` : ''}
                    {gitSyncStatus.behind > 0 ? ` ↓${gitSyncStatus.behind}` : ''}
                  </span>
                )}
                {gitSyncStatus && <span className="statusbar-file-count">{gitSyncStatus.dirtyCount} tệp thay đổi</span>}
              </button>
              {gitSyncMenuOpen && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: 'calc(100% + 6px)',
                    left: 0,
                    zIndex: 80,
                    minWidth: 215,
                    background: 'var(--bg-surface, #10151c)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: 8,
                    padding: 8,
                    boxShadow: '0 12px 30px rgba(0,0,0,0.55)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between' }}>
                    <span>Nhánh: <strong style={{ color: 'var(--text-main)' }}>{gitBranch}</strong></span>
                    <span>
                      {gitSyncStatus?.hasRemote
                        ? `↑${gitSyncStatus.ahead} ↓${gitSyncStatus.behind}`
                        : 'Chưa có remote'}
                    </span>
                  </div>
                  {gitSyncStatus?.conflictFiles?.length ? (
                    <div style={{ fontSize: 11, color: '#fca5a5' }}>
                      Đang có {gitSyncStatus.conflictFiles.length} file conflict
                    </div>
                  ) : null}
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      disabled={gitSyncBusy || !gitSyncStatus?.hasRemote}
                      onClick={() => void handleQuickGitSync('fetch')}
                    >
                      Fetch
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      disabled={gitSyncBusy || !gitSyncStatus?.hasRemote}
                      onClick={() => void handleQuickGitSync('pull')}
                    >
                      Pull an toàn
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-icon-mini"
                      disabled={gitSyncBusy || !gitSyncStatus?.hasRemote}
                      onClick={() => void handleQuickGitSync('push')}
                    >
                      Push
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      onClick={() => {
                        setGitSyncMenuOpen(false);
                        setShowGitManager(true);
                      }}
                    >
                      Git Manager
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          <FooterSessionStatus
            activity={activeTab.activity}
            isShell={shellActive}
            connection={{
              connected: sessionState === 'running' && activeTab.controllerReady && !takenOver,
              label: !session ? 'Chưa kết nối'
                : takenOver ? 'Chỉ xem'
                : sessionState === 'exited' ? 'Đã thoát'
                : sessionState === 'closing' ? 'Đang đóng'
                : sessionState === 'detached' ? 'Mất kết nối'
                : sessionState === 'running' && activeTab.controllerReady ? 'Đã kết nối' : 'Đang kết nối',
            }}
          />
          <span className="statusbar-pill statusbar-model" title="Model đang cấu hình">
            Model:{' '}
            {selectedCli === 'agy'
              ? splitModelEffort(agyModels.find((m) => m.id === agyModel)?.label || agyModel || 'Mặc định').base
              : selectedCli === 'claude'
                ? claudeModelLabel(selectedCliModels.claude || cliModels.claude, latestClaudeModels) || 'Mặc định'
                : selectedCliModels[selectedCli] || (selectedCli === 'codex' && cliModels.codex) || 'Mặc định'}
          </span>
          {(selectedCli === 'claude' || selectedCli === 'codex') && tokenReady && (
            <CliQuotaPill key={selectedCli} cli={selectedCli}
              onClick={() => {
                setCliSettingsTab(selectedCli);
                setShowCliSettings(true);
              }}
            />
          )}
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
        </div>
          <div className="session-details">
            <PillSelect
              icon={<FileTextIcon size={13} />}
              label="Chi tiết phiên"
              value=""
              placement="up"
              options={[
                { value: 'logs', label: 'Nhật ký (Logs)' },
                ...(workspacePath ? [{ value: 'insights', label: 'Thống kê' }] : []),
                { value: 'telegram', label: 'Cấu hình Telegram' },
                ...(telegramStatus?.botTokenConfigured && telegramStatus.chatId
                  ? [{ value: 'telegram-toggle', label: telegramStatus.enabled ? 'Tắt Telegram' : 'Bật Telegram' }]
                  : []),
              ]}
              onChange={async action => {
                if (action === 'logs') setShowLogsModal(true);
                else if (action === 'insights') {
                  setInsightChat(null);
                  setShowInsights(true);
                } else if (action === 'telegram') setShowTelegramModal(true);
                else if (action === 'telegram-toggle') {
                  try {
                    setTelegramStatus(await api.toggleTelegramBridge(!telegramStatus?.enabled));
                  } catch {
                    setShowTelegramModal(true);
                  }
                }
              }}
              footer={close => (
                <div className="session-details-content">
                  <dl>
                    <dt>ID phiên</dt><dd>{session?.sessionId ?? 'Chưa có phiên'}</dd>
                    <dt>CLI</dt><dd>{activeCliInfo?.version || cliDisplayName}</dd>
                    <dt>Terminal</dt><dd>ConPTY Binary{dims ? ` · ${dims.cols} cột × ${dims.rows} dòng` : ''}</dd>
                    <dt>Quyền CLI</dt><dd>{permissionMode === 'full-access' ? 'Toàn quyền' : 'Mặc định'}</dd>
                    <dt>Mức suy luận</dt><dd>{reasoningEffort === 'default' ? 'Mặc định' : reasoningEffort}</dd>
                    {session?.tunnelName && <><dt>Đường hầm</dt><dd>{session.tunnelName}</dd></>}
                  </dl>
                  {session && isSessionActive && (
                    <LiveContextPill key={session.sessionId} sessionId={session.sessionId}
                      onOpen={chat => {
                        close();
                        setInsightChat(chat);
                        setShowInsights(true);
                      }} />
                  )}
                </div>
              )}
            />
          </div>
      </footer>

      {showLayouts && (
        <WorkspaceLayoutsModal
          onClose={() => setShowLayouts(false)}
          onSave={name => captureWorkspaceLayout(name, tabs, activeTabId, splitTabId, {
            visible: showCodePane, side: ideSide, width: ideWidthPct,
            treeOnly: ideTreeOnly, treeWidth: ideTreeOnlyWidthPx,
          })}
          onOpen={layout => {
            const restored = applyWorkspaceLayout(layout, tabs);
            setTabs(restored.tabs);
            setActiveTabId(restored.activeTabId);
            setSplitTabId(restored.splitTabId);
            setShowCodePane(layout.codePane.visible);
            setIdeSide(layout.codePane.side);
            setIdeWidthPct(layout.codePane.width);
            setIdeTreeOnly(layout.codePane.treeOnly);
            setIdeTreeOnlyWidthPx(layout.codePane.treeWidth);
            setShowLayouts(false);
          }}
        />
      )}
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

      {convModal?.type === 'rename' && (
        <div className="modal-backdrop" onClick={() => !convActionBusy && setConvModal(null)}>
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Đổi tên phiên chat</h3>
              <button className="btn btn-icon-mini" aria-label="Đóng" onClick={() => !convActionBusy && setConvModal(null)}>
                <XIcon size={13} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Tên gợi nhớ (ID: <code>{convModal.id.slice(0, 8)}</code>)
              </label>
              <input
                type="text"
                className="text-input"
                value={convRenameDraft}
                onChange={(e) => setConvRenameDraft(e.target.value)}
                placeholder="Nhập tên gợi nhớ..."
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !convActionBusy) void handleSaveConvRename();
                }}
              />
            </div>
            <div className="modal-foot" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
              <button className="btn" disabled={convActionBusy} onClick={() => setConvModal(null)}>
                Hủy
              </button>
              <button className="btn btn-primary" disabled={convActionBusy} onClick={() => void handleSaveConvRename()}>
                {convActionBusy ? 'Đang lưu...' : 'Lưu tên'}
              </button>
            </div>
          </div>
        </div>
      )}

      {convModal?.type === 'detail' && (
        <div className="modal-backdrop" onClick={() => setConvModal(null)}>
          <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Chi tiết phiên chat</h3>
              <button className="btn btn-icon-mini" aria-label="Đóng" onClick={() => setConvModal(null)}>
                <XIcon size={13} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
              {convModal.loading ? (
                <div style={{ color: 'var(--text-muted)' }}>Đang tải chi tiết phiên...</div>
              ) : (
                <>
                  <div><strong>Tên:</strong> {convModal.detail?.title || convModal.title}</div>
                  <div><strong>ID:</strong> <code>{convModal.id}</code></div>
                  {convModal.detail?.workspace && <div><strong>Workspace:</strong> {convModal.detail.workspace}</div>}
                  {convModal.detail?.modified && <div><strong>Cập nhật:</strong> {convModal.detail.modified}</div>}
                  {convModal.detail?.size && <div><strong>Dung lượng:</strong> {convModal.detail.size}</div>}
                  {convModal.detail?.preview && (
                    <pre style={{ margin: '6px 0 0', padding: 10, borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 11.5 }}>
                      {convModal.detail.preview}
                    </pre>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {convModal?.type === 'delete' && (
        <ConfirmModal
          title="Xác nhận xóa phiên chat"
          message={`Bạn có chắc muốn chuyển phiên chat "${convModal.title}" (${convModal.id.slice(0, 8)}) vào Thùng rác tạm? (Có thể khôi phục trong 30 ngày trước khi tự xóa hẳn.)`}
          confirmLabel={convActionBusy ? 'Đang chuyển...' : 'Chuyển vào Thùng rác'}
          onConfirm={() => void handleConfirmConvDelete()}
          onCancel={() => !convActionBusy && setConvModal(null)}
        />
      )}

      {convModal?.type === 'delete-all' && (
        <ConfirmModal
          title="Xác nhận xóa tất cả phiên chat"
          message={`Bạn có chắc muốn chuyển TẤT CẢ ${convModal.ids?.length ?? 0} phiên chat của "${convModal.title}" vào Thùng rác tạm? (Tự xóa vĩnh viễn sau 30 ngày.)`}
          confirmLabel={convActionBusy ? 'Đang chuyển...' : `Chuyển vào Thùng rác (${convModal.ids?.length ?? 0})`}
          onConfirm={() => void handleConfirmConvDeleteAll()}
          onCancel={() => !convActionBusy && setConvModal(null)}
        />
      )}

      {convModal?.type === 'manage' && (() => {
        const q = convManageFilter.trim().toLowerCase();
        const filteredConvs = q
          ? visibleAgyConversations.filter(
              (c) =>
                (c.title || '').toLowerCase().includes(q) ||
                c.id.toLowerCase().includes(q) ||
                (c.workspace || '').toLowerCase().includes(q)
            )
          : visibleAgyConversations;
        const allFilteredSelected =
          filteredConvs.length > 0 && filteredConvs.every((c) => convSelectedIds.includes(c.id));
        const selectedBytes = visibleAgyConversations
          .filter((c) => convSelectedIds.includes(c.id))
          .reduce((sum, c) => sum + parseSizeToBytes(c.size), 0);
        return (
          <div className="modal-backdrop" onClick={() => !convActionBusy && setConvModal(null)}>
            <div className="modal-card" style={{ maxWidth: 640, maxHeight: '88vh', display: 'flex', flexDirection: 'column', gap: 10 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <h3 className="modal-title">Quản lý &amp; Xóa phiên chat</h3>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={convActionBusy}
                  onClick={() => setConvModal(null)}
                  aria-label="Đóng"
                >
                  <XIcon size={13} />
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-icon-mini ${convManageTab === 'active' ? 'btn-primary' : ''}`}
                  onClick={() => setConvManageTab('active')}
                >
                  Phiên đang có ({visibleAgyConversations.length})
                </button>
                <button
                  type="button"
                  className={`btn btn-icon-mini ${convManageTab === 'trash' ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setConvManageTab('trash');
                    refreshTrashedConvs();
                  }}
                >
                  Thùng rác 30 ngày ({trashedConvs.length})
                </button>
              </div>

              {convManageErr && (
                <div style={{ fontSize: 12, color: '#fca5a5', background: 'rgba(220, 38, 38, 0.12)', border: '1px solid rgba(220, 38, 38, 0.45)', borderRadius: 6, padding: '6px 9px' }}>
                  Lỗi: {convManageErr}
                </div>
              )}

              {convManageTab === 'active' ? (
                <>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      style={{ flex: 1, minWidth: 180 }}
                      value={convManageFilter}
                      onChange={(e) => setConvManageFilter(e.target.value)}
                      placeholder="Tìm tên phiên chat hoặc ID..."
                    />
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      onClick={() => {
                        if (allFilteredSelected) {
                          const fSet = new Set(filteredConvs.map((c) => c.id));
                          setConvSelectedIds((prev) => prev.filter((id) => !fSet.has(id)));
                        } else {
                          setConvSelectedIds((prev) => Array.from(new Set([...prev, ...filteredConvs.map((c) => c.id)])));
                        }
                      }}
                    >
                      {allFilteredSelected ? 'Bỏ chọn hết' : `Chọn tất cả (${filteredConvs.length})`}
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, overflowY: 'auto', maxHeight: 340, paddingRight: 4 }}>
                    {filteredConvs.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--text-dim)', padding: '12px 0', textAlign: 'center' }}>
                        Không có phiên chat nào khớp.
                      </div>
                    ) : (
                      filteredConvs.map((c) => {
                        const checked = convSelectedIds.includes(c.id);
                        return (
                          <label
                            key={c.id}
                            style={{
                              display: 'flex',
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 10,
                              padding: '7px 10px',
                              borderRadius: 6,
                              border: `1px solid ${checked ? 'rgba(220, 38, 38, 0.65)' : 'var(--border-subtle)'}`,
                              background: checked ? 'rgba(220, 38, 38, 0.12)' : 'var(--bg-elevated, #18202a)',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              style={{ flexShrink: 0, margin: 0 }}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setConvSelectedIds((prev) => (prev.includes(c.id) ? prev : [...prev, c.id]));
                                } else {
                                  setConvSelectedIds((prev) => prev.filter((id) => id !== c.id));
                                }
                              }}
                            />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                                {c.pinned && <span className="statusbar-pill">Ghim</span>}
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {c.title || c.id.slice(0, 8)}
                                </span>
                                <span style={{ fontSize: 10.5, color: '#34d399', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                                  {c.size || '0 B'}
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                {c.workspace ? `${c.workspace} · ` : ''}
                                {c.modified || c.id.slice(0, 8)}
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Đã chọn: <strong>{convSelectedIds.length}</strong> phiên
                      {convSelectedIds.length > 0 && (
                        <>
                          {' · '}Tổng: <strong style={{ color: '#34d399', fontFamily: 'var(--font-mono)' }}>{formatBytesClient(selectedBytes)}</strong>
                        </>
                      )}
                    </span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-icon-mini"
                        disabled={convActionBusy}
                        onClick={() => setConvModal(null)}
                      >
                        Đóng
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={convActionBusy || convSelectedIds.length === 0}
                        onClick={() => void handleDeleteSelectedConvs()}
                      >
                        <span style={{ color: '#ef4444', display: 'inline-flex' }}>
                          <TrashIcon size={12} />
                        </span>
                        <span>{convActionBusy ? 'Đang chuyển...' : `Xóa đã chọn (${convSelectedIds.length})`}</span>
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Các phiên đã xóa được lưu tạm 30 ngày trước khi tự động xóa hẳn.
                    </span>
                    {trashedConvs.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={convActionBusy}
                        onClick={async () => {
                          setConvActionBusy(true);
                          setConvManageErr(null);
                          try {
                            await api.emptyAgyConversationTrash();
                            refreshTrashedConvs();
                          } catch (err) {
                            setConvManageErr(err instanceof Error ? err.message : String(err));
                          } finally {
                            setConvActionBusy(false);
                          }
                        }}
                      >
                        <span style={{ color: '#ef4444', display: 'inline-flex' }}>
                          <TrashIcon size={12} />
                        </span>
                        <span>Dọn sạch thùng rác</span>
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, overflowY: 'auto', maxHeight: 340, paddingRight: 4 }}>
                    {trashedConvs.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--text-dim)', padding: '16px 0', textAlign: 'center' }}>
                        Thùng rác trống.
                      </div>
                    ) : (
                      trashedConvs.map((t) => (
                        <div
                          key={t.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '7px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--border-subtle)',
                            background: 'var(--bg-elevated, #18202a)',
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
                              <span style={{ fontSize: 10.5, color: '#34d399', fontFamily: 'var(--font-mono)' }}>{t.size}</span>
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              {t.workspace ? `${t.workspace} · ` : ''}Còn {t.daysLeft} ngày tự xóa
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="btn btn-primary btn-icon-mini"
                              disabled={convActionBusy}
                              onClick={async () => {
                                setConvActionBusy(true);
                                setConvManageErr(null);
                                try {
                                  await api.restoreTrashedAgyConversation(t.id);
                                  refreshTrashedConvs();
                                  refreshAgyConversations();
                                } catch (err) {
                                  setConvManageErr(err instanceof Error ? err.message : String(err));
                                } finally {
                                  setConvActionBusy(false);
                                }
                              }}
                            >
                              Khôi phục
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={convActionBusy}
                              onClick={async () => {
                                setConvActionBusy(true);
                                setConvManageErr(null);
                                try {
                                  await api.emptyAgyConversationTrash(t.id);
                                  refreshTrashedConvs();
                                } catch (err) {
                                  setConvManageErr(err instanceof Error ? err.message : String(err));
                                } finally {
                                  setConvActionBusy(false);
                                }
                              }}
                            >
                              <span style={{ color: '#ef4444', display: 'inline-flex' }}>
                                <TrashIcon size={12} />
                              </span>
                              <span>Xóa hẳn</span>
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })()}

      {dueGitSchedule?.dueAction && (
        <div className="modal-backdrop" onClick={() => {}}>
          <div className="modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                Đến lịch Git {dueGitSchedule.dueAction.kind === 'pull' ? 'Pull đầu giờ' : 'Push cuối buổi'} ({dueGitSchedule.dueAction.scheduledTime})
              </h3>
              <button
                className="btn btn-icon-mini"
                aria-label="Hoãn 15 phút"
                disabled={dueGitBusy}
                onClick={async () => {
                  if (!dueGitSchedule.dueAction) return;
                  setDueGitBusy(true);
                  await api.dismissGitSchedule({
                    workspace: workspacePath,
                    slotKey: dueGitSchedule.dueAction.slotKey,
                    snoozeMinutes: 15,
                  }).catch(() => {});
                  setDueGitBusy(false);
                  setDueGitSchedule(null);
                }}
              >
                <XIcon size={13} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5 }}>
              <div>
                <strong>Dự án:</strong> <code>{workspacePath}</code> ({dueGitSchedule.branch || 'main'})
              </div>
              <div>
                <strong>Thao tác:</strong>{' '}
                {dueGitSchedule.dueAction.kind === 'pull'
                  ? `git pull --rebase origin ${dueGitSchedule.branch || 'main'}`
                  : `git add -A && git commit && git push origin ${dueGitSchedule.branch || 'main'}`}
              </div>
              {dueGitSchedule.dueAction.kind === 'push' && (
                <>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>Commit Message</span>
                    <input
                      className="input"
                      style={{ height: 32, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                      value={dueGitCommitDraft}
                      onChange={(e) => setDueGitCommitDraft(e.target.value)}
                    />
                  </label>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    Thay đổi hiện tại ({dueGitSchedule.changedFiles.length} file):
                  </div>
                  <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', maxHeight: 120, overflow: 'auto', fontSize: 11 }}>
                    {dueGitSchedule.changedFiles.length > 0
                      ? dueGitSchedule.changedFiles.join('\n')
                      : '(Working tree sạch — chỉ push commit nếu có)'}
                  </pre>
                </>
              )}
            </div>
            <div className="modal-foot" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              <div style={{ display: 'inline-flex', gap: 6 }}>
                <button
                  className="btn"
                  disabled={dueGitBusy}
                  onClick={async () => {
                    if (!dueGitSchedule.dueAction) return;
                    setDueGitBusy(true);
                    await api.dismissGitSchedule({
                      workspace: workspacePath,
                      slotKey: dueGitSchedule.dueAction.slotKey,
                    }).catch(() => {});
                    setDueGitBusy(false);
                    setDueGitSchedule(null);
                  }}
                >
                  Bỏ qua hôm nay
                </button>
                <button
                  className="btn"
                  disabled={dueGitBusy}
                  onClick={async () => {
                    if (!dueGitSchedule.dueAction) return;
                    setDueGitBusy(true);
                    await api.dismissGitSchedule({
                      workspace: workspacePath,
                      slotKey: dueGitSchedule.dueAction.slotKey,
                      snoozeMinutes: 15,
                    }).catch(() => {});
                    setDueGitBusy(false);
                    setDueGitSchedule(null);
                  }}
                >
                  Hoãn 15 phút
                </button>
              </div>
              <button
                className="btn btn-primary"
                disabled={dueGitBusy}
                onClick={async () => {
                  if (!dueGitSchedule.dueAction) return;
                  setDueGitBusy(true);
                  try {
                    const res = await api.runGitSchedule({
                      workspace: workspacePath,
                      kind: dueGitSchedule.dueAction.kind,
                      commitMessage: dueGitCommitDraft,
                      slotKey: dueGitSchedule.dueAction.slotKey,
                    });
                    if (res.ok) {
                      setInfoMsg(`Git ${dueGitSchedule.dueAction.kind.toUpperCase()} thành công: ${res.message}`);
                    } else {
                      setBannerMsg(`Git ${dueGitSchedule.dueAction.kind.toUpperCase()} lỗi: ${res.message}`);
                    }
                    setDueGitSchedule(null);
                  } catch (err) {
                    setBannerMsg(`Lỗi Git: ${err instanceof Error ? err.message : String(err)}`);
                  } finally {
                    setDueGitBusy(false);
                  }
                }}
              >
                {dueGitBusy ? 'Đang chạy...' : 'Chấp nhận chạy ngay'}
              </button>
            </div>
          </div>
        </div>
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
              ? `Khôi phục toàn bộ file đã sửa về checkpoint gần nhất ("${undoPreviewStatus.latestLabel ?? 'Checkpoint'}") bằng Shadow Git? Các thay đổi chưa lưu sau checkpoint sẽ bị hoàn tác (bản hiện tại được sao lưu trong /timeline).`
              : undoPreviewStatus && undoPreviewStatus.count >= 2
              ? `Đưa mã nguồn lùi về checkpoint trước "${undoPreviewStatus.latestLabel ?? ''}"? Bản hiện tại được sao lưu trong /timeline.`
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

      {showTunnelModal && (
        <TunnelModal
          onChanged={refreshTunnels}
          onClose={() => setShowTunnelModal(false)}
        />
      )}

      {showGitManager && workspacePath && (
        <GitManagerModal
          workspacePath={workspacePath}
          onAskAiAboutConflict={(prompt) => {
            setComposerDraftInjection({ id: Date.now(), text: prompt });
            setShowGitManager(false);
          }}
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
          canLaunchAgy={Boolean(workspacePath && !missingTunnel(activeTab) && !isSessionActive && cliStatus?.agy?.available)}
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
            const initDims = estimateInitialTerminalDims();
            const res = await api.createSession('agy', workspacePath, initDims.cols, initDims.rows, {
              tunnelId: activeTab.tunnelId || undefined,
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

      {showInsights && workspacePath && (
        <SessionInsightsModal
          workspacePath={workspacePath}
          initialSession={insightChat}
          onInsert={
            isSessionActive
              ? (text) => {
                  setComposerDraftInjection({ id: Date.now(), text });
                  closeInsights();
                }
              : undefined
          }
          onClose={closeInsights}
        />
      )}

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
