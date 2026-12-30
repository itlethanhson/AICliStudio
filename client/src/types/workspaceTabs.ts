import { isShellCli, TerminalActivity } from '@aiclistudio/shared';
import type { CliId, SessionState } from '@aiclistudio/shared';
import type { SessionInfo } from '../api';
import type { StructuredLogCard } from '../utils/structuredLogParser';

type ProjectWorkspace = Pick<WorkspaceTab,
  'cli' | 'workspacePath' | 'agyConversationId' | 'claudeConversationId' | 'codexConversationId' | 'tunnelId'
>;

export type WorkspaceViewMode = 'terminal' | 'structured' | 'side-by-side';

function restoreViewMode(cli: CliId, mode: unknown): WorkspaceViewMode {
  if (isShellCli(cli)) return 'terminal';
  return mode === 'structured' || mode === 'side-by-side' ? mode : 'terminal';
}

export interface WorkspaceTab {
  projectBeforeSystem?: ProjectWorkspace;
  activity: TerminalActivity;
  id: string;
  cli: CliId;
  workspacePath: string;
  session: SessionInfo | null;
  sessionState: SessionState | null;
  dims: { cols: number; rows: number } | null;
  reconnectKey: number;
  takenOver: boolean;
  controllerReady: boolean;
  viewMode: WorkspaceViewMode;
  structuredCards: StructuredLogCard[];
  agyConversationId: string;
  claudeConversationId: string;
  codexConversationId: string;
  tunnelId?: string;
}

export type ChatCli = 'claude' | 'codex';

export const isChatCli = (cli: CliId): cli is ChatCli => cli === 'claude' || cli === 'codex';

/** The chat this tab opens again when its CLI is started or restarted. */
export function chatIdOf(tab: WorkspaceTab, cli: CliId): string {
  if (cli === 'claude') return tab.claudeConversationId;
  if (cli === 'codex') return tab.codexConversationId;
  return cli === 'agy' ? tab.agyConversationId : '';
}

export const withChatId = (cli: ChatCli, id: string): Partial<WorkspaceTab> =>
  cli === 'claude' ? { claudeConversationId: id } : { codexConversationId: id };

interface PersistedTabSnapshot {
  projectBeforeSystem?: ProjectWorkspace;
  id: string;
  cli: CliId;
  workspacePath: string;
  sessionId: string | null;
  agyConversationId: string;
  claudeConversationId?: string;
  codexConversationId?: string;
  viewMode: WorkspaceViewMode;
  tunnelId?: string;
}

interface PersistedWorkspaceState {
  tabs: PersistedTabSnapshot[];
  activeTabId: string;
  splitTabId: string | null;
}

const STORAGE_KEY = 'aicli_workspace_tabs_v1';

export function makeTabId(): string {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createEmptyTab(
  cli: CliId,
  workspacePath: string,
  overrides: Partial<WorkspaceTab> = {}
): WorkspaceTab {
  return {
    activity: new TerminalActivity(),
    id: makeTabId(),
    cli,
    workspacePath,
    session: null,
    sessionState: null,
    dims: null,
    reconnectKey: 0,
    takenOver: false,
    controllerReady: false,
    viewMode: 'terminal',
    structuredCards: [],
    agyConversationId: '',
    claudeConversationId: '',
    codexConversationId: '',
    tunnelId: '',
    ...overrides,
  };
}

let lastSavedTabsJson: string | null = null;

function snapshotTabs(tabs: WorkspaceTab[], activeTabId: string, splitTabId: string | null): PersistedWorkspaceState {
  return {
    tabs: tabs.map((t) => ({
      id: t.id,
      cli: t.cli,
      workspacePath: t.workspacePath,
      projectBeforeSystem: t.projectBeforeSystem,
      sessionId: t.session && t.sessionState !== 'exited' ? t.session.sessionId : null,
      agyConversationId: t.agyConversationId,
      claudeConversationId: t.claudeConversationId || undefined,
      codexConversationId: t.codexConversationId || undefined,
      viewMode: t.viewMode,
      tunnelId: t.tunnelId || undefined,
    })),
    activeTabId,
    splitTabId,
  };
}

export function saveTabsState(tabs: WorkspaceTab[], activeTabId: string, splitTabId: string | null): void {
  try {
    const json = JSON.stringify(snapshotTabs(tabs, activeTabId, splitTabId));
    if (json === lastSavedTabsJson) return;
    localStorage.setItem(STORAGE_KEY, json);
    lastSavedTabsJson = json;
  } catch {
    // ignore storage quota errors
  }
}


export interface WorkspaceLayout extends PersistedWorkspaceState {
  id: string;
  name: string;
  codePane: { visible: boolean; side: 'left' | 'right'; width: number; treeOnly: boolean; treeWidth: number };
}

const LAYOUTS_KEY = 'aicli_workspace_layouts_v1';

export function captureWorkspaceLayout(
  name: string, tabs: WorkspaceTab[], activeTabId: string, splitTabId: string | null,
  codePane: WorkspaceLayout['codePane']
): WorkspaceLayout {
  return { id: makeTabId(), name, ...snapshotTabs(tabs, activeTabId, splitTabId), codePane };
}

export function loadWorkspaceLayouts(): WorkspaceLayout[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LAYOUTS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(layout => layout && typeof layout.id === 'string' && typeof layout.name === 'string' &&
      Array.isArray(layout.tabs) && layout.tabs.length > 0 &&
      layout.tabs.every((tab: PersistedTabSnapshot) => tab && typeof tab.id === 'string' &&
        typeof tab.cli === 'string' && typeof tab.workspacePath === 'string') &&
      layout.codePane && ['left', 'right'].includes(layout.codePane.side) &&
      Number.isFinite(layout.codePane.width) && Number.isFinite(layout.codePane.treeWidth));
  } catch {
    return [];
  }
}

export function storeWorkspaceLayouts(layouts: WorkspaceLayout[]) {
  localStorage.setItem(LAYOUTS_KEY, JSON.stringify(layouts));
}

export function applyWorkspaceLayout(layout: WorkspaceLayout, current: WorkspaceTab[]) {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  const restored = layout.tabs.map(saved => {
    const live = current.find(tab => !used.has(tab.id) && saved.sessionId &&
      tab.session?.sessionId === saved.sessionId && tab.sessionState !== 'exited' && tab.sessionState !== 'closing');
    const reusable = live ?? current.find(tab => !used.has(tab.id) && (!tab.session || tab.sessionState === 'exited') &&
      (tab.id === saved.id || tab.id === `${layout.id}-${saved.id}`) &&
      tab.cli === saved.cli && tab.workspacePath === saved.workspacePath);
    const viewMode = restoreViewMode(live?.cli ?? saved.cli, saved.viewMode);
    const restoredId = `${layout.id}-${saved.id}`;
    const freeId = current.some(tab => tab.id === restoredId) ? makeTabId() : restoredId;
    const tab = live ? { ...live, viewMode } : createEmptyTab(saved.cli, saved.workspacePath, {
      id: reusable?.id ?? freeId,
      projectBeforeSystem: saved.projectBeforeSystem,
      agyConversationId: saved.agyConversationId || '',
      claudeConversationId: saved.claudeConversationId || '',
      codexConversationId: saved.codexConversationId || '',
      tunnelId: saved.tunnelId || '',
      viewMode,
    });
    ids.set(saved.id, tab.id);
    used.add(tab.id);
    return tab;
  });
  const activeTabId = ids.get(layout.activeTabId) ?? restored[0].id;
  const split = layout.splitTabId ? ids.get(layout.splitTabId) : undefined;
  return {
    tabs: [...restored, ...current.filter(tab => !used.has(tab.id))],
    activeTabId,
    splitTabId: split && split !== activeTabId ? split : null,
  };
}

export function restoreTabsState(
  liveSessions: SessionInfo[],
  fallbackCli: CliId,
  fallbackWorkspace: string
): { tabs: WorkspaceTab[]; activeTabId: string; splitTabId: string | null } {
  const liveById = new Map(
    liveSessions.filter(s => s.state !== 'closing' && s.state !== 'exited').map(s => [s.sessionId, s])
  );
  const matchedLiveIds = new Set<string>();

  let persisted: PersistedWorkspaceState | null = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) persisted = JSON.parse(raw) as PersistedWorkspaceState;
  } catch {
    persisted = null;
  }

  const tabs: WorkspaceTab[] = [];
  if (persisted && Array.isArray(persisted.tabs) && persisted.tabs.length > 0) {
    for (const item of persisted.tabs) {
      if (item.sessionId && matchedLiveIds.has(item.sessionId)) continue;
      const live = item.sessionId ? liveById.get(item.sessionId) : undefined;
      if (live) matchedLiveIds.add(live.sessionId);
      tabs.push(
        createEmptyTab(live ? live.cli : item.cli || fallbackCli, live ? live.workspaceRoot : item.workspacePath || fallbackWorkspace, {
          id: item.id || makeTabId(),
          projectBeforeSystem: item.projectBeforeSystem,
          session: live ?? null,
          sessionState: live ? live.state : null,
          agyConversationId: item.agyConversationId || '',
          claudeConversationId: item.claudeConversationId || '',
          codexConversationId: item.codexConversationId || '',
          viewMode: restoreViewMode(live?.cli ?? item.cli, item.viewMode),
          // A running session knows which tunnel it really uses
          tunnelId: (live ? live.tunnelId : item.tunnelId) || '',
        })
      );
    }
  }

  for (const live of liveById.values()) {
    if (matchedLiveIds.has(live.sessionId)) continue;
    tabs.push(
      createEmptyTab(live.cli, live.workspaceRoot, {
        session: live,
        sessionState: live.state,
        tunnelId: live.tunnelId || '',
      })
    );
  }

  if (tabs.length === 0) {
    tabs.push(createEmptyTab(fallbackCli, fallbackWorkspace));
  }

  const activeTabId = tabs.some((t) => t.id === persisted?.activeTabId)
    ? persisted!.activeTabId
    : tabs[0].id;
  const splitTabId =
    persisted?.splitTabId &&
    persisted.splitTabId !== activeTabId &&
    tabs.some((t) => t.id === persisted?.splitTabId)
      ? persisted.splitTabId
      : null;

  return { tabs, activeTabId, splitTabId };
}
