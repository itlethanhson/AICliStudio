import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express, { type Router } from 'express';
import { BUILTIN_CLIS, isAiCli, isShellCli, isValidResize, normalizeWorkspacePath, type AuthCli, type CliId, type PermissionMode, type ReasoningEffort } from '@aiclistudio/shared';
import { resolveClaudeEntry } from '../adapters/ClaudeAdapter.js';
import { openElevatedShell } from '../services/elevatedShellService.js';
import { CustomCliAdapter } from '../adapters/CustomCliAdapter.js';
import os from 'node:os';
import { loadConfig, saveCliPreferences, saveRecentWorkspace } from '../config/config.js';
import { logger } from '../logger/logger.js';
import type { PtySessionManager } from '../pty/PtySessionManager.js';
import type { AuthService } from '../security/auth.js';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';
import { isAllowedImageMime, saveFileAttachment, saveImageAttachment } from '../services/attachmentService.js';
import { forgetAccount } from '../services/cliAccountHistory.js';
import { cancelCliLogin, getCliLogin, logoutCli, startCliLogin, submitCliLoginCode } from '../services/cliAuthService.js';
import { getCodexAccount, getCodexUsage } from '../services/codexUsageService.js';
import { listClaudeConversations } from '../services/claudeConversationService.js';
import { getInsightOverview, CODEX_OPEN_MS, getLiveContext, listCodexConversations, getSessionInsight, listInsightSessions } from '../services/sessionInsightsService.js';
import { getClaudeQuota, getClaudeUsage, getLatestClaudeModels } from '../services/claudeUsageService.js';
import { consumePreviewTicket, fetchPreviewHtml, issuePreviewTicket } from '../services/previewProxyService.js';
import {
  deleteTunnelProfile,
  listTunnelProfilesView,
  saveTunnelProfile,
  startSessionTunnel,
  testTunnelProfile,
  type ActiveSessionTunnel,
} from '../services/tunnelService.js';
import {
  AgyHandoffError,
  clearAgyUsageHistory,
  deleteAgyCachedAccount,
  deleteAgyConversation,
  deleteAgyConversationsBatch,
  emptyAgyConversationTrash,
  exportAgyConversationToHandoff,
  getAgyAccountStatus,
  getAgyConversationDetail,
  getCliSettingsView,
  listCodexModels,
  listAgyConversations,
  listAgyModels,
  listTrashedAgyConversations,
  loadAgyAccountsCache,
  loadAgyUsageHistory,
  loginAgyAccount,
  logoutAgyAccount,
  probeModelsEndpoint,
  redetectAgyAccount,
  renameAgyConversation,
  restoreTrashedAgyConversation,
  saveAgyCreditsSetting,
  saveClaudeSettings,
  saveCodexSettings,
  selectAgyCachedAccount,
  testCliConnection,
} from '../services/cliSettingsService.js';
import {
  deleteCustomCli,
  getCustomCli,
  listCustomClis,
  saveCustomCli,
} from '../services/customCliService.js';
import {
  applyModelProfile,
  deleteModelProfile,
  getModelProfileSecret,
  listModelProfilesView,
  saveModelProfile,
} from '../services/modelProfileService.js';
import {
  getSyncStatus,
  pullSyncVault,
  pushSyncVault,
  saveSyncConfig,
  type SyncSecretMode,
} from '../services/syncService.js';
import {
  exportConversationBundle,
  exportPinnedConversationsBatch,
  importConversationBundle,
} from '../services/conversationPortabilityService.js';
import { searchWorkspaceEntries } from '../services/fileSearchService.js';
import {
  listSkillsInventory,
  readSkillMarkdown,
  toggleSkillSync,
  type SkillScope,
} from '../services/skillsService.js';
import {
  deleteMcpServer,
  listMcpServers,
  syncMcpServer,
  testMcpServer,
  toggleMcpServer,
  upsertMcpServer,
  type McpScope,
  type McpTransport,
  type UpsertMcpPayload,
} from '../services/mcpService.js';
import { execGitCommandInWorkspace, execSafeShellInWorkspace } from '../services/gitExecService.js';
import {
  checkoutGitHubPullRequest,
  cloneGitRepo,
  commitGitChanges,
  createGitBranch,
  createGitHubPullRequest,
  createGitHubRepo,
  deleteGitBranch,
  deleteGitHubRepo,
  getGitIdentityAndRemote,
  getGitSyncStatus,
  getGitWorkingTree,
  initGitRepoWithGitignore,
  listGitBranches,
  listGitHubPullRequests,
  listGitHubRepos,
  listManagedRepos,
  mergeGitBranch,
  mergeGitHubPullRequest,
  pushGitBranch,
  readConflictSnippet,
  runConflictAction,
  runGitSyncAction,
  saveGitIdentity,
  saveGitRemote,
  stageGitFiles,
  suggestCommitMessage,
  summarizeBranchForPr,
  switchGitBranch,
  testGitRemoteConnection,
} from '../services/gitManagerService.js';
import {
  dismissGitScheduleSlot,
  executeGitScheduleAction,
  getGitScheduleStatus,
  saveWorkspaceGitSchedule,
  type GitScheduleActionKind,
  type WorkspaceGitScheduleConfig,
} from '../services/gitScheduleService.js';
import {
  getGitChangedFiles,
  getGitFileDiffContent,
  listWorkspaceTree,
  readWorkspaceFile,
  writeWorkspaceFile,
} from '../services/ideService.js';
import {
  deleteAllHistorySessions,
  deleteHistorySession,
  getHistoryTranscript,
  getProjectContext,
  saveProjectContext,
  setHistoryEnabled,
} from '../services/persistentContextService.js';
import {
  CheckpointError,
  checkpointLimits,
  createCheckpoint,
  prepareCheckpoint,
  getCheckpointCommitDiff,
  getCheckpointStatus,
  listCheckpointTimeline,
  restoreCheckpointByHash,
  undoCheckpoint,
} from '../services/shadowGitService.js';
import { getSharedContext, saveAndSyncRules, saveHandoffFile } from '../services/sharedContextService.js';
import type { TelegramBridgeService, TelegramShortcutItem } from '../services/telegramBridgeService.js';
import {
  addCustomSlashCommand,
  addCustomSnippet,
  deleteCustomSlashCommand,
  deleteCustomSnippet,
  getSlashOrderByCli,
  listCustomSlashCommands,
  listSnippets,
  reorderSlashCommands,
  reorderSnippets,
} from '../services/snippetService.js';
import { predictPromptContinuation } from '../services/promptPredictService.js';

const execFileAsync = promisify(execFile);
const CLI_STATUS_TTL_MS = 30_000;

export function createApiRouter(deps: {
  auth: AuthService;
  guard: WorkspaceGuard;
  sessions: PtySessionManager;
  telegramBridge?: TelegramBridgeService;
  onShutdownRequested: () => void;
}): Router {
  let cliStatusCache: { at: number; data: Record<string, unknown> } | null = null;
  let cliStatusInflight: Promise<Record<string, unknown>> | null = null;
  const isRegisteredCli = (cli?: string): cli is CliId =>
    Boolean(cli && (deps.sessions.getAdapter(cli) || (BUILTIN_CLIS as readonly string[]).includes(cli)));

  const router = express.Router();
  router.get('/preview/page', async (req, res) => {
    if (!deps.auth.isValidHost(req.headers.host)) {
      res.status(403).send('Forbidden Host');
      return;
    }
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const targetUrl = consumePreviewTicket(ticket);
    if (!targetUrl) {
      res.status(401).type('text/html; charset=utf-8').send('<html><body><h3>Preview ticket expired or invalid. Please reload.</h3></body></html>');
      return;
    }
    try {
      const result = await fetchPreviewHtml(targetUrl);
      res.setHeader(
        'Content-Security-Policy',
        "frame-ancestors 'self'; default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; img-src * data: blob:; style-src * 'unsafe-inline'; font-src * data:; script-src * 'unsafe-inline' 'unsafe-eval';"
      );
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.status(200).type('text/html; charset=utf-8').send(
        result.html || `<html><body><h3>${result.error || 'Failed to load preview'}</h3></body></html>`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).type('text/html; charset=utf-8').send(`<html><body><h3>Preview Error: ${msg}</h3></body></html>`);
    }
  });

  router.use('/sessions/:id/attachments', express.json({ limit: '15mb' }));
  router.use('/cli/agy/conversations/import', express.json({ limit: '50mb' }));
  router.use(express.json({ limit: '128kb' }));
  router.use(deps.auth.requireHttpAuth);
  router.use((req, res, next) => {
    const t0 = Date.now();
    res.on('finish', () => {
      if (req.path === '/logs' || req.path.startsWith('/logs/')) return;
      const ms = Date.now() - t0;
      if (ms >= 150 || res.statusCode >= 400) {
        logger.perf(`HTTP ${req.method} ${req.path}`, ms, { status: res.statusCode });
      }
    });
    next();
  });

  router.get('/logs', (req, res) => {
    const limit = Number(req.query.limit) || 200;
    res.json({ entries: logger.readLogs(limit) });
  });

  router.delete('/logs', (_req, res) => {
    logger.clearLogs();
    res.json({ ok: true });
  });

  const ALLOWED_DOCS = new Set(['GITHUB_SETUP_GUIDE.md', 'TELEGRAM_BRIDGE_GUIDE.md']);
  router.get('/docs/:docName', (req, res) => {
    const rawName = typeof req.params.docName === 'string' ? path.basename(req.params.docName.trim()) : '';
    if (!ALLOWED_DOCS.has(rawName)) {
      res.status(404).json({ error: 'DOC_NOT_FOUND' });
      return;
    }
    const candidates = [
      path.resolve(process.cwd(), 'docs', rawName),
      path.resolve(process.cwd(), '..', 'docs', rawName),
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) {
      res.status(404).json({ error: 'DOC_FILE_MISSING' });
      return;
    }
    try {
      const content = fs.readFileSync(found, 'utf8');
      res.json({ name: rawName, content });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/config', (_req, res) => {
    const cfg = loadConfig();
    res.json({
      recentWorkspaces: cfg.recentWorkspaces,
      allowedRoots: cfg.allowedRoots,
      defaultCli: cfg.defaultCli,
      defaultPermissionMode: cfg.defaultPermissionMode,
      defaultReasoningEffort: cfg.defaultReasoningEffort,
      defaultAgyModel: cfg.defaultAgyModel,
    });
  });

  router.put('/config/preferences', (req, res) => {
    const body = (req.body ?? {}) as {
      cli?: CliId;
      permissionMode?: PermissionMode;
      reasoningEffort?: ReasoningEffort;
      agyModel?: string;
    };
    const validPerms: PermissionMode[] = ['default', 'full-access'];
    const validEfforts: ReasoningEffort[] = ['default', 'low', 'medium', 'high', 'xhigh'];
    const next = saveCliPreferences({
      defaultCli: isRegisteredCli(body.cli) ? body.cli : undefined,
      defaultPermissionMode: body.permissionMode && validPerms.includes(body.permissionMode) ? body.permissionMode : undefined,
      defaultReasoningEffort: body.reasoningEffort && validEfforts.includes(body.reasoningEffort) ? body.reasoningEffort : undefined,
      defaultAgyModel: typeof body.agyModel === 'string' ? body.agyModel.trim() : undefined,
    });
    res.json({
      defaultCli: next.defaultCli,
      defaultPermissionMode: next.defaultPermissionMode,
      defaultReasoningEffort: next.defaultReasoningEffort,
      defaultAgyModel: next.defaultAgyModel,
    });
  });

  router.get('/cli/metadata', (_req, res) => {
    const customMap = new Map(listCustomClis().map((c) => [c.id, c]));
    const items = deps.sessions.listAdapters().map((ad) => {
      const custom = customMap.get(ad.id);
      return {
        id: ad.id,
        name: custom ? custom.name : ad.id.toUpperCase(),
        kind: custom ? ('custom' as const) : ('builtin' as const),
        enabled: custom ? custom.enabled : true,
        defaultModel: custom?.defaultModel || '',
        models: custom?.models || [],
        capabilities: {
          modelSelection: ad.supportsModelFlag,
          resume: ad.supportsResume,
          fastTest: true,
          deepTest: true,
        },
      };
    });
    res.json({ items });
  });

  router.get('/cli/status', async (req, res) => {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const now = Date.now();
    if (!force && cliStatusCache && now - cliStatusCache.at < CLI_STATUS_TTL_MS) {
      res.json(cliStatusCache.data);
      return;
    }
    if (!cliStatusInflight) {
      cliStatusInflight = (async () => {
        const customMap = new Map(listCustomClis().map((c) => [c.id, c]));
        const adapters = deps.sessions.listAdapters();
        const entries = await Promise.all(
          adapters.map(async (ad) => {
            const avail = await ad.detectAvailability();
            const custom = customMap.get(ad.id);
            return [
              ad.id,
              custom
                ? {
                    ...avail,
                    name: custom.name,
                    builtin: false,
                    defaultModel: custom.defaultModel,
                    models: custom.models,
                  }
                : { ...avail, builtin: true },
            ] as const;
          })
        );
        const payload = Object.fromEntries(entries);
        cliStatusCache = { at: Date.now(), data: payload };
        return payload;
      })().finally(() => {
        cliStatusInflight = null;
      });
    }
    res.json(await cliStatusInflight);
  });

  router.get('/cli/settings', async (_req, res, next) => {
    try {
      const settings = getCliSettingsView();
      const models = await listCodexModels();
      res.json({
        claude: { ...settings.claude, latestModels: getLatestClaudeModels() },
        codex: { ...settings.codex, models },
      });
    } catch (error) {
      next(error);
    }
  });

  router.put('/cli/settings/claude', (req, res) => {
    try {
      res.json({ claude: saveClaudeSettings(req.body ?? {}) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.put('/cli/settings/codex', (req, res) => {
    try {
      res.json({ codex: saveCodexSettings(req.body ?? {}) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/cli/codex/quota', async (_req, res, next) => {
    try {
      const { quota } = await getCodexAccount();
      res.json({ quota });
    } catch (err) { next(err); }
  });

  router.get('/cli/codex/usage', async (req, res, next) => {
    try {
      res.json(await getCodexUsage(req.query.refresh === '1'));
    } catch (err) { next(err); }
  });

  router.get('/cli/claude/quota', (_req, res) => {
    res.json({ quota: getClaudeQuota() });
  });

  const cliAuthRoute = (path: string) => `/cli/:cli(claude|codex)/${path}`;
  const cliAuthAction = (action: (cli: AuthCli, body: any) => unknown): express.RequestHandler => async (req, res) => {
    try {
      res.json(await action(req.params.cli as AuthCli, req.body));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  };
  router.get(cliAuthRoute('login'), cliAuthAction(getCliLogin));
  router.post(cliAuthRoute('login'), cliAuthAction(startCliLogin));
  router.delete(cliAuthRoute('login'), cliAuthAction(cancelCliLogin));
  router.post(cliAuthRoute('login/code'), cliAuthAction((cli, body) => submitCliLoginCode(cli, body?.code)));
  router.post(cliAuthRoute('logout'), cliAuthAction(async (cli) => ({ plan: await logoutCli(cli) })));
  router.delete(cliAuthRoute('accounts/:id'), (req, res, next) => {
    try {
      forgetAccount(req.params.cli as AuthCli, String(req.params.id));
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  const savedChats = { claude: listClaudeConversations, codex: listCodexConversations };
  router.get('/cli/:cli/conversations', async (req, res, next) => {
    const { cli } = req.params;
    if (cli !== 'claude' && cli !== 'codex') return next();
    const validation = deps.guard.validateWorkspaceRoot(
      typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
    );
    if (!validation.ok) {
      res.status(403).json({ error: validation.reason });
      return;
    }
    try {
      res.json({ conversations: await savedChats[cli](validation.realPath) });
    } catch (error) {
      next(error);
    }
  });

  // Read-only statistics of saved chats: no AI call, nothing is written.
  const insightRoute = (route: string, answer: (workspace: string, params: Record<string, string>) => Promise<unknown>) =>
    router.get(route, async (req, res, next) => {
      const validation = deps.guard.validateWorkspaceRoot(
        typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      );
      if (!validation.ok) {
        res.status(403).json({ error: validation.reason });
        return;
      }
      try {
        const body = await answer(validation.realPath, req.params as Record<string, string>);
        if (body) res.json(body);
        else res.status(404).json({ error: 'Không tìm thấy phiên này trong workspace.' });
      } catch (error) {
        next(error);
      }
    });
  insightRoute('/insights/sessions', async (workspace) => ({ sessions: await listInsightSessions(workspace) }));
  insightRoute('/insights/overview', getInsightOverview);
  insightRoute('/insights/sessions/:cli/:id', (workspace, { cli, id }) => getSessionInsight(workspace, cli, id));

  router.get('/cli/claude/usage', async (req, res) => {
    try {
      const entry = resolveClaudeEntry();
      res.json(await getClaudeUsage(entry?.mode === 'exe' ? entry.targetPath : null, req.query.refresh === '1'));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/cli/agy/account', async (req, res) => {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    res.json(await getAgyAccountStatus(force));
  });

  router.post('/cli/agy/logout', async (_req, res) => {
    try {
      res.json(await logoutAgyAccount());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/cli/agy/login', async (req, res) => {
    try {
      const switchAccount = Boolean((req.body ?? {})?.switchAccount);
      res.json(await loginAgyAccount({ switchAccount }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/cli/agy/redetect', async (_req, res) => {
    try {
      res.json(await redetectAgyAccount());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/cli/agy/usage-history', (_req, res) => {
    res.json(loadAgyUsageHistory());
  });

  router.delete('/cli/agy/usage-history', (_req, res) => {
    clearAgyUsageHistory();
    res.json({ ok: true });
  });

  router.post('/cli/agy/settings/credits', (req, res) => {
    const useG1Credits = req.body?.useG1Credits;
    if (typeof useG1Credits !== 'boolean') {
      return res.status(400).json({ error: 'useG1Credits must be a boolean' });
    }
    const saved = saveAgyCreditsSetting(useG1Credits);
    res.json({ ok: true, useG1Credits: saved });
  });

  router.get('/cli/skills', (_req, res) => {
    res.json(listSkillsInventory());
  });

  router.get('/cli/skills/:id/content', (req, res) => {
    try {
      res.json(readSkillMarkdown(String(req.params.id || '')));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'SKILL_NOT_FOUND' ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/cli/skills/sync', (req, res) => {
    const { id, targetScope, enabled } = (req.body ?? {}) as {
      id?: string;
      targetScope?: SkillScope;
      enabled?: boolean;
    };
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      !targetScope ||
      !['shared', 'agy', 'claude', 'codex'].includes(targetScope) ||
      typeof enabled !== 'boolean'
    ) {
      res.status(400).json({ error: 'INVALID_SKILL_SYNC_PAYLOAD' });
      return;
    }
    try {
      res.json(toggleSkillSync(id, targetScope, enabled));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- MCP Management ---
  router.get('/mcp', (_req, res) => {
    res.json(listMcpServers());
  });

  router.post('/mcp', (req, res) => {
    try {
      const payload = (req.body ?? {}) as UpsertMcpPayload;
      res.json(upsertMcpServer(payload));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/mcp/:name/toggle', (req, res) => {
    const { scope, enabled } = (req.body ?? {}) as { scope?: McpScope; enabled?: boolean };
    if (!scope || typeof enabled !== 'boolean') {
      res.status(400).json({ error: 'INVALID_MCP_TOGGLE_PAYLOAD' });
      return;
    }
    try {
      res.json(toggleMcpServer(String(req.params.name || ''), scope, enabled));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/mcp/:name/sync', (req, res) => {
    const { sourceScope, targetScopes } = (req.body ?? {}) as {
      sourceScope?: McpScope;
      targetScopes?: McpScope[];
    };
    if (!sourceScope || !Array.isArray(targetScopes)) {
      res.status(400).json({ error: 'INVALID_MCP_SYNC_PAYLOAD' });
      return;
    }
    try {
      res.json(syncMcpServer(String(req.params.name || ''), sourceScope, targetScopes));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/mcp/:name', (req, res) => {
    const rawScopes = typeof req.query.scopes === 'string' ? req.query.scopes.split(',').filter(Boolean) : [];
    try {
      res.json(deleteMcpServer(String(req.params.name || ''), rawScopes as McpScope[]));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/mcp/test', async (req, res) => {
    const body = (req.body ?? {}) as {
      name?: string;
      transport?: McpTransport;
      command?: string;
      url?: string;
    };
    try {
      res.json(await testMcpServer(body));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/sync/status', async (_req, res) => {
    try {
      res.json(await getSyncStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sync/config', async (req, res) => {
    const body = (req.body ?? {}) as {
      repoUrl?: string;
      branch?: string;
      secretMode?: SyncSecretMode;
      includeSkills?: boolean;
      includeMcp?: boolean;
    };
    try {
      saveSyncConfig(body);
      res.json(await getSyncStatus());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sync/push', async (_req, res) => {
    try {
      res.json(await pushSyncVault());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sync/pull', async (_req, res) => {
    try {
      res.json(await pullSyncVault());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/cli/agy/accounts-cache', (_req, res) => {
    res.json(loadAgyAccountsCache());
  });

  router.post('/cli/agy/accounts-cache/select', async (req, res) => {
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    if (!displayName) {
      return res.status(400).json({ error: 'displayName is required' });
    }
    const status = await getAgyAccountStatus(false).catch(() => null);
    const activeQuotas = status?.accountState === 'authenticated' ? status.quotas : undefined;
    const store = selectAgyCachedAccount(displayName, undefined, activeQuotas, status?.checkedAt);
    res.json(store);
  });

  router.delete('/cli/agy/accounts-cache/:accountId', (req, res) => {
    const accountId = typeof req.params.accountId === 'string' ? decodeURIComponent(req.params.accountId) : '';
    if (!accountId.trim()) {
      return res.status(400).json({ error: 'accountId is required' });
    }
    res.json(deleteAgyCachedAccount(accountId));
  });

  router.get('/cli/agy/models', async (req, res) => {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    res.json({ models: await listAgyModels(force) });
  });

  router.get('/cli/agy/conversations', async (req, res, next) => {
    const rawWorkspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    const includeAll = req.query.includeAll === 'true' || req.query.includeAll === '1';

    let workspace = '';
    if (rawWorkspace && !includeAll) {
      const validation = deps.guard.validateWorkspaceRoot(rawWorkspace);
      if (!validation.ok) {
        res.status(403).json({ error: validation.reason });
        return;
      }
      workspace = validation.realPath;
    }

    try {
      const conversations = await listAgyConversations({ workspace: workspace || undefined, includeAll });
      res.json({ conversations });
    } catch (error) {
      next(error);
    }
  });

  router.get('/cli/agy/conversations/export-pinned', async (req, res) => {
    const rawWorkspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    let workspace: string | undefined;
    if (rawWorkspace) {
      const validation = deps.guard.validateWorkspaceRoot(rawWorkspace);
      if (!validation.ok) {
        res.status(403).json({ error: validation.reason });
        return;
      }
      workspace = validation.realPath;
    }
    try {
      const result = await exportPinnedConversationsBatch({ workspace });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'NO_PINNED_CONVERSATIONS_FOUND' ? 404 : 400).json({ error: msg });
    }
  });

  router.get('/cli/agy/conversations/:id/export', async (req, res) => {
    try {
      const result = await exportConversationBundle(req.params.id);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'CONVERSATION_DATA_NOT_FOUND' ? 404 : 400).json({ error: msg });
    }
  });

  router.get('/cli/agy/conversations/:id/detail', async (req, res) => {
    try {
      res.json(await getAgyConversationDetail(req.params.id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.patch('/cli/agy/conversations/:id/rename', (req, res) => {
    const { title } = (req.body ?? {}) as { title?: string };
    if (typeof title !== 'string') {
      res.status(400).json({ error: 'MISSING_TITLE' });
      return;
    }
    try {
      res.json(renameAgyConversation(req.params.id, title));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/cli/agy/conversations/batch-delete', (req, res) => {
    const { ids } = (req.body ?? {}) as { ids?: string[] };
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: 'MISSING_IDS' });
      return;
    }
    try {
      res.json(deleteAgyConversationsBatch(ids));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.get('/cli/agy/conversations/trash', (_req, res) => {
    res.json({ items: listTrashedAgyConversations() });
  });

  router.post('/cli/agy/conversations/trash/:id/restore', (req, res) => {
    try {
      res.json(restoreTrashedAgyConversation(req.params.id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/cli/agy/conversations/trash', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : undefined;
    try {
      res.json(emptyAgyConversationTrash(id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/cli/agy/conversations/:id', (req, res) => {
    try {
      res.json(deleteAgyConversation(req.params.id));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/cli/agy/conversations/import', (req, res) => {
    const { dataBase64 } = (req.body ?? {}) as { dataBase64?: string };
    if (!dataBase64 || typeof dataBase64 !== 'string') {
      res.status(400).json({ error: 'MISSING_BUNDLE_DATA' });
      return;
    }
    try {
      const result = importConversationBundle(dataBase64);
      res.json(result);
    } catch (err) {
      if (err instanceof AgyHandoffError) {
        res.status(err.statusCode).json({ error: err.code, code: err.code, message: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/cli/agy/conversations/:id/prepare-handoff', async (req, res) => {
    const { workspacePath } = (req.body ?? {}) as { workspacePath?: string };
    const validation = deps.guard.validateWorkspaceRoot(workspacePath ?? '');
    if (!validation.ok) {
      res.status(403).json({ error: validation.reason });
      return;
    }
    try {
      const result = await exportAgyConversationToHandoff(
        req.params.id,
        validation.realPath,
        deps.guard
      );
      res.json(result);
    } catch (err) {
      if (err instanceof AgyHandoffError) {
        res.status(err.statusCode).json({ error: err.code, code: err.code, message: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/cli/test', async (req, res) => {
    const { cli, model, mode, baseUrl, apiKey, authHeader } = (req.body ?? {}) as {
      cli?: CliId;
      model?: string;
      mode?: 'fast' | 'deep';
      baseUrl?: string;
      apiKey?: string;
      authHeader?: 'bearer' | 'x-api-key' | 'none';
    };
    if (!isRegisteredCli(cli)) {
      res.status(400).json({ error: 'INVALID_CLI' });
      return;
    }
    const custom = getCustomCli(cli);
    res.json(
      await testCliConnection(cli, model, {
        mode,
        baseUrl: baseUrl || custom?.baseUrl,
        apiKey,
        authHeader,
        customCommand: custom?.command,
        customTestArgs: custom?.testArgs,
        customEnvVars: custom?.envVars,
      })
    );
  });

  router.post('/cli/probe-models', async (req, res) => {
    const { baseUrl, apiKey, authHeader, profileId } = (req.body ?? {}) as {
      baseUrl?: string;
      apiKey?: string;
      authHeader?: 'bearer' | 'x-api-key' | 'none';
      profileId?: string;
    };
    const prof = profileId ? getModelProfileSecret(profileId) : null;
    const targetUrl = (baseUrl || prof?.baseUrl || '').trim();
    const effectiveKey = apiKey?.trim() || prof?.apiKey;
    const effectiveAuth = authHeader ?? prof?.authHeader ?? 'bearer';
    res.json(await probeModelsEndpoint({ baseUrl: targetUrl, apiKey: effectiveKey, authHeader: effectiveAuth }));
  });

  router.get('/cli/custom', (_req, res) => {
    res.json({ clis: listCustomClis() });
  });

  router.post('/cli/custom', (req, res) => {
    try {
      const saved = saveCustomCli(req.body ?? {});
      const cfg = loadConfig();
      if (saved.enabled) {
        deps.sessions.registerAdapter(new CustomCliAdapter(saved, cfg));
      } else {
        deps.sessions.unregisterAdapter(saved.id);
      }
      cliStatusCache = null;
      res.json({ cli: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/cli/custom/:id', (req, res) => {
    try {
      const removed = deleteCustomCli(req.params.id);
      if (removed) {
        deps.sessions.unregisterAdapter(req.params.id.trim().toLowerCase());
        cliStatusCache = null;
      }
      res.json({ ok: removed });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/cli/profiles', (_req, res) => {
    res.json({ profiles: listModelProfilesView() });
  });

  router.post('/cli/profiles', (req, res) => {
    try {
      res.json({ profile: saveModelProfile(req.body ?? {}) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/cli/profiles/:id', (req, res) => {
    res.json({ ok: deleteModelProfile(req.params.id) });
  });

  router.post('/cli/profiles/:id/apply', (req, res) => {
    try {
      const rawScope = (req.body as { scope?: string } | undefined)?.scope;
      const scope: 'session' | 'persistent' = rawScope === 'session' ? 'session' : 'persistent';
      const result = applyModelProfile(req.params.id, undefined, undefined, scope);
      if (scope === 'persistent') {
        const custom = getCustomCli(result.appliedTo);
        if (custom && custom.enabled) {
          deps.sessions.registerAdapter(new CustomCliAdapter(custom, loadConfig()));
          cliStatusCache = null;
        }
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/preview/ticket', (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    try {
      res.json(issuePreviewTicket(rawUrl));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/preview/fetch', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    try {
      const result = await fetchPreviewHtml(rawUrl);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        finalUrl: rawUrl,
        title: rawUrl,
        html: '',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.get('/fs/git-branch', async (req, res) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!rawPath) {
      res.json({ branch: null });
      return;
    }
    const validation = deps.guard.validateWorkspaceRoot(rawPath);
    if (!validation.ok) {
      res.json({ branch: null });
      return;
    }
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: validation.realPath,
        timeout: 1500,
        windowsHide: true,
      });
      res.json({ branch: stdout.trim() || null });
    } catch {
      try {
        const { stdout } = await execFileAsync('git', ['symbolic-ref', '--short', 'HEAD'], {
          cwd: validation.realPath,
          timeout: 1500,
          windowsHide: true,
        });
        res.json({ branch: stdout.trim() || null });
      } catch {
        res.json({ branch: null });
      }
    }
  });

  router.post('/workspaces/system', (_req, res) => {
    const home = os.homedir();
    const workspace = path.join(home, 'AICliStudio-System');
    try {
      if (!fs.existsSync(workspace)) {
        const parent = deps.guard.validateWorkspaceRoot(home);
        if (!parent.ok) {
          res.status(403).json({
            error: parent.reason,
            message: 'Thư mục Hệ thống nằm ngoài phạm vi workspace được phép. Kiểm tra cấu hình allowedRoots.',
          });
          return;
        }
        fs.mkdirSync(workspace, { recursive: true });
      }
      if (fs.lstatSync(workspace).isSymbolicLink()) {
        res.status(403).json({
          error: 'SYSTEM_WORKSPACE_LINK',
          message: 'Thư mục Hệ thống đang là liên kết. Cần dùng một thư mục riêng trong hồ sơ Windows.',
        });
        return;
      }
      const result = deps.guard.validateWorkspaceRoot(workspace);
      if (!result.ok) {
        res.status(403).json({
          error: result.reason,
          message: 'Không thể dùng thư mục Hệ thống. Kiểm tra thư mục và phạm vi workspace được phép.',
        });
        return;
      }
      res.json({ workspacePath: result.realPath });
    } catch {
      res.status(500).json({
        error: 'SYSTEM_WORKSPACE_UNAVAILABLE',
        message: 'Không tạo hoặc không đọc được thư mục AICliStudio-System trong hồ sơ Windows.',
      });
    }
  });

  // Directory-only browser for workspace selection
  router.get('/fs/dirs', (req, res) => {
    let rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    rawPath = rawPath.replace(/^["']|["']$/g, '');
    if (/^[a-zA-Z]:$/.test(rawPath)) {
      rawPath = `${rawPath}\\`;
    }
    const resolved = rawPath ? path.resolve(rawPath) : process.cwd();

    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: 'PATH_NOT_FOUND' });
      return;
    }

    const drives: string[] = [];
    for (let code = 67; code <= 90; code++) {
      const drv = `${String.fromCharCode(code)}:\\`;
      if (fs.existsSync(drv)) drives.push(drv);
    }

    try {
      const entries = fs.readdirSync(resolved, { withFileTypes: true });
      const dirs = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => ({
          name: e.name,
          fullPath: path.join(resolved, e.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      const parent = path.dirname(resolved);
      res.json({
        current: resolved,
        parent: parent !== resolved ? parent : null,
        drives,
        dirs,
      });
    } catch {
      res.status(403).json({ error: 'READ_DIR_FAILED' });
    }
  });

  let elevationPending = false;
  router.post('/shells/elevated', async (req, res) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
        !deps.auth.isValidOrigin(req.headers.origin, true)) {
      res.status(403).json({ error: 'LOCAL_BROWSER_REQUIRED', message: 'Hãy mở AICliStudio trên trình duyệt của chính máy Windows này.' });
      return;
    }
    const { cli, workspacePath } = req.body ?? {};
    if (typeof cli !== 'string' || !isShellCli(cli)) {
      res.status(400).json({ error: 'SHELL_REQUIRED', message: 'Chọn Windows PowerShell hoặc Command Prompt để mở với quyền Administrator.' });
      return;
    }
    const workspace = deps.guard.validateWorkspaceRoot(typeof workspacePath === 'string' ? workspacePath : '');
    if (!workspace.ok) {
      res.status(403).json({ error: workspace.reason, message: 'Workspace này không được phép. Hãy chọn một thư mục hợp lệ.' });
      return;
    }
    if (elevationPending) {
      res.status(409).json({ error: 'UAC_PENDING', message: 'Windows đang chờ xử lý một yêu cầu UAC.' });
      return;
    }
    elevationPending = true;
    try {
      const result = await openElevatedShell(cli, workspace.realPath);
      if (result === 'opened') {
        res.json({ status: 'opened', elevated: true });
      } else if (result === 'cancelled') {
        res.json({ status: 'cancelled', elevated: false });
      } else {
        const message = result === 'unavailable' ? 'Không tìm thấy shell Windows cần thiết.'
          : result === 'not-elevated' ? 'Windows chưa cấp token Administrator cho phiên này.'
          : 'Không mở được shell Administrator. Hãy kiểm tra quyền Windows và thử lại.';
        res.status(500).json({ error: 'ELEVATION_FAILED', message });
      }
    } finally {
      elevationPending = false;
    }
  });

  router.get('/sessions', (_req, res) => {
    res.json({ sessions: deps.sessions.listSessions() });
  });

  router.post('/sessions', async (req, res) => {
    const body = req.body as {
      cli?: CliId;
      workspacePath?: string;
      cols?: number;
      rows?: number;
      model?: string;
      permissionMode?: PermissionMode;
      reasoningEffort?: ReasoningEffort;
      conversationId?: string;
      tunnelId?: string;
    };
    const cfg = loadConfig();
    const cli: CliId = isRegisteredCli(body.cli) ? body.cli : cfg.defaultCli;

    const cols = isValidResize(body.cols, body.rows) ? body.cols! : 100;
    const rows = isValidResize(body.cols, body.rows) ? body.rows! : 30;

    const validation = deps.guard.validateWorkspaceRoot(body.workspacePath ?? '');
    if (!validation.ok) {
      res.status(403).json({ error: validation.reason });
      return;
    }

    const permissionMode = body.permissionMode ?? cfg.defaultPermissionMode;
    const reasoningEffort = body.reasoningEffort ?? cfg.defaultReasoningEffort;
    const model = body.model ?? (cli === 'agy' && cfg.defaultAgyModel ? cfg.defaultAgyModel : undefined);
    const trimmedConv = body.conversationId?.trim();
    if (trimmedConv && !/^[0-9a-f-]{36}$/i.test(trimmedConv)) {
      res.status(400).json({ error: 'INVALID_CONVERSATION_ID' });
      return;
    }
    const resume = (cli === 'agy' || cli === 'claude' || cli === 'codex') && trimmedConv ? { kind: 'id' as const, id: trimmedConv } : undefined;
    const tunnelId = typeof body.tunnelId === 'string' && body.tunnelId.trim() ? body.tunnelId.trim() : undefined;

    let activeTunnel: ActiveSessionTunnel | null = null;
    const releaseTunnel = () => {
      const tunnel = activeTunnel;
      activeTunnel = null;
      tunnel?.cleanup();
    };
    try {
      if (tunnelId) {
        activeTunnel = await startSessionTunnel(tunnelId);
      }
      const info = deps.sessions.createSession(cli, validation.realPath, cols, rows, {
        model,
        permissionMode,
        reasoningEffort,
        resume,
        tunnelId: activeTunnel?.tunnelId,
        tunnelName: activeTunnel?.tunnelName,
        extraEnv: activeTunnel?.env,
        waitForBrowser: true,
        onTunnelCleanup: releaseTunnel,
      });
      try {
        const systemPath = path.join(os.homedir(), 'AICliStudio-System');
        if (normalizeWorkspacePath(validation.realPath) !== normalizeWorkspacePath(systemPath)) {
          saveRecentWorkspace(validation.realPath);
        }
        saveCliPreferences({
          defaultCli: cli,
          defaultPermissionMode: permissionMode,
          defaultReasoningEffort: reasoningEffort,
        });
      } catch {
        logger.warn('Could not persist session preferences', { sessionId: info.sessionId });
      }
      res.status(201).json({ session: info });
    } catch (err) {
      releaseTunnel();
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  router.get('/tunnels', (_req, res) => {
    res.json({ tunnels: listTunnelProfilesView() });
  });

  router.post('/tunnels', (req, res) => {
    try {
      res.json({ tunnel: saveTunnelProfile(req.body ?? {}) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/tunnels/:id', (req, res) => {
    res.json({ ok: deleteTunnelProfile(req.params.id) });
  });

  router.post('/tunnels/:id/test', async (req, res) => {
    res.json(await testTunnelProfile(req.params.id));
  });

  router.delete('/sessions/:id', (req, res) => {
    const ok = deps.sessions.killSession(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/sessions/:id/context', async (req, res, next) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const root = normalizeWorkspacePath(session.workspaceRoot);
    const others = deps.sessions.listSessions().filter(
      (other) =>
        other.sessionId !== session.sessionId &&
        other.cli === session.cli &&
        normalizeWorkspacePath(other.workspaceRoot) === root
    );
    const origin = session.origin();
    const openedTogether = (id: string) => {
      const other = deps.sessions.getSession(id)?.origin();
      return Boolean(other && Math.abs(other.startedAt - origin.startedAt) < CODEX_OPEN_MS);
    };
    try {
      res.json(
        await getLiveContext({
          terminalId: session.sessionId,
          cli: session.cli,
          workspace: session.workspaceRoot,
          shared: others.some((other) => other.state !== 'exited'),
          crowded: others.some((other) => openedTogether(other.sessionId)),
          ...origin,
        }, req.query.fresh === '1')
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/sessions/:id/files', async (req, res, next) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const kind = rawKind === 'file' || rawKind === 'dir' ? rawKind : 'all';
    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 80;
    const limit = Number.isFinite(rawLimit) ? rawLimit : 80;
    try {
      const entries = await searchWorkspaceEntries(session.workspaceRoot, q, { limit, kind });
      res.json({ files: entries.map(e => e.path), entries });
    } catch (error) {
      next(error);
    }
  });

  router.post('/sessions/:id/attachments', (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const body = (req.body ?? {}) as { filename?: string; mimeType?: string; base64Data?: string };
      const hasFilename = typeof body.filename === 'string' && body.filename.trim().length > 0;
      const saved =
        hasFilename && !isAllowedImageMime(body.mimeType)
          ? saveFileAttachment(session.workspaceRoot, deps.guard, body)
          : saveImageAttachment(session.workspaceRoot, deps.guard, body);
      res.status(201).json(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code =
        msg === 'IMAGE_TOO_LARGE' || msg === 'FILE_TOO_LARGE'
          ? 413
          : msg === 'UNSUPPORTED_IMAGE_TYPE' || msg === 'EMPTY_IMAGE_DATA' || msg === 'EMPTY_FILE_DATA'
            ? 400
            : 403;
      res.status(code).json({ error: msg });
    }
  });

  router.get('/sessions/:id/checkpoints', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const status = await getCheckpointStatus(session.workspaceRoot, deps.guard);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/checkpoints', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const { label } = (req.body ?? {}) as { label?: string };
      const result = await createCheckpoint(
        session.workspaceRoot,
        deps.guard,
        label,
        isAiCli(session.cli) ? checkpointLimits.sentWaitMs : checkpointLimits.waitMs
      );
      res.json(result);
    } catch (err) {
      if (err instanceof CheckpointError) {
        res.status(503).json({ error: err.code, message: err.message });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/checkpoints/prepare', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      await prepareCheckpoint(session.workspaceRoot, deps.guard);
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/undo', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const result = await undoCheckpoint(session.workspaceRoot, deps.guard);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/sessions/:id/checkpoints/timeline', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const limit = Number(req.query.limit) || 40;
      const result = await listCheckpointTimeline(session.workspaceRoot, deps.guard, limit);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/sessions/:id/checkpoints/:hash/diff', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const result = await getCheckpointCommitDiff(session.workspaceRoot, deps.guard, req.params.hash);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'INVALID_CHECKPOINT_HASH' ? 400 : 500).json({ error: msg });
    }
  });

  router.post('/sessions/:id/checkpoints/:hash/restore', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      const result = await restoreCheckpointByHash(session.workspaceRoot, deps.guard, req.params.hash);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'INVALID_CHECKPOINT_HASH' ? 400 : 500).json({ error: msg });
    }
  });

  router.post('/sessions/:id/git/exec', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const { command } = (req.body ?? {}) as { command?: string };
    if (typeof command !== 'string' || !command.trim()) {
      res.status(400).json({ error: 'MISSING_GIT_COMMAND' });
      return;
    }
    try {
      const result = await execGitCommandInWorkspace(session.workspaceRoot, deps.guard, command);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/shell/exec', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const { command } = (req.body ?? {}) as { command?: string };
    if (typeof command !== 'string' || !command.trim()) {
      res.status(400).json({ error: 'MISSING_SHELL_COMMAND' });
      return;
    }
    try {
      const result = await execSafeShellInWorkspace(session.workspaceRoot, deps.guard, command);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/sessions/:id/shared-context', (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    try {
      res.json(getSharedContext(session.workspaceRoot, deps.guard));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/shared-context/rules', (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const { content, forceOverwrite } = (req.body ?? {}) as { content?: string; forceOverwrite?: boolean };
    if (typeof content !== 'string') {
      res.status(400).json({ error: 'INVALID_RULES_CONTENT' });
      return;
    }
    try {
      res.json(saveAndSyncRules(session.workspaceRoot, deps.guard, content, Boolean(forceOverwrite)));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/shared-context/handoff', (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const { content } = (req.body ?? {}) as { content?: string };
    if (typeof content !== 'string') {
      res.status(400).json({ error: 'INVALID_HANDOFF_CONTENT' });
      return;
    }
    try {
      res.json(saveHandoffFile(session.workspaceRoot, deps.guard, content));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/sessions/:id/shared-context/handoff-from-agy', async (req, res) => {
    const session = deps.sessions.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const { conversationId } = (req.body ?? {}) as { conversationId?: string };
    if (!conversationId) {
      res.status(400).json({ error: 'MISSING_CONVERSATION_ID' });
      return;
    }
    try {
      res.json(await exportAgyConversationToHandoff(conversationId, session.workspaceRoot, deps.guard));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/snippets', (_req, res) => {
    res.json({ snippets: listSnippets() });
  });

  router.post('/snippets', (req, res) => {
    const { title, content } = (req.body ?? {}) as { title?: string; content?: string };
    try {
      const snippet = addCustomSnippet(title ?? '', content ?? '');
      res.status(201).json({ snippet });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/snippets/:id', (req, res) => {
    const ok = deleteCustomSnippet(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'SNIPPET_NOT_FOUND' });
      return;
    }
    res.json({ ok: true });
  });

  router.put('/snippets/reorder', (req, res) => {
    const { ids } = (req.body ?? {}) as { ids?: string[] };
    reorderSnippets(Array.isArray(ids) ? ids : []);
    res.json({ ok: true });
  });

  router.get('/slash-commands', (_req, res) => {
    res.json({ commands: listCustomSlashCommands(), orderByCli: getSlashOrderByCli() });
  });

  router.put('/slash-commands/reorder', (req, res) => {
    const { cli, keys } = (req.body ?? {}) as { cli?: string; keys?: string[] };
    reorderSlashCommands(cli ?? 'all', Array.isArray(keys) ? keys : []);
    res.json({ ok: true });
  });

  router.post('/slash-commands', (req, res) => {
    const { cli, cmd, desc } = (req.body ?? {}) as { cli?: string; cmd?: string; desc?: string };
    try {
      const command = addCustomSlashCommand(cli ?? 'all', cmd ?? '', desc ?? '');
      res.status(201).json({ command });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/slash-commands/:id', (req, res) => {
    const ok = deleteCustomSlashCommand(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'SLASH_COMMAND_NOT_FOUND' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/ws-ticket', (req, res) => {
    const { sessionId } = (req.body ?? {}) as { sessionId?: string };
    if (!sessionId || !deps.sessions.getSession(sessionId)) {
      res.status(404).json({ error: 'SESSION_NOT_FOUND' });
      return;
    }
    const ticket = deps.auth.issueWsTicket(sessionId);
    res.json({ ticket });
  });

  router.post('/shutdown', (_req, res) => {
    res.json({ ok: true, message: 'Shutting down server...' });
    setTimeout(() => {
      deps.onShutdownRequested();
    }, 50);
  });

  // Persistent Context (.aiclistudio/context.md & ~/.aiclistudio/history/)
  router.get('/context', (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(getProjectContext(workspace, deps.guard));
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.put('/context/memory', (req, res) => {
    const { workspace, content } = (req.body ?? {}) as { workspace?: string; content?: string };
    if (!workspace || typeof content !== 'string') {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    try {
      res.json(saveProjectContext(workspace, deps.guard, content));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'CONTEXT_MD_TOO_LARGE' ? 413 : 403).json({ error: msg });
    }
  });

  router.put('/context/settings', (req, res) => {
    const { workspace, historyEnabled } = (req.body ?? {}) as { workspace?: string; historyEnabled?: boolean };
    if (!workspace || typeof historyEnabled !== 'boolean') {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    try {
      res.json({ historyEnabled: setHistoryEnabled(workspace, deps.guard, historyEnabled) });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/context/history/:sessionId', (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      const transcript = getHistoryTranscript(workspace, deps.guard, req.params.sessionId);
      if (transcript === null) {
        res.status(404).json({ error: 'TRANSCRIPT_NOT_FOUND' });
        return;
      }
      res.json({ transcript });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/context/history', (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      const deleted = deleteAllHistorySessions(workspace, deps.guard);
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/context/history/:sessionId', (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      const ok = deleteHistorySession(workspace, deps.guard, req.params.sessionId);
      if (!ok) {
        res.status(404).json({ error: 'TRANSCRIPT_NOT_FOUND' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Milestone 4: File Explorer, Monaco Editor & Git Diff (all guarded by workspaceGuard)
  router.get('/ide/tree', (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    const relDir = typeof req.query.dir === 'string' ? req.query.dir : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json({ entries: listWorkspaceTree(workspace, deps.guard, relDir) });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/ide/search', async (req, res, next) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const kind = rawKind === 'file' || rawKind === 'dir' ? rawKind : 'all';
    const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 80;
    const limit = Number.isFinite(rawLimit) ? rawLimit : 80;
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    const check = deps.guard.validateWorkspaceRoot(workspace);
    if (!check.ok) {
      res.status(403).json({ error: check.reason });
      return;
    }
    try {
      const entries = await searchWorkspaceEntries(check.realPath, q, { limit, kind });
      res.json({ entries });
    } catch (error) {
      next(error);
    }
  });

  router.get('/ide/file', (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!workspace || !relPath) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(readWorkspaceFile(workspace, deps.guard, relPath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = msg === 'FILE_TOO_LARGE' ? 413 : msg === 'PATH_NOT_FOUND' ? 404 : 403;
      res.status(code).json({ error: msg });
    }
  });

  router.put('/ide/file', (req, res) => {
    const { workspace, path: relPath, content } = (req.body ?? {}) as {
      workspace?: string;
      path?: string;
      content?: string;
    };
    if (!workspace || !relPath || typeof content !== 'string') {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    try {
      res.json(writeWorkspaceFile(workspace, deps.guard, relPath, content));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg === 'FILE_TOO_LARGE' ? 413 : 403).json({ error: msg });
    }
  });

  router.get('/ide/git/changes', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await getGitChangedFiles(workspace, deps.guard));
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/ide/git/diff', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!workspace || !relPath) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await getGitFileDiffContent(workspace, deps.guard, relPath));
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Git Manager (Identity, Remote, Branches, Multi-Repo & Clone)
  router.get('/git/repos', async (_req, res) => {
    try {
      res.json({ repos: await listManagedRepos(deps.guard) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/git/github-repos', async (_req, res) => {
    try {
      res.json(await listGitHubRepos());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/clone', async (req, res) => {
    const { parentDir, url, folderName } = (req.body ?? {}) as {
      parentDir?: string;
      url?: string;
      folderName?: string;
    };
    if (!parentDir || !url) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.status(201).json(await cloneGitRepo(parentDir, url, folderName, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/github-create', async (req, res) => {
    const { workspace, name, visibility, description, pushCurrent } = (req.body ?? {}) as {
      workspace?: string;
      name?: string;
      visibility?: 'public' | 'private';
      description?: string;
      pushCurrent?: boolean;
    };
    if (!workspace || !name) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.status(201).json(
        await createGitHubRepo(workspace, deps.guard, {
          name,
          visibility: visibility === 'public' ? 'public' : 'private',
          description,
          pushCurrent: Boolean(pushCurrent),
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/github-delete', async (req, res) => {
    const { nameWithOwner } = (req.body ?? {}) as { nameWithOwner?: string };
    if (!nameWithOwner) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await deleteGitHubRepo(nameWithOwner));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/git/info', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await getGitIdentityAndRemote(workspace, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.put('/git/identity', async (req, res) => {
    const { workspace, scope, name, email } = (req.body ?? {}) as {
      workspace?: string;
      scope?: 'global' | 'local';
      name?: string;
      email?: string;
    };
    if (!workspace || !name || !email) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await saveGitIdentity(workspace, deps.guard, { scope: scope === 'local' ? 'local' : 'global', name, email }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.put('/git/remote', async (req, res) => {
    const { workspace, url } = (req.body ?? {}) as { workspace?: string; url?: string };
    if (!workspace || !url) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await saveGitRemote(workspace, deps.guard, url));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/test-remote', async (req, res) => {
    const { workspace } = (req.body ?? {}) as { workspace?: string };
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await testGitRemoteConnection(workspace, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Git Auto-Pull / Auto-Push Schedule ---
  router.get('/git/schedule', async (req, res) => {
    const rawWs = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    const v = deps.guard.validateWorkspaceRoot(rawWs);
    if (!v.ok) {
      res.status(403).json({ error: v.reason });
      return;
    }
    try {
      res.json(await getGitScheduleStatus(v.realPath, { dueOnly: req.query.dueOnly === '1' }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.put('/git/schedule', async (req, res) => {
    const body = (req.body ?? {}) as {
      workspace?: string;
      enabled?: boolean;
      mode?: 'confirm' | 'auto';
      commitMessage?: string;
      days?: WorkspaceGitScheduleConfig['days'];
    };
    const v = deps.guard.validateWorkspaceRoot(body.workspace ?? '');
    if (!v.ok) {
      res.status(403).json({ error: v.reason });
      return;
    }
    try {
      saveWorkspaceGitSchedule(v.realPath, {
        enabled: body.enabled,
        mode: body.mode,
        commitMessage: body.commitMessage,
        days: body.days,
      });
      res.json(await getGitScheduleStatus(v.realPath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/schedule/run', async (req, res) => {
    const { workspace, kind, commitMessage, slotKey } = (req.body ?? {}) as {
      workspace?: string;
      kind?: GitScheduleActionKind;
      commitMessage?: string;
      slotKey?: string;
    };
    const v = deps.guard.validateWorkspaceRoot(workspace ?? '');
    if (!v.ok) {
      res.status(403).json({ error: v.reason });
      return;
    }
    if (kind !== 'pull' && kind !== 'push') {
      res.status(400).json({ error: 'INVALID_SCHEDULE_KIND' });
      return;
    }
    try {
      res.json(await executeGitScheduleAction(v.realPath, kind, { commitMessage, slotKey }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/schedule/dismiss', (req, res) => {
    const { workspace, slotKey, snoozeMinutes } = (req.body ?? {}) as {
      workspace?: string;
      slotKey?: string;
      snoozeMinutes?: number;
    };
    const v = deps.guard.validateWorkspaceRoot(workspace ?? '');
    if (!v.ok) {
      res.status(403).json({ error: v.reason });
      return;
    }
    if (!slotKey) {
      res.status(400).json({ error: 'MISSING_SLOT_KEY' });
      return;
    }
    res.json({ config: dismissGitScheduleSlot(v.realPath, slotKey, snoozeMinutes) });
  });

  router.post('/git/init', async (req, res) => {
    const { workspace, template } = (req.body ?? {}) as {
      workspace?: string;
      template?: 'node' | 'php' | 'python' | 'none';
    };
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await initGitRepoWithGitignore(workspace, deps.guard, template ?? 'node'));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/git/branches', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await listGitBranches(workspace, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/branches/create', async (req, res) => {
    const { workspace, name, checkout } = (req.body ?? {}) as {
      workspace?: string;
      name?: string;
      checkout?: boolean;
    };
    if (!workspace || !name) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await createGitBranch(workspace, deps.guard, name, checkout !== false));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/branches/switch', async (req, res) => {
    const { workspace, name } = (req.body ?? {}) as { workspace?: string; name?: string };
    if (!workspace || !name) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await switchGitBranch(workspace, deps.guard, name));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/branches/merge', async (req, res) => {
    const { workspace, sourceBranch } = (req.body ?? {}) as { workspace?: string; sourceBranch?: string };
    if (!workspace || !sourceBranch) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await mergeGitBranch(workspace, deps.guard, sourceBranch));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/branches/delete', async (req, res) => {
    const { workspace, name, force } = (req.body ?? {}) as {
      workspace?: string;
      name?: string;
      force?: boolean;
    };
    if (!workspace || !name) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await deleteGitBranch(workspace, deps.guard, name, Boolean(force)));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/branches/push', async (req, res) => {
    const { workspace, name } = (req.body ?? {}) as { workspace?: string; name?: string };
    if (!workspace || !name) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await pushGitBranch(workspace, deps.guard, name));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/git/sync-status', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace : '';
    const doFetch = req.query.fetch === '1' || req.query.fetch === 'true';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await getGitSyncStatus(workspace, deps.guard, doFetch));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/sync-action', async (req, res) => {
    const { workspace, action } = (req.body ?? {}) as {
      workspace?: string;
      action?: 'fetch' | 'pull' | 'push';
    };
    if (!workspace || (action !== 'fetch' && action !== 'pull' && action !== 'push')) {
      res.status(400).json({ error: 'MISSING_OR_INVALID_PARAMS' });
      return;
    }
    try {
      res.json(await runGitSyncAction(workspace, deps.guard, action));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/git/prs', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await listGitHubPullRequests(workspace, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/prs/summary', async (req, res) => {
    const { workspace, base } = (req.body ?? {}) as { workspace?: string; base?: string };
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await summarizeBranchForPr(workspace, deps.guard, base));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/prs/create', async (req, res) => {
    const { workspace, title, body, base, draft } = (req.body ?? {}) as {
      workspace?: string;
      title?: string;
      body?: string;
      base?: string;
      draft?: boolean;
    };
    if (!workspace || !title) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await createGitHubPullRequest(workspace, deps.guard, { title, body, base, draft }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/prs/checkout', async (req, res) => {
    const { workspace, number } = (req.body ?? {}) as { workspace?: string; number?: number };
    if (!workspace || typeof number !== 'number') {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await checkoutGitHubPullRequest(workspace, deps.guard, number));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/prs/merge', async (req, res) => {
    const { workspace, number, method } = (req.body ?? {}) as {
      workspace?: string;
      number?: number;
      method?: 'merge' | 'squash' | 'rebase';
    };
    if (!workspace || typeof number !== 'number') {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await mergeGitHubPullRequest(workspace, deps.guard, number, method ?? 'squash'));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/git/working-tree', async (req, res) => {
    const workspace = typeof req.query.workspace === 'string' ? req.query.workspace : '';
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await getGitWorkingTree(workspace, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/stage', async (req, res) => {
    const { workspace, files, stage } = (req.body ?? {}) as {
      workspace?: string;
      files?: string[];
      stage?: boolean;
    };
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await stageGitFiles(workspace, deps.guard, Array.isArray(files) ? files : [], stage !== false));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/suggest-commit', async (req, res) => {
    const { workspace } = (req.body ?? {}) as { workspace?: string };
    if (!workspace) {
      res.status(400).json({ error: 'MISSING_WORKSPACE' });
      return;
    }
    try {
      res.json(await suggestCommitMessage(workspace, deps.guard));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/commit', async (req, res) => {
    const { workspace, message, files, pushAfter } = (req.body ?? {}) as {
      workspace?: string;
      message?: string;
      files?: string[];
      pushAfter?: boolean;
    };
    if (!workspace || !message) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await commitGitChanges(workspace, deps.guard, { message, files, pushAfter: Boolean(pushAfter) }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/conflict/action', async (req, res) => {
    const { workspace, action } = (req.body ?? {}) as { workspace?: string; action?: 'continue' | 'abort' };
    if (!workspace || (action !== 'continue' && action !== 'abort')) {
      res.status(400).json({ error: 'MISSING_OR_INVALID_PARAMS' });
      return;
    }
    try {
      res.json(await runConflictAction(workspace, deps.guard, action));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/git/conflict/snippet', async (req, res) => {
    const { workspace, filePath } = (req.body ?? {}) as { workspace?: string; filePath?: string };
    if (!workspace || !filePath) {
      res.status(400).json({ error: 'MISSING_PARAMS' });
      return;
    }
    try {
      res.json(await readConflictSnippet(workspace, deps.guard, filePath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/telegram/status', (_req, res) => {
    if (!deps.telegramBridge) {
      res.status(503).json({ error: 'TELEGRAM_BRIDGE_UNAVAILABLE' });
      return;
    }
    res.json(deps.telegramBridge.getStatus());
  });

  router.put('/telegram/config', (req, res) => {
    if (!deps.telegramBridge) {
      res.status(503).json({ error: 'TELEGRAM_BRIDGE_UNAVAILABLE' });
      return;
    }
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      botToken?: string;
      chatId?: string;
      notifyOnPermission?: boolean;
      notifyOnComplete?: boolean;
      notifyOnTurnDone?: boolean;
      autoReplyOnIdle?: boolean;
      showReplyKeyboard?: boolean;
      shortcuts?: TelegramShortcutItem[];
    };
    try {
      res.json(deps.telegramBridge.updateConfig(body));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/telegram/toggle', (req, res) => {
    if (!deps.telegramBridge) {
      res.status(503).json({ error: 'TELEGRAM_BRIDGE_UNAVAILABLE' });
      return;
    }
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ error: 'MISSING_ENABLED_FLAG' });
      return;
    }
    try {
      res.json(deps.telegramBridge.toggle(enabled));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/telegram/test', async (_req, res) => {
    if (!deps.telegramBridge) {
      res.status(503).json({ error: 'TELEGRAM_BRIDGE_UNAVAILABLE' });
      return;
    }
    try {
      res.json(await deps.telegramBridge.testConnection());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/telegram/sync-menu', async (_req, res) => {
    if (!deps.telegramBridge) {
      res.status(503).json({ error: 'TELEGRAM_BRIDGE_UNAVAILABLE' });
      return;
    }
    try {
      res.json(await deps.telegramBridge.syncMenu());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/prompt/predict', async (req, res) => {
    const body = (req.body ?? {}) as {
      prefixText?: string;
      workspacePath?: string;
      cli?: string;
      branch?: string;
      activeFile?: string;
    };
    const prefixText = typeof body.prefixText === 'string' ? body.prefixText : '';
    if (!prefixText.trim()) {
      res.json({ ok: true, suggestion: '', model: null, source: 'none' });
      return;
    }

    let safeWorkspace: string | undefined;
    if (typeof body.workspacePath === 'string' && body.workspacePath.trim()) {
      const check = deps.guard.validateWorkspaceRoot(body.workspacePath.trim());
      if (check.ok) safeWorkspace = check.realPath;
    }

    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await predictPromptContinuation({
        prefixText,
        workspacePath: safeWorkspace,
        cli: typeof body.cli === 'string' ? body.cli : undefined,
        branch: typeof body.branch === 'string' ? body.branch.trim().slice(0, 120) : undefined,
        activeFile: typeof body.activeFile === 'string' ? body.activeFile.trim().slice(0, 200) : undefined,
        signal: controller.signal,
      });
      if (!res.writableEnded) {
        res.json(result);
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.json({
          ok: true,
          suggestion: '',
          model: null,
          source: 'none',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'API_ROUTE_NOT_FOUND' });
  });

  return router;
}
