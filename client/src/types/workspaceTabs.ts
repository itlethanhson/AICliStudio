import { TerminalActivity } from '@aiclistudio/shared';
import type { CliId, SessionState } from '@aiclistudio/shared';
import type { SessionInfo } from '../api';
import type { StructuredLogCard } from '../utils/structuredLogParser';

export interface WorkspaceTab {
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
  viewMode: 'terminal' | 'structured';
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
  id: string;
  cli: CliId;
  workspacePath: string;
  sessionId: string | null;
  agyConversationId: string;
  claudeConversationId?: string;
  codexConversationId?: string;
  viewMode: 'terminal' | 'structured';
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

export function saveTabsState(
  tabs: WorkspaceTab[],
  activeTabId: string,
  splitTabId: string | null
): void {
  try {
    const payload: PersistedWorkspaceState = {
      tabs: tabs.map((t) => ({
        id: t.id,
        cli: t.cli,
        workspacePath: t.workspacePath,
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
    const json = JSON.stringify(payload);
    if (json === lastSavedTabsJson) return;
    localStorage.setItem(STORAGE_KEY, json);
    lastSavedTabsJson = json;
  } catch {
    // ignore storage quota errors
  }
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
          session: live ?? null,
          sessionState: live ? live.state : null,
          agyConversationId: item.agyConversationId || '',
          claudeConversationId: item.claudeConversationId || '',
          codexConversationId: item.codexConversationId || '',
          viewMode: item.viewMode === 'structured' ? 'structured' : 'terminal',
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
