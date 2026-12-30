import type { AuthCli, InsightOverview, InsightSessionItem, LiveContext, SessionInsight, CliLoginState, CliPlan, CliQuotaWindow, CliUsageView, CliId, PermissionMode, ReasoningEffort, SessionState } from '@aiclistudio/shared';

const TOKEN_STORAGE_KEY = 'aiclistudio_session_token';

export function initSessionToken(): string | null {
  const hash = window.location.hash;
  if (hash.startsWith('#token=')) {
    const token = decodeURIComponent(hash.slice('#token='.length));
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return token;
    }
  }
  return sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

export function getSessionToken(): string | null {
  return sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = getSessionToken();
  if (!token) {
    throw new Error('NO_SESSION_TOKEN');
  }

  const headers = new Headers(init.headers);
  headers.set('X-AICli-Token', token);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new Error('UNAUTHORIZED_TOKEN');
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string; message?: string };
  if (!res.ok) {
    throw new ApiError(data.message || data.error || `HTTP_${res.status}`, res.status, data.code || data.error);
  }
  return data as T;
}

export interface CliStatusItem {
  available: boolean;
  version?: string;
  path?: string;
  versionWarning?: string;
  error?: string;
  name?: string;
  builtin?: boolean;
  defaultModel?: string;
  models?: string[];
}

export interface CustomCliDefinition {
  id: string;
  name: string;
  command: string;
  args: string[];
  modelFlag: string;
  defaultModel: string;
  models: string[];
  baseUrl: string;
  envVars: Record<string, string>;
  testArgs: string[];
  enabled: boolean;
}

export interface ModelProfileView {
  id: string;
  name: string;
  targetCli: string;
  provider: string;
  baseUrl: string;
  apiKeyConfigured: boolean;
  apiKeyMasked: string;
  model: string;
  authHeader: 'bearer' | 'x-api-key' | 'none';
}

export interface ProbeModelsResult {
  ok: boolean;
  latencyMs: number;
  models: string[];
  endpointUsed?: string;
  error?: string;
}

export type CliStatusResponse = Record<CliId, CliStatusItem>;

export interface SessionInfo {
  sessionId: string;
  cli: CliId;
  workspaceRoot: string;
  state: SessionState;
  cols: number;
  rows: number;
  exitCode: number | null;
  permissionMode: PermissionMode;
  reasoningEffort: ReasoningEffort;
  tunnelId?: string;
  tunnelName?: string;
}

export type TunnelKind = 'ssh' | 'proxy';
export type TunnelExpiringStatus = 'none' | 'ok' | 'soon' | 'expired';

export interface TunnelProfileView {
  id: string;
  name: string;
  kind: TunnelKind;
  host: string;
  port: number;
  username: string;
  passwordConfigured: boolean;
  passwordMasked: string;
  proxyUrl: string;
  enableJavaProxy: boolean;
  countryHint: string;
  renewDays: number;
  renewUrl: string;
  updatedAt: string;
  expiresAt: string;
  remainingHours: number | null;
  expiringStatus: TunnelExpiringStatus;
}

export interface TunnelTestResult {
  ok: boolean;
  latencyMs: number;
  ip?: string;
  countryCode?: string;
  country?: string;
  city?: string;
  error?: string;
}

export interface DirListResponse {
  current: string;
  parent: string | null;
  drives: string[];
  dirs: { name: string; fullPath: string }[];
}

export interface PromptSnippet {
  id: string;
  title: string;
  content: string;
  builtin?: boolean;
}

export interface GitIdentitySide {
  name: string;
  email: string;
}

export interface GitWorkspaceInfo {
  workspace: string;
  isGitRepo: boolean;
  currentBranch: string | null;
  dirtyCount: number;
  remoteOrigin: string;
  globalIdentity: GitIdentitySide;
  localIdentity: GitIdentitySide;
  ghUser: string | null;
}

export interface GitBranchItem {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string;
  track: string;
}

export interface ManagedGitRepoItem {
  path: string;
  name: string;
  exists: boolean;
  isGitRepo: boolean;
  branch: string | null;
  dirtyCount: number;
  remoteOrigin: string | null;
}

export interface GitHubRepoItem {
  nameWithOwner: string;
  url: string;
  isPrivate: boolean;
  updatedAt: string;
}

export interface GitSyncStatus {
  isGitRepo: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
  dirtyCount: number;
  hasRemote: boolean;
  conflictFiles: string[];
}

export interface GitHubPullRequestItem {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  mergeable: string;
  updatedAt: string;
  author?: { login?: string };
}

export interface GitWorkingFileItem {
  path: string;
  code: string;
  staged: boolean;
  unstaged: boolean;
  conflict: boolean;
}

export interface GitWorkingTreeState {
  files: GitWorkingFileItem[];
  inMerge: boolean;
  inRebase: boolean;
}

export interface CustomSlashCommand {
  id: string;
  cli: CliId | 'all';
  cmd: string;
  desc: string;
}

export interface SavedAttachment {
  relativePath: string;
  filename: string;
  sizeBytes: number;
}

export interface CheckpointStatus {
  count: number;
  dirty: boolean;
  latestLabel: string | null;
  latestAt: string | null;
}

export interface CheckpointUndoResult {
  restored: boolean;
  mode: 'working-tree' | 'previous-commit' | 'none';
  restoredLabel: string | null;
  status: CheckpointStatus;
}

export interface CheckpointTimelineEntry {
  hash: string;
  shortHash: string;
  label: string;
  createdAt: string;
  isHead: boolean;
}

export interface CheckpointTimelineResult {
  status: CheckpointStatus;
  entries: CheckpointTimelineEntry[];
}

export interface CheckpointDiffResult {
  hash: string;
  shortHash: string;
  label: string;
  createdAt: string;
  files: Array<{ status: string; path: string }>;
  patch: string;
}

export interface CheckpointRestoreResult {
  restored: boolean;
  restoredHash: string;
  restoredLabel: string | null;
  status: CheckpointStatus;
}

export type RuleTargetState = 'missing' | 'symlink' | 'synced' | 'custom';

export interface SharedContextData {
  rulesExists: boolean;
  rulesContent: string;
  agentsMd: RuleTargetState;
  claudeMd: RuleTargetState;
  handoffExists: boolean;
  handoffContent: string;
  handoffUpdatedAt: string | null;
}

export interface ClaudeSettingsView {
  latestModels?: Record<string, string>;
  path: string;
  exists: boolean;
  baseUrl: string;
  authTokenMasked: string;
  apiKeyMasked: string;
  model: string;
}

export interface CodexSettingsView {
  models?: string[];
  path: string;
  exists: boolean;
  model: string;
  modelProvider: string;
  providerBaseUrl: string;
  providerEnvKey: string;
  envPassthrough: string[];
}

export type AgyResetState = 'full' | 'countdown' | 'ready' | 'unknown';
export type AgyAccountState = 'authenticated' | 'logged_out' | 'not_installed' | 'unavailable';

export interface AgyQuotaItem {
  quotaKey: string;
  label: string;
  remainingPct: number;
  resetAt: string | null;
  resetState: AgyResetState;
  deltaPoints: number | null;
}

export interface AgyAccountStatus {
  accountState: AgyAccountState;
  accountEmail?: string | null;
  installed: boolean;
  loggedIn: boolean;
  checkedAt: string;
  fromCache: boolean;
  cooldownRemainingSec: number;
  useG1Credits: boolean;
  usageLines: string[];
  quotas: AgyQuotaItem[];
  error?: string;
}

export interface AgyUsageHistoryEntry {
  ts: string;
  quotas: Array<{
    quotaKey: string;
    label: string;
    remainingPct: number;
    resetAt: string | null;
  }>;
}

export interface AgyCachedAccountEntry {
  accountId: string;
  displayName: string;
  lastCheckedAt: string;
  lastLoggedInAt: string;
  isActive: boolean;
  quotas: Array<{
    quotaKey: string;
    label: string;
    remainingPct: number;
    resetAt: string | null;
    resetState: AgyResetState;
  }>;
  fullRecoveryAt: string | null;
}

export interface AgyAccountsCacheStore {
  version: number;
  activeAccountId: string | null;
  accounts: AgyCachedAccountEntry[];
}

export interface SystemLogEntry {
  ts: string;
  level: string;
  message: string;
  op?: string;
  durationMs?: number;
  status?: number;
  [key: string]: unknown;
}

export type SkillScope = 'shared' | 'agy' | 'claude' | 'codex';

export interface SkillInventoryItem {
  id: string;
  name: string;
  description: string;
  sourceCli: SkillScope;
  sourcePath: string;
  installedIn: SkillScope[];
  linkedIn: SkillScope[];
}

export interface AgyModelItem {
  id: string;
  label: string;
}

export interface CliTestResult {
  ok: boolean;
  latencyMs: number;
  output?: string;
  error?: string;
}

export interface WorkspaceTreeEntry {
  name: string;
  relativePath: string;
  kind: 'dir' | 'file';
}

export interface GitChangedFile {
  status: string;
  relativePath: string;
}

export interface AgyConversationItem {
  id: string;
  size: string;
  modified: string;
  status: string;
  title: string;
  pinned?: boolean;
  workspace?: string;
  workspacePaths?: string[];
}

export interface SavedChatItem {
  id: string;
  title: string;
  size: string;
  modified: string;
}

export interface TrashedConversationItem {
  id: string;
  title: string;
  size: string;
  deletedAt: string;
  expiresAt: string;
  daysLeft: number;
  workspace?: string;
}

export interface HistorySessionMeta {
  sessionId: string;
  cli: CliId;
  workspaceRoot: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  bytes: number;
}

export interface ProjectContextData {
  exists: boolean;
  content: string;
  updatedAt: string | null;
  historyEnabled: boolean;
  history: HistorySessionMeta[];
}

export const api = {
  getConfig: () =>
    apiFetch<{
      recentWorkspaces: string[];
      allowedRoots: string[];
      defaultCli: CliId;
      defaultPermissionMode: PermissionMode;
      defaultReasoningEffort: ReasoningEffort;
      defaultAgyModel: string;
    }>('/api/config'),
  savePreferences: (patch: {
    cli?: CliId;
    permissionMode?: PermissionMode;
    reasoningEffort?: ReasoningEffort;
    agyModel?: string;
  }) =>
    apiFetch<{
      defaultCli: CliId;
      defaultPermissionMode: PermissionMode;
      defaultReasoningEffort: ReasoningEffort;
      defaultAgyModel: string;
    }>('/api/config/preferences', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  getCliMetadata: () =>
    apiFetch<{
      items: Array<{
        id: string;
        name: string;
        kind: 'builtin' | 'custom';
        enabled: boolean;
        defaultModel: string;
        models: string[];
        capabilities: {
          modelSelection: boolean;
          resume: boolean;
          fastTest: boolean;
          deepTest: boolean;
        };
      }>;
    }>('/api/cli/metadata'),
  getCliStatus: (forceRefresh = false) =>
    apiFetch<CliStatusResponse>(`/api/cli/status${forceRefresh ? '?refresh=1' : ''}`),
  getGitBranch: (workspacePath: string) =>
    apiFetch<{ branch: string | null }>(`/api/fs/git-branch?path=${encodeURIComponent(workspacePath)}`),
  openElevatedShell: (cli: CliId, workspacePath: string) =>
    apiFetch<{ status: 'opened' | 'cancelled'; elevated: boolean }>('/api/shells/elevated', {
      method: 'POST',
      body: JSON.stringify({ cli, workspacePath }),
    }),
  prepareSystemWorkspace: () =>
    apiFetch<{ workspacePath: string }>('/api/workspaces/system', { method: 'POST' }),
  listDirs: (dirPath?: string, signal?: AbortSignal) =>
    apiFetch<DirListResponse>(`/api/fs/dirs${dirPath ? `?path=${encodeURIComponent(dirPath)}` : ''}`, { signal }),
  listSessions: () => apiFetch<{ sessions: SessionInfo[] }>('/api/sessions'),
  createSession: (
    cli: CliId,
    workspacePath: string,
    cols: number,
    rows: number,
    options?: {
      model?: string;
      permissionMode?: PermissionMode;
      reasoningEffort?: ReasoningEffort;
      conversationId?: string;
      tunnelId?: string;
    }
  ) =>
    apiFetch<{ session: SessionInfo }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({
        cli,
        workspacePath,
        cols,
        rows,
        model: options?.model || undefined,
        permissionMode: options?.permissionMode,
        reasoningEffort: options?.reasoningEffort,
        conversationId: options?.conversationId,
        tunnelId: options?.tunnelId || undefined,
      }),
    }),
  listTunnels: () => apiFetch<{ tunnels: TunnelProfileView[] }>('/api/tunnels'),
  saveTunnel: (payload: {
    id?: string;
    name: string;
    kind: TunnelKind;
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    proxyUrl?: string;
    enableJavaProxy?: boolean;
    countryHint?: string;
    renewDays?: number;
    renewUrl?: string;
    resetExpiry?: boolean;
  }) =>
    apiFetch<{ tunnel: TunnelProfileView }>('/api/tunnels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteTunnel: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/tunnels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testTunnel: (id: string) =>
    apiFetch<TunnelTestResult>(`/api/tunnels/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  killSession: (sessionId: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),
  searchSessionFiles: (sessionId: string, q: string, kind: 'all' | 'file' | 'dir' = 'all') =>
    apiFetch<{ files: string[]; entries?: WorkspaceSearchEntry[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/files?q=${encodeURIComponent(q)}&kind=${kind}`
    ),
  uploadAttachment: (sessionId: string, mimeType: string, base64Data: string, filename?: string) =>
    apiFetch<SavedAttachment>(`/api/sessions/${encodeURIComponent(sessionId)}/attachments`, {
      method: 'POST',
      body: JSON.stringify({ mimeType, base64Data, ...(filename ? { filename } : {}) }),
    }),
  getCheckpoints: (sessionId: string) =>
    apiFetch<CheckpointStatus>(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`),
  createCheckpoint: (sessionId: string, label?: string) =>
    apiFetch<{ created: boolean; status: CheckpointStatus }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
      {
        method: 'POST',
        body: JSON.stringify({ label }),
      }
    ),
  /** Called while typing; the real checkpoint is still saved before Enter. */
  prepareCheckpoint: (sessionId: string) =>
    apiFetch<void>(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/prepare`, { method: 'POST' }),
  undoCheckpoint: (sessionId: string) =>
    apiFetch<CheckpointUndoResult>(`/api/sessions/${encodeURIComponent(sessionId)}/undo`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getCheckpointTimeline: (sessionId: string, limit = 40) =>
    apiFetch<CheckpointTimelineResult>(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/timeline?limit=${limit}`
    ),
  getCheckpointDiff: (sessionId: string, hash: string) =>
    apiFetch<CheckpointDiffResult>(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(hash)}/diff`
    ),
  restoreCheckpoint: (sessionId: string, hash: string) =>
    apiFetch<CheckpointRestoreResult>(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(hash)}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),
  getSharedContext: (sessionId: string) =>
    apiFetch<SharedContextData>(`/api/sessions/${encodeURIComponent(sessionId)}/shared-context`),
  saveSharedRules: (sessionId: string, content: string, forceOverwrite: boolean) =>
    apiFetch<SharedContextData>(`/api/sessions/${encodeURIComponent(sessionId)}/shared-context/rules`, {
      method: 'POST',
      body: JSON.stringify({ content, forceOverwrite }),
    }),
  saveHandoff: (sessionId: string, content: string) =>
    apiFetch<SharedContextData>(`/api/sessions/${encodeURIComponent(sessionId)}/shared-context/handoff`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  exportAgyToHandoff: (sessionId: string, conversationId: string) =>
    apiFetch<{ exported: boolean; content: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/shared-context/handoff-from-agy`,
      {
        method: 'POST',
        body: JSON.stringify({ conversationId }),
      }
    ),
  getCliSettings: () => apiFetch<{ claude: ClaudeSettingsView; codex: CodexSettingsView }>('/api/cli/settings'),
  saveClaudeSettings: (patch: { baseUrl?: string; authToken?: string; apiKey?: string; model?: string }) =>
    apiFetch<{ claude: ClaudeSettingsView }>('/api/cli/settings/claude', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  saveCodexSettings: (patch: {
    model?: string;
    modelProvider?: string;
    providerBaseUrl?: string;
    envPassthrough?: string[];
  }) =>
    apiFetch<{ codex: CodexSettingsView }>('/api/cli/settings/codex', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  getCodexQuota: () => apiFetch<{ quota: CliQuotaWindow[] }>('/api/cli/codex/quota'),
  getCodexUsage: (forceRefresh = false) =>
    apiFetch<CliUsageView>(`/api/cli/codex/usage${forceRefresh ? '?refresh=1' : ''}`),
  getClaudeQuota: () => apiFetch<{ quota: CliQuotaWindow[] }>('/api/cli/claude/quota'),
  getClaudeUsage: (forceRefresh = false) =>
    apiFetch<CliUsageView>(`/api/cli/claude/usage${forceRefresh ? '?refresh=1' : ''}`),
  getCliLogin: (cli: AuthCli) => apiFetch<CliLoginState>(`/api/cli/${cli}/login`),
  startCliLogin: (cli: AuthCli) => apiFetch<CliLoginState>(`/api/cli/${cli}/login`, { method: 'POST' }),
  cancelCliLogin: (cli: AuthCli) => apiFetch<CliLoginState>(`/api/cli/${cli}/login`, { method: 'DELETE' }),
  submitCliLoginCode: (cli: AuthCli, code: string) =>
    apiFetch<CliLoginState>(`/api/cli/${cli}/login/code`, { method: 'POST', body: JSON.stringify({ code }) }),
  logoutCli: (cli: AuthCli) => apiFetch<{ plan: CliPlan | null }>(`/api/cli/${cli}/logout`, { method: 'POST' }),
  forgetCliAccount: (cli: AuthCli, id: string) =>
    apiFetch<{ ok: boolean }>(`/api/cli/${cli}/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getAgyAccount: (forceRefresh = false) =>
    apiFetch<AgyAccountStatus>(`/api/cli/agy/account${forceRefresh ? '?refresh=1' : ''}`),
  logoutAgyAccount: () =>
    apiFetch<{ ok: boolean; status: AgyAccountStatus; accountsCache: AgyAccountsCacheStore; message?: string }>('/api/cli/agy/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  loginAgyAccount: (options?: { switchAccount?: boolean }) =>
    apiFetch<{ ok: boolean; status: AgyAccountStatus; accountsCache: AgyAccountsCacheStore; message?: string }>('/api/cli/agy/login', {
      method: 'POST',
      body: JSON.stringify({ switchAccount: Boolean(options?.switchAccount) }),
    }),
  redetectAgyAccount: () =>
    apiFetch<{ ok: boolean; status: AgyAccountStatus; accountsCache: AgyAccountsCacheStore }>('/api/cli/agy/redetect', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getAgyUsageHistory: () =>
    apiFetch<{ version: number; entries: AgyUsageHistoryEntry[] }>('/api/cli/agy/usage-history'),
  clearAgyUsageHistory: () =>
    apiFetch<{ ok: boolean }>('/api/cli/agy/usage-history', { method: 'DELETE' }),
  saveAgyCreditsSetting: (useG1Credits: boolean) =>
    apiFetch<{ ok: boolean; useG1Credits: boolean }>('/api/cli/agy/settings/credits', {
      method: 'POST',
      body: JSON.stringify({ useG1Credits }),
    }),
  getAgyAccountsCache: () =>
    apiFetch<AgyAccountsCacheStore>('/api/cli/agy/accounts-cache'),
  selectAgyCachedAccount: (displayName: string) =>
    apiFetch<AgyAccountsCacheStore>('/api/cli/agy/accounts-cache/select', {
      method: 'POST',
      body: JSON.stringify({ displayName }),
    }),
  deleteAgyCachedAccount: (accountId: string) =>
    apiFetch<AgyAccountsCacheStore>(`/api/cli/agy/accounts-cache/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    }),
  getLogs: (limit = 200) =>
    apiFetch<{ entries: SystemLogEntry[] }>(`/api/logs?limit=${limit}`),
  clearLogs: () =>
    apiFetch<{ ok: boolean }>('/api/logs', { method: 'DELETE' }),
  getDoc: (docName: string) =>
    apiFetch<{ name: string; content: string }>(`/api/docs/${encodeURIComponent(docName)}`),
  listSkills: () =>
    apiFetch<{ roots: Record<SkillScope, string>; skills: SkillInventoryItem[] }>('/api/cli/skills'),
  getSkillContent: (id: string) =>
    apiFetch<{ id: string; content: string; sourcePath: string }>(`/api/cli/skills/${encodeURIComponent(id)}/content`),
  syncSkill: (id: string, targetScope: SkillScope, enabled: boolean) =>
    apiFetch<{ ok: boolean; skills: SkillInventoryItem[] }>('/api/cli/skills/sync', {
      method: 'POST',
      body: JSON.stringify({ id, targetScope, enabled }),
    }),
  listAgyModels: (forceRefresh = false) =>
    apiFetch<{ models: AgyModelItem[] }>(`/api/cli/agy/models${forceRefresh ? '?refresh=1' : ''}`),
  /** `fresh` looks for the chat again instead of using the answer of the last minute. */
  getLiveContext: (sessionId: string, fresh = false) =>
    apiFetch<LiveContext>(`/api/sessions/${encodeURIComponent(sessionId)}/context${fresh ? '?fresh=1' : ''}`),
  listInsightSessions: (workspace: string) =>
    apiFetch<{ sessions: InsightSessionItem[] }>(`/api/insights/sessions?workspace=${encodeURIComponent(workspace)}`),
  getInsightOverview: (workspace: string) =>
    apiFetch<InsightOverview>(`/api/insights/overview?workspace=${encodeURIComponent(workspace)}`),
  getSessionInsight: (workspace: string, cli: string, id: string) =>
    apiFetch<SessionInsight>(
      `/api/insights/sessions/${cli}/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspace)}`
    ),
  listSavedChats: (cli: 'claude' | 'codex', workspace: string) =>
    apiFetch<{ conversations: SavedChatItem[] }>(
      `/api/cli/${cli}/conversations?workspace=${encodeURIComponent(workspace)}`
    ),
  listAgyConversations: (options?: { workspace?: string; includeAll?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.workspace) params.set('workspace', options.workspace);
    if (options?.includeAll) params.set('includeAll', 'true');
    const qs = params.toString();
    return apiFetch<{ conversations: AgyConversationItem[] }>(
      `/api/cli/agy/conversations${qs ? `?${qs}` : ''}`
    );
  },
  exportAgyConversation: (id: string) =>
    apiFetch<{ fileName: string; dataBase64: string; sizeBytes: number; title: string }>(
      `/api/cli/agy/conversations/${encodeURIComponent(id)}/export`
    ),
  exportPinnedConversations: (workspacePath?: string) => {
    const qs = workspacePath ? `?workspace=${encodeURIComponent(workspacePath)}` : '';
    return apiFetch<{ fileName: string; dataBase64: string; sizeBytes: number; count: number }>(
      `/api/cli/agy/conversations/export-pinned${qs}`
    );
  },
  importAgyConversation: (dataBase64: string) =>
    apiFetch<{ ok: boolean; id: string; title: string; restoredFiles: number; importedCount?: number }>(
      '/api/cli/agy/conversations/import',
      {
        method: 'POST',
        body: JSON.stringify({ dataBase64 }),
      }
    ),
  prepareAgyHandoff: (conversationId: string, workspacePath: string) =>
    apiFetch<{ exported: boolean; content: string }>(
      `/api/cli/agy/conversations/${encodeURIComponent(conversationId)}/prepare-handoff`,
      {
        method: 'POST',
        body: JSON.stringify({ workspacePath }),
      }
    ),
  getAgyConversationDetail: (id: string) =>
    apiFetch<{
      id: string;
      title: string;
      workspace?: string;
      workspacePaths?: string[];
      modified?: string;
      status?: string;
      size?: string;
      pinned?: boolean;
      preview?: string;
    }>(`/api/cli/agy/conversations/${encodeURIComponent(id)}/detail`),
  renameAgyConversation: (id: string, title: string) =>
    apiFetch<{ id: string; title: string }>(
      `/api/cli/agy/conversations/${encodeURIComponent(id)}/rename`,
      {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      }
    ),
  deleteAgyConversation: (id: string) =>
    apiFetch<{ id: string; deleted: boolean }>(
      `/api/cli/agy/conversations/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  deleteAgyConversationsBatch: (ids: string[]) =>
    apiFetch<{ deletedIds: string[]; count: number }>(
      '/api/cli/agy/conversations/batch-delete',
      {
        method: 'POST',
        body: JSON.stringify({ ids }),
      }
    ),
  listTrashedAgyConversations: () =>
    apiFetch<{ items: TrashedConversationItem[] }>('/api/cli/agy/conversations/trash'),
  restoreTrashedAgyConversation: (id: string) =>
    apiFetch<{ id: string; restored: boolean }>(
      `/api/cli/agy/conversations/trash/${encodeURIComponent(id)}/restore`,
      { method: 'POST', body: JSON.stringify({}) }
    ),
  emptyAgyConversationTrash: (id?: string) =>
    apiFetch<{ removedCount: number }>(
      `/api/cli/agy/conversations/trash${id ? `?id=${encodeURIComponent(id)}` : ''}`,
      { method: 'DELETE' }
    ),
  testCliConnection: (
    cli: CliId,
    model?: string,
    options?: {
      mode?: 'fast' | 'deep';
      baseUrl?: string;
      apiKey?: string;
      authHeader?: 'bearer' | 'x-api-key' | 'none';
    }
  ) =>
    apiFetch<CliTestResult>('/api/cli/test', {
      method: 'POST',
      body: JSON.stringify({ cli, model, ...options }),
    }),
  probeModelsEndpoint: (payload: {
    baseUrl?: string;
    apiKey?: string;
    authHeader?: 'bearer' | 'x-api-key' | 'none';
    profileId?: string;
  }) =>
    apiFetch<ProbeModelsResult>('/api/cli/probe-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listCustomClis: () => apiFetch<{ clis: CustomCliDefinition[] }>('/api/cli/custom'),
  saveCustomCli: (cli: Partial<CustomCliDefinition> & { id: string; name: string; command: string }) =>
    apiFetch<{ cli: CustomCliDefinition }>('/api/cli/custom', {
      method: 'POST',
      body: JSON.stringify(cli),
    }),
  deleteCustomCli: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/cli/custom/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listModelProfiles: () => apiFetch<{ profiles: ModelProfileView[] }>('/api/cli/profiles'),
  saveModelProfile: (profile: {
    id?: string;
    name: string;
    targetCli: string;
    provider: string;
    baseUrl: string;
    apiKey?: string;
    model: string;
    authHeader?: 'bearer' | 'x-api-key' | 'none';
  }) =>
    apiFetch<{ profile: ModelProfileView }>('/api/cli/profiles', {
      method: 'POST',
      body: JSON.stringify(profile),
    }),
  deleteModelProfile: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/cli/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  applyModelProfile: (id: string, scope: 'session' | 'persistent' = 'persistent') =>
    apiFetch<{
      ok: true;
      appliedTo: string;
      model: string;
      scope: 'session' | 'persistent';
      envOverrides?: Record<string, string>;
    }>(
      `/api/cli/profiles/${encodeURIComponent(id)}/apply`,
      { method: 'POST', body: JSON.stringify({ scope }) }
    ),
  createPreviewTicket: (url: string) =>
    apiFetch<{ ticket: string; url: string }>('/api/preview/ticket', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  fetchPreviewHtml: (url: string) =>
    apiFetch<{ ok: boolean; finalUrl: string; title: string; html: string; error?: string }>('/api/preview/fetch', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  getProjectContext: (workspace: string) =>
    apiFetch<ProjectContextData>(`/api/context?workspace=${encodeURIComponent(workspace)}`),
  saveProjectContext: (workspace: string, content: string) =>
    apiFetch<ProjectContextData>('/api/context/memory', {
      method: 'PUT',
      body: JSON.stringify({ workspace, content }),
    }),
  setHistoryEnabled: (workspace: string, historyEnabled: boolean) =>
    apiFetch<{ historyEnabled: boolean }>('/api/context/settings', {
      method: 'PUT',
      body: JSON.stringify({ workspace, historyEnabled }),
    }),
  getHistoryTranscript: (workspace: string, sessionId: string) =>
    apiFetch<{ transcript: string }>(
      `/api/context/history/${encodeURIComponent(sessionId)}?workspace=${encodeURIComponent(workspace)}`
    ),
  deleteHistorySession: (workspace: string, sessionId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/context/history/${encodeURIComponent(sessionId)}?workspace=${encodeURIComponent(workspace)}`,
      { method: 'DELETE' }
    ),
  deleteAllHistory: (workspace: string) =>
    apiFetch<{ ok: boolean; deleted: number }>(
      `/api/context/history?workspace=${encodeURIComponent(workspace)}`,
      { method: 'DELETE' }
    ),
  listIdeTree: (workspace: string, dir = '', signal?: AbortSignal) =>
    apiFetch<{ entries: WorkspaceTreeEntry[] }>(
      `/api/ide/tree?workspace=${encodeURIComponent(workspace)}&dir=${encodeURIComponent(dir)}`, { signal }
    ),
  readIdeFile: (workspace: string, filePath: string) =>
    apiFetch<{ relativePath: string; content: string; language: string }>(
      `/api/ide/file?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(filePath)}`
    ),
  writeIdeFile: (workspace: string, filePath: string, content: string) =>
    apiFetch<{ ok: true; relativePath: string }>('/api/ide/file', {
      method: 'PUT',
      body: JSON.stringify({ workspace, path: filePath, content }),
    }),
  searchWorkspaceEntries: (workspace: string, q: string, kind: 'all' | 'file' | 'dir' = 'all') =>
    apiFetch<{ entries: WorkspaceSearchEntry[] }>(
      `/api/ide/search?workspace=${encodeURIComponent(workspace)}&q=${encodeURIComponent(q)}&kind=${kind}`
    ),
  getGitChanges: (workspace: string) =>
    apiFetch<{ isGitRepo: boolean; files: GitChangedFile[] }>(
      `/api/ide/git/changes?workspace=${encodeURIComponent(workspace)}`
    ),
  getGitDiff: (workspace: string, filePath: string) =>
    apiFetch<{ relativePath: string; original: string; modified: string; language: string }>(
      `/api/ide/git/diff?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(filePath)}`
    ),
  listSnippets: () => apiFetch<{ snippets: PromptSnippet[] }>('/api/snippets'),
  getSyncStatus: () => apiFetch<SyncStatusView>('/api/sync/status'),
  saveSyncConfig: (payload: {
    repoUrl?: string;
    branch?: string;
    secretMode?: 'mask' | 'include';
    includeSkills?: boolean;
    includeMcp?: boolean;
  }) =>
    apiFetch<SyncStatusView>('/api/sync/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pushSyncVault: () => apiFetch<SyncActionResult>('/api/sync/push', { method: 'POST' }),
  pullSyncVault: () => apiFetch<SyncActionResult>('/api/sync/pull', { method: 'POST' }),
  addSnippet: (title: string, content: string) =>
    apiFetch<{ snippet: PromptSnippet }>('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({ title, content }),
    }),
  deleteSnippet: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/snippets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reorderSnippets: (ids: string[]) =>
    apiFetch<{ ok: boolean }>('/api/snippets/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),
  listSlashCommands: () =>
    apiFetch<{ commands: CustomSlashCommand[]; orderByCli?: Record<string, string[]> }>('/api/slash-commands'),
  addSlashCommand: (cli: CliId | 'all', cmd: string, desc: string) =>
    apiFetch<{ command: CustomSlashCommand }>('/api/slash-commands', {
      method: 'POST',
      body: JSON.stringify({ cli, cmd, desc }),
    }),
  deleteSlashCommand: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/slash-commands/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reorderSlashCommands: (cli: CliId, keys: string[]) =>
    apiFetch<{ ok: boolean }>('/api/slash-commands/reorder', {
      method: 'PUT',
      body: JSON.stringify({ cli, keys }),
    }),
  issueWsTicket: (sessionId: string) =>
    apiFetch<{ ticket: string }>('/api/ws-ticket', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  execSessionGit: (sessionId: string, command: string) =>
    apiFetch<{ ok: boolean; exitCode: number; stdout: string; stderr: string; durationMs: number; hint?: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/git/exec`,
      {
        method: 'POST',
        body: JSON.stringify({ command }),
      }
    ),
  execSessionShell: (sessionId: string, command: string) =>
    apiFetch<{ ok: boolean; exitCode: number; stdout: string; stderr: string; durationMs: number; hint?: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/shell/exec`,
      {
        method: 'POST',
        body: JSON.stringify({ command }),
      }
    ),
  getGitInfo: (workspace: string) =>
    apiFetch<GitWorkspaceInfo>(`/api/git/info?workspace=${encodeURIComponent(workspace)}`),
  saveGitIdentity: (workspace: string, scope: 'global' | 'local', name: string, email: string) =>
    apiFetch<GitWorkspaceInfo>('/api/git/identity', {
      method: 'PUT',
      body: JSON.stringify({ workspace, scope, name, email }),
    }),
  saveGitRemote: (workspace: string, url: string) =>
    apiFetch<GitWorkspaceInfo>('/api/git/remote', {
      method: 'PUT',
      body: JSON.stringify({ workspace, url }),
    }),
  testGitRemote: (workspace: string) =>
    apiFetch<{ ok: boolean; message: string }>('/api/git/test-remote', {
      method: 'POST',
      body: JSON.stringify({ workspace }),
    }),
  initGitRepo: (workspace: string, template: 'node' | 'php' | 'python' | 'none') =>
    apiFetch<GitWorkspaceInfo>('/api/git/init', {
      method: 'POST',
      body: JSON.stringify({ workspace, template }),
    }),
  listGitBranches: (workspace: string) =>
    apiFetch<{ current: string | null; branches: GitBranchItem[] }>(
      `/api/git/branches?workspace=${encodeURIComponent(workspace)}`
    ),
  createGitBranch: (workspace: string, name: string, checkout = true) =>
    apiFetch<{ ok: boolean; branch: string }>('/api/git/branches/create', {
      method: 'POST',
      body: JSON.stringify({ workspace, name, checkout }),
    }),
  switchGitBranch: (workspace: string, name: string) =>
    apiFetch<{ ok: boolean; branch: string }>('/api/git/branches/switch', {
      method: 'POST',
      body: JSON.stringify({ workspace, name }),
    }),
  mergeGitBranch: (workspace: string, sourceBranch: string) =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/branches/merge', {
      method: 'POST',
      body: JSON.stringify({ workspace, sourceBranch }),
    }),
  deleteGitBranch: (workspace: string, name: string, force = false) =>
    apiFetch<{ ok: boolean }>('/api/git/branches/delete', {
      method: 'POST',
      body: JSON.stringify({ workspace, name, force }),
    }),
  pushGitBranch: (workspace: string, name: string) =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/branches/push', {
      method: 'POST',
      body: JSON.stringify({ workspace, name }),
    }),
  listManagedGitRepos: () => apiFetch<{ repos: ManagedGitRepoItem[] }>('/api/git/repos'),
  listGitHubRepos: () => apiFetch<{ available: boolean; repos: GitHubRepoItem[] }>('/api/git/github-repos'),
  cloneGitRepo: (parentDir: string, url: string, folderName?: string) =>
    apiFetch<{ clonedPath: string }>('/api/git/clone', {
      method: 'POST',
      body: JSON.stringify({ parentDir, url, folderName }),
    }),
  createGitHubRepo: (
    workspace: string,
    options: { name: string; visibility: 'public' | 'private'; description?: string; pushCurrent?: boolean }
  ) =>
    apiFetch<{ ok: boolean; url: string; output: string }>('/api/git/github-create', {
      method: 'POST',
      body: JSON.stringify({ workspace, ...options }),
    }),
  deleteGitHubRepo: (nameWithOwner: string) =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/github-delete', {
      method: 'POST',
      body: JSON.stringify({ nameWithOwner }),
    }),
  getGitSyncStatus: (workspace: string, doFetch = false) =>
    apiFetch<GitSyncStatus>(
      `/api/git/sync-status?workspace=${encodeURIComponent(workspace)}${doFetch ? '&fetch=1' : ''}`
    ),
  runGitSyncAction: (workspace: string, action: 'fetch' | 'pull' | 'push') =>
    apiFetch<{ ok: boolean; output: string; status: GitSyncStatus }>('/api/git/sync-action', {
      method: 'POST',
      body: JSON.stringify({ workspace, action }),
    }),
  listGitHubPrs: (workspace: string) =>
    apiFetch<{ available: boolean; prs: GitHubPullRequestItem[]; error?: string }>(
      `/api/git/prs?workspace=${encodeURIComponent(workspace)}`
    ),
  summarizePrBranch: (workspace: string, base = 'main') =>
    apiFetch<{ title: string; body: string; branch: string }>('/api/git/prs/summary', {
      method: 'POST',
      body: JSON.stringify({ workspace, base }),
    }),
  createGitHubPr: (
    workspace: string,
    options: { title: string; body?: string; base?: string; draft?: boolean }
  ) =>
    apiFetch<{ ok: boolean; url: string; output: string }>('/api/git/prs/create', {
      method: 'POST',
      body: JSON.stringify({ workspace, ...options }),
    }),
  checkoutGitHubPr: (workspace: string, number: number) =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/prs/checkout', {
      method: 'POST',
      body: JSON.stringify({ workspace, number }),
    }),
  mergeGitHubPr: (workspace: string, number: number, method: 'merge' | 'squash' | 'rebase' = 'squash') =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/prs/merge', {
      method: 'POST',
      body: JSON.stringify({ workspace, number, method }),
    }),
  getGitWorkingTree: (workspace: string) =>
    apiFetch<GitWorkingTreeState>(`/api/git/working-tree?workspace=${encodeURIComponent(workspace)}`),
  stageGitFiles: (workspace: string, files: string[], stage: boolean) =>
    apiFetch<GitWorkingTreeState>('/api/git/stage', {
      method: 'POST',
      body: JSON.stringify({ workspace, files, stage }),
    }),
  suggestCommitMessage: (workspace: string) =>
    apiFetch<{ message: string; stagedCount: number }>('/api/git/suggest-commit', {
      method: 'POST',
      body: JSON.stringify({ workspace }),
    }),
  commitGitChanges: (workspace: string, message: string, files?: string[], pushAfter = false) =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/commit', {
      method: 'POST',
      body: JSON.stringify({ workspace, message, files, pushAfter }),
    }),
  runConflictAction: (workspace: string, action: 'continue' | 'abort') =>
    apiFetch<{ ok: boolean; output: string }>('/api/git/conflict/action', {
      method: 'POST',
      body: JSON.stringify({ workspace, action }),
    }),
  readConflictSnippet: (workspace: string, filePath: string) =>
    apiFetch<{ path: string; snippet: string }>('/api/git/conflict/snippet', {
      method: 'POST',
      body: JSON.stringify({ workspace, filePath }),
    }),
  getTelegramStatus: () => apiFetch<TelegramBridgeStatus>('/api/telegram/status'),
  saveTelegramConfig: (patch: {
    enabled?: boolean;
    botToken?: string;
    chatId?: string;
    notifyOnPermission?: boolean;
    notifyOnComplete?: boolean;
    notifyOnTurnDone?: boolean;
    autoReplyOnIdle?: boolean;
    showReplyKeyboard?: boolean;
    shortcuts?: TelegramShortcutItem[];
  }) =>
    apiFetch<TelegramBridgeStatus>('/api/telegram/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  toggleTelegramBridge: (enabled: boolean) =>
    apiFetch<TelegramBridgeStatus>('/api/telegram/toggle', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  testTelegramBridge: () =>
    apiFetch<{ ok: boolean; botUsername: string | null }>('/api/telegram/test', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  syncTelegramMenu: () =>
    apiFetch<{ ok: boolean; botUsername: string | null }>('/api/telegram/sync-menu', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  shutdownServer: () =>
    apiFetch<{ ok: boolean }>('/api/shutdown', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  listMcpServers: () =>
    apiFetch<{ paths: McpPaths; servers: McpServerView[] }>('/api/mcp'),
  upsertMcpServer: (payload: UpsertMcpPayload) =>
    apiFetch<{ saved: string[]; servers: McpServerView[] }>('/api/mcp', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleMcpServer: (name: string, scope: McpScope, enabled: boolean) =>
    apiFetch<{ servers: McpServerView[] }>(`/api/mcp/${encodeURIComponent(name)}/toggle`, {
      method: 'PATCH',
      body: JSON.stringify({ scope, enabled }),
    }),
  syncMcpServer: (name: string, sourceScope: McpScope, targetScopes: McpScope[]) =>
    apiFetch<{ servers: McpServerView[] }>(`/api/mcp/${encodeURIComponent(name)}/sync`, {
      method: 'POST',
      body: JSON.stringify({ sourceScope, targetScopes }),
    }),
  deleteMcpServer: (name: string, scopes?: McpScope[]) => {
    const qs = scopes && scopes.length > 0 ? `?scopes=${encodeURIComponent(scopes.join(','))}` : '';
    return apiFetch<{ servers: McpServerView[] }>(`/api/mcp/${encodeURIComponent(name)}${qs}`, {
      method: 'DELETE',
    });
  },
  testMcpServer: (payload: { name?: string; transport?: McpTransport; command?: string; url?: string }) =>
    apiFetch<McpTestResult>('/api/mcp/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getGitSchedule: (workspace: string) =>
    apiFetch<GitScheduleStatusView>(`/api/git/schedule?workspace=${encodeURIComponent(workspace)}`),
  /** For polling: only `config` and `dueAction` are reliable while nothing is due. */
  getDueGitSchedule: (workspace: string) =>
    apiFetch<GitScheduleStatusView>(`/api/git/schedule?workspace=${encodeURIComponent(workspace)}&dueOnly=1`),
  saveGitSchedule: (payload: {
    workspace: string;
    enabled?: boolean;
    mode?: GitScheduleMode;
    commitMessage?: string;
    days?: Record<string, GitDaySchedule>;
  }) =>
    apiFetch<GitScheduleStatusView>('/api/git/schedule', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  runGitSchedule: (payload: {
    workspace: string;
    kind: GitScheduleActionKind;
    commitMessage?: string;
    slotKey?: string;
  }) =>
    apiFetch<{ ok: boolean; message: string; config: WorkspaceGitScheduleConfig }>('/api/git/schedule/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dismissGitSchedule: (payload: { workspace: string; slotKey: string; snoozeMinutes?: number }) =>
    apiFetch<{ config: WorkspaceGitScheduleConfig }>('/api/git/schedule/dismiss', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  predictPrompt: (
    payload: {
      prefixText: string;
      workspacePath?: string;
      cli?: string;
      branch?: string;
      activeFile?: string;
    },
    signal?: AbortSignal
  ) =>
    apiFetch<{
      ok: boolean;
      suggestion: string;
      model: string | null;
      source: 'agy-gemini' | 'api-fallback' | 'cache' | 'none';
      error?: string;
    }>('/api/prompt/predict', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),
};

export type GitScheduleMode = 'confirm' | 'auto';
export type GitScheduleActionKind = 'pull' | 'push';

export interface GitDaySchedule {
  enabled: boolean;
  pullEnabled: boolean;
  pullTime: string;
  pushEnabled: boolean;
  pushTime: string;
}

export interface GitScheduleRunLog {
  id: string;
  at: string;
  kind: GitScheduleActionKind;
  ok: boolean;
  message: string;
  branch?: string;
}

export interface WorkspaceGitScheduleConfig {
  workspacePath: string;
  enabled: boolean;
  mode: GitScheduleMode;
  commitMessage: string;
  days: Record<string, GitDaySchedule>;
  lastRunBySlot: Record<string, string>;
  snoozedUntilBySlot: Record<string, number>;
  history: GitScheduleRunLog[];
}

export interface GitDueAction {
  kind: GitScheduleActionKind;
  slotKey: string;
  scheduledTime: string;
  dateKey: string;
}

export interface GitScheduleStatusView {
  config: WorkspaceGitScheduleConfig;
  gitConnected: boolean;
  branch: string | null;
  remoteUrl: string | null;
  changedFiles: string[];
  dueAction: GitDueAction | null;
}

export type McpScope = 'agy' | 'claude' | 'codex';
export type McpTransport = 'stdio' | 'http' | 'sse';

export interface McpPaths {
  agy: string;
  claude: string;
  claudeDisabled: string;
  codex: string;
}

export interface McpServerView {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envMasked: Record<string, string>;
  headersMasked: Record<string, string>;
  scopes: Record<McpScope, { installed: boolean; enabled: boolean }>;
  primaryScope: McpScope;
}

export interface UpsertMcpPayload {
  name?: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled?: boolean;
  scopes: McpScope[];
  jsonSnippet?: string;
}

export interface McpTestResult {
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface TelegramShortcutItem {
  id: string;
  label: string;
  kind: 'git' | 'prompt';
  command: string;
  enabled: boolean;
}

export interface WorkspaceSearchEntry {
  path: string;
  kind: 'file' | 'dir';
}

export interface TelegramBridgeStatus {
  enabled: boolean;
  running: boolean;
  botTokenConfigured: boolean;
  botTokenMasked: string;
  chatId: string;
  notifyOnPermission: boolean;
  notifyOnComplete: boolean;
  notifyOnTurnDone: boolean;
  autoReplyOnIdle: boolean;
  showReplyKeyboard: boolean;
  shortcuts: TelegramShortcutItem[];
  botUsername: string | null;
  lastError: string | null;
}

export interface SyncConfigView {
  repoUrl: string;
  branch: string;
  secretMode: 'mask' | 'include';
  includeSkills: boolean;
  includeMcp: boolean;
  lastPushAt?: string;
  lastPullAt?: string;
  lastHost?: string;
}

export interface SyncStatusView {
  config: SyncConfigView;
  vaultInitialized: boolean;
  localSkillsCount: number;
  localMcpFilesCount: number;
  vaultSkillsCount: number;
  pendingChangesCount: number;
}

export interface SyncActionResult {
  ok: boolean;
  message: string;
  skillsSynced: number;
  mcpFilesSynced: number;
  status: SyncStatusView;
}
