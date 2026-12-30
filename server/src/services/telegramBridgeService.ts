import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { TerminalActivity, activityLabel, enterDelayMs, isShellCli, permissionMenu, type CliId } from '@aiclistudio/shared';
import { resolveClaudeEntry } from '../adapters/ClaudeAdapter.js';
import { APP_DATA_DIR, loadConfig } from '../config/config.js';
import { logger } from '../logger/logger.js';
import type { PtySession, PtySessionInfo, PtySessionManager } from '../pty/PtySessionManager.js';
import { WorkspaceGuard } from '../security/workspaceGuard.js';
import { execGitCommandInWorkspace } from './gitExecService.js';
import { getAgyAccountStatus } from './cliSettingsService.js';
import { getClaudeAccount } from './claudeUsageService.js';
import { listEarlierAccounts } from './cliAccountHistory.js';
import { getCodexAccount } from './codexUsageService.js';
import { createCheckpoint, undoCheckpoint } from './shadowGitService.js';
import { escapeHtml, formatCliQuota, formatDuration, formatReset, lastReply, menuIdentity, tidyScreen } from './telegramFormat.js';

export const TELEGRAM_CONFIG_FILE = path.join(APP_DATA_DIR, 'telegram.json');

export interface TelegramShortcutItem {
  id: string;
  label: string;
  kind: 'git' | 'prompt';
  command: string;
  enabled: boolean;
}

export interface TelegramBridgeConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  notifyOnPermission: boolean;
  notifyOnComplete: boolean;
  notifyOnTurnDone: boolean;
  autoReplyOnIdle: boolean;
  showReplyKeyboard: boolean;
  shortcuts: TelegramShortcutItem[];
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

export const DEFAULT_TELEGRAM_SHORTCUTS: TelegramShortcutItem[] = [
  { id: 'sc1', label: 'Git Diff Stat', kind: 'git', command: 'git diff --stat', enabled: true },
  { id: 'sc2', label: 'Git Log 5', kind: 'git', command: 'git log -5 --oneline', enabled: true },
  {
    id: 'sc3',
    label: 'Tóm tắt tiến độ',
    kind: 'prompt',
    command: 'Tóm tắt ngắn gọn các thay đổi vừa làm và việc tiếp theo.',
    enabled: true,
  },
  { id: 'sc4', label: 'Compact Context', kind: 'prompt', command: '/compact', enabled: true },
];

const MAX_TABS_IN_MENU = 30;
/** Longer without a poll means messages may have waited on Telegram's servers: they must not run late. */
const STALE_GAP_MS = 60_000;
/** Shorter turns started from the web are not worth a push notification. */
const MIN_NOTIFY_TURN_MS = 20_000;
const ACTIVITY_POLL_MS = 300;
/** A finished turn must still look finished after this long, in case the screen was half drawn. */
const TURN_SETTLE_MS = 1_000;
const IDLE_REPLY_MS = 3_500;

interface Turn {
  activity: TerminalActivity;
  poll?: NodeJS.Timeout;
  settle?: NodeJS.Timeout;
}

type SubmitResult = 'sent' | 'no-target' | 'menu' | 'busy' | 'failed' | 'uncertain';

const SUBMIT_ERROR: Record<Exclude<SubmitResult, 'sent'>, string> = {
  'no-target': '⚠️ Chưa có phiên đích. Hãy chọn hoặc mở phiên bằng /tabs.',
  menu: '⚠️ CLI đang chờ chọn trong một menu nên chưa nhận nội dung mới. Dùng nút trong tin xin quyền, gửi /stop để hủy, hoặc mở TUI.',
  busy: '⚠️ Chưa gửi, vì phiên đang xuất dữ liệu liên tục hoặc còn nhận nội dung trước. Hãy thử lại sau vài giây.',
  failed: '⚠️ Phiên không nhận được nội dung. Hãy kiểm tra lại bằng /tabs.',
  uncertain: '⚠️ Đã dán vào ô nhập nhưng chưa nhấn Enter, vì màn hình thay đổi giữa chừng. Hãy kiểm tra trong TUI.',
};

/** Identifies a folder inside a button. Positions in the recent list move, so they are not safe. */
function workspaceKey(root: string): string {
  return `w${createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 10)}`;
}

const DEFAULT_TELEGRAM_CONFIG: TelegramBridgeConfig = {
  enabled: false,
  botToken: '',
  chatId: '',
  notifyOnPermission: true,
  notifyOnComplete: true,
  notifyOnTurnDone: true,
  autoReplyOnIdle: true,
  showReplyKeyboard: true,
  shortcuts: DEFAULT_TELEGRAM_SHORTCUTS.map((s) => ({ ...s })),
};

export type PermissionPromptKind = 'yn' | 'numbered';

export function detectPromptKind(cleanText: string): PermissionPromptKind | null {
  const menu = permissionMenu(cleanText);
  return menu && menu.kind !== 'unknown' ? menu.kind : null;
}

export function detectPermissionPrompt(cleanText: string): boolean {
  return detectPromptKind(cleanText) !== null;
}

export function maskBotToken(token: string): string {
  const clean = token.trim();
  if (!clean) return '';
  if (clean.length <= 10) return '***';
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

export function sanitizeShortcuts(raw: unknown): TelegramShortcutItem[] {
  if (!Array.isArray(raw)) return DEFAULT_TELEGRAM_SHORTCUTS.map((s) => ({ ...s }));
  const seen = new Set<string>();
  const out: TelegramShortcutItem[] = [];
  for (let i = 0; i < raw.length && out.length < 16; i++) {
    const item = raw[i] as Partial<TelegramShortcutItem> | null;
    if (!item || typeof item.label !== 'string' || typeof item.command !== 'string') continue;
    const label = item.label.trim().slice(0, 32);
    const command = item.command.trim().slice(0, 500);
    if (!label || !command) continue;
    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : `sc${i + 1}`;
    const id = (rawId || `sc${i + 1}`).slice(0, 12);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label,
      kind: item.kind === 'git' ? 'git' : 'prompt',
      command,
      enabled: item.enabled !== false,
    });
  }
  return out;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    reply_to_message?: { message_id: number };
    chat?: { id: number | string };
    text?: string;
    photo?: unknown;
    document?: unknown;
    voice?: unknown;
    audio?: unknown;
    video?: unknown;
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { message_id?: number; chat?: { id: number | string } };
  };
}

export class TelegramBridgeService {
  private readonly configPath: string;
  private readonly sessions: PtySessionManager;
  private readonly guard: WorkspaceGuard;
  private config: TelegramBridgeConfig;
  private running = false;
  /** Changes on every start and stop, so an older polling loop knows it must end. */
  private generation = 0;
  private lastPollAt = 0;
  private pollAbort: AbortController | null = null;
  private updateOffset = 0;
  private botUsername: string | null = null;
  private lastError: string | null = null;
  private unsubData: (() => void) | null = null;
  private unsubExit: (() => void) | null = null;

  private readonly permissionTimers = new Map<string, NodeJS.Timeout>();
  private readonly requests = new Map<string, {
    token: string; screen: string; revision: number; messageId?: number; consumed: boolean;
  }>();
  private readonly awaitingReplySessions = new Set<string>();
  private readonly idleReplyTimers = new Map<string, NodeJS.Timeout>();
  private readonly submitting = new Set<string>();
  private readonly turns = new Map<string, Turn>();
  private selectedSessionId: string | null = null;

  constructor(sessions: PtySessionManager, configPath = TELEGRAM_CONFIG_FILE, guard?: WorkspaceGuard) {
    this.sessions = sessions;
    this.configPath = configPath;
    this.guard = guard ?? new WorkspaceGuard(loadConfig().allowedRoots);
    this.config = this.loadConfig();
    this.attachSessionHooks();
    if (this.config.enabled && this.config.botToken && this.config.chatId) {
      this.start();
    }
  }

  private loadConfig(): TelegramBridgeConfig {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      if (!fs.existsSync(this.configPath)) {
        return { ...DEFAULT_TELEGRAM_CONFIG, shortcuts: DEFAULT_TELEGRAM_SHORTCUTS.map((s) => ({ ...s })) };
      }
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<TelegramBridgeConfig>;
      return {
        enabled: Boolean(raw.enabled),
        botToken: typeof raw.botToken === 'string' ? raw.botToken.trim() : '',
        chatId: typeof raw.chatId === 'string' || typeof raw.chatId === 'number' ? String(raw.chatId).trim() : '',
        notifyOnPermission: raw.notifyOnPermission !== false,
        notifyOnComplete: raw.notifyOnComplete !== false,
        notifyOnTurnDone: raw.notifyOnTurnDone !== false,
        autoReplyOnIdle: raw.autoReplyOnIdle !== false,
        showReplyKeyboard: raw.showReplyKeyboard !== false,
        shortcuts: raw.shortcuts ? sanitizeShortcuts(raw.shortcuts) : DEFAULT_TELEGRAM_SHORTCUTS.map((s) => ({ ...s })),
      };
    } catch {
      return { ...DEFAULT_TELEGRAM_CONFIG, shortcuts: DEFAULT_TELEGRAM_SHORTCUTS.map((s) => ({ ...s })) };
    }
  }

  private saveConfig(): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getStatus(): TelegramBridgeStatus {
    return {
      enabled: this.config.enabled,
      running: this.running,
      botTokenConfigured: Boolean(this.config.botToken),
      botTokenMasked: maskBotToken(this.config.botToken),
      chatId: this.config.chatId,
      notifyOnPermission: this.config.notifyOnPermission,
      notifyOnComplete: this.config.notifyOnComplete,
      notifyOnTurnDone: this.config.notifyOnTurnDone,
      autoReplyOnIdle: this.config.autoReplyOnIdle,
      showReplyKeyboard: this.config.showReplyKeyboard,
      shortcuts: this.config.shortcuts.map((s) => ({ ...s })),
      botUsername: this.botUsername,
      lastError: this.lastError,
    };
  }

  updateConfig(patch: Partial<TelegramBridgeConfig>): TelegramBridgeStatus {
    const nextToken =
      typeof patch.botToken === 'string' && patch.botToken.trim()
        ? patch.botToken.trim()
        : this.config.botToken;
    // Update ids belong to one bot, so another bot's messages could look already handled.
    if (nextToken !== this.config.botToken) {
      this.updateOffset = 0;
      this.lastPollAt = 0;
    }

    this.config = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : this.config.enabled,
      botToken: nextToken,
      chatId: typeof patch.chatId === 'string' ? patch.chatId.trim() : this.config.chatId,
      notifyOnPermission:
        typeof patch.notifyOnPermission === 'boolean' ? patch.notifyOnPermission : this.config.notifyOnPermission,
      notifyOnComplete:
        typeof patch.notifyOnComplete === 'boolean' ? patch.notifyOnComplete : this.config.notifyOnComplete,
      notifyOnTurnDone:
        typeof patch.notifyOnTurnDone === 'boolean' ? patch.notifyOnTurnDone : this.config.notifyOnTurnDone,
      autoReplyOnIdle:
        typeof patch.autoReplyOnIdle === 'boolean' ? patch.autoReplyOnIdle : this.config.autoReplyOnIdle,
      showReplyKeyboard:
        typeof patch.showReplyKeyboard === 'boolean' ? patch.showReplyKeyboard : this.config.showReplyKeyboard,
      shortcuts: patch.shortcuts !== undefined ? sanitizeShortcuts(patch.shortcuts) : this.config.shortcuts,
    };
    this.saveConfig();

    if (this.config.enabled) {
      if (!this.config.botToken || !this.config.chatId) {
        this.config.enabled = false;
        this.saveConfig();
        throw new Error('TELEGRAM_CONFIG_INCOMPLETE: Cần nhập đủ Bot Token và Chat ID trước khi bật.');
      }
      this.restart();
    } else {
      this.stop();
    }
    return this.getStatus();
  }

  toggle(enabled: boolean): TelegramBridgeStatus {
    return this.updateConfig({ enabled });
  }

  async testConnection(): Promise<{ ok: boolean; botUsername: string | null }> {
    if (!this.config.botToken || !this.config.chatId) {
      throw new Error('TELEGRAM_CONFIG_INCOMPLETE: Chưa cấu hình Bot Token hoặc Chat ID.');
    }
    const me = await this.callTelegram<{ username?: string }>('getMe', {});
    this.botUsername = me.username ?? null;
    await this.registerBotCommands();
    await this.sendTelegramMessage(
      `✅ <b>AICliStudio</b> kết nối Telegram Bridge thành công!\nBot: @${this.botUsername || 'bot'}`,
      this.config.showReplyKeyboard ? this.buildQuickReplyKeyboard() : { remove_keyboard: true }
    );
    this.lastError = null;
    return { ok: true, botUsername: this.botUsername };
  }

  async syncMenu(): Promise<{ ok: boolean; botUsername: string | null }> {
    if (!this.config.botToken || !this.config.chatId) {
      throw new Error('TELEGRAM_CONFIG_INCOMPLETE: Chưa cấu hình Bot Token hoặc Chat ID.');
    }
    const me = await this.callTelegram<{ username?: string }>('getMe', {});
    this.botUsername = me.username ?? null;
    await this.registerBotCommands();
    await this.sendTelegramMessage(
      this.config.showReplyKeyboard
        ? '🔄 Đã đồng bộ <b>≡ Menu</b> & bàn phím thao tác nhanh 2 hàng.'
        : '🔄 Đã đồng bộ <b>≡ Menu</b> (đã ẩn bàn phím dưới ô chat).',
      this.config.showReplyKeyboard ? this.buildQuickReplyKeyboard() : { remove_keyboard: true }
    );
    this.lastError = null;
    return { ok: true, botUsername: this.botUsername };
  }

  start(): void {
    if (this.running) return;
    if (!this.config.botToken || !this.config.chatId) return;
    this.running = true;
    this.lastError = null;
    void this.verifyAndPoll(++this.generation);
  }

  stop(): void {
    this.running = false;
    this.generation++;
    for (const id of this.turns.keys()) this.forgetTurn(id);
    for (const timer of this.permissionTimers.values()) clearTimeout(timer);
    this.permissionTimers.clear();
    this.requests.clear();
    if (this.pollAbort) {
      this.pollAbort.abort();
      this.pollAbort = null;
    }
  }

  dispose(): void {
    this.stop();
    for (const timer of this.idleReplyTimers.values()) {
      clearTimeout(timer);
    }
    this.idleReplyTimers.clear();
    this.awaitingReplySessions.clear();
    this.unsubData?.();
    this.unsubExit?.();
    this.unsubData = null;
    this.unsubExit = null;
  }

  private restart(): void {
    this.stop();
    this.start();
  }

  private attachSessionHooks(): void {
    this.unsubData = this.sessions.onSessionData((info) => {
      if (isShellCli(info.cli)) return;
      if (!this.running) return;
      if (this.config.notifyOnPermission) this.schedulePermission(info);
      this.scheduleTurnCheck(info);
      if (this.awaitingReplySessions.has(info.sessionId)) this.scheduleIdleReplyFlush(info);
    });

    this.unsubExit = this.sessions.onSessionExit((info, exitCode) => {
      if (isShellCli(info.cli)) return;
      this.clearIdleReplyTimer(info.sessionId);
      this.awaitingReplySessions.delete(info.sessionId);
      this.forgetTurn(info.sessionId);
      clearTimeout(this.permissionTimers.get(info.sessionId));
      this.permissionTimers.delete(info.sessionId);
      this.requests.delete(info.sessionId);
      // Retain a stale selection until /use or /tabs explicitly changes it.
      if (!this.running || !this.config.notifyOnComplete) return;
      const project = path.basename(info.workspaceRoot) || info.workspaceRoot;
      void this.sendTelegramMessage(
        `🏁 <b>Phiên ${info.cli.toUpperCase()}</b> (${escapeHtml(project)}) đã đóng.\nExit code: <code>${exitCode}</code>`
      ).catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
    });
  }

  private async verifyAndPoll(generation: number): Promise<void> {
    const current = () => this.running && this.generation === generation;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

    // The server can start before the network is up, so keep trying until Telegram answers.
    for (let delay = 3000; ; delay = Math.min(delay * 2, 60_000)) {
      try {
        const me = await this.callTelegram<{ username?: string }>('getMe', {});
        if (!current()) return;
        this.botUsername = me.username ?? null;
        this.lastError = null;
        break;
      } catch (err) {
        if (!current()) return;
        this.lastError = err instanceof Error ? err.message : String(err);
        logger.warn('Telegram bridge cannot reach the bot', { error: this.lastError });
        if (/^(?:unauthorized|not found)$/i.test(this.lastError)) {
          this.running = false; // Retrying cannot fix a wrong token.
          return;
        }
        await wait(delay);
        if (!current()) return;
      }
    }
    await this.registerBotCommands();
    logger.info('Telegram bridge started', { botUsername: this.botUsername });

    while (current()) {
      const abort = new AbortController();
      this.pollAbort = abort;
      try {
        const startedAt = Date.now();
        const afterGap = startedAt - this.lastPollAt > STALE_GAP_MS;
        const updates = await this.callTelegram<TelegramUpdate[]>(
          'getUpdates',
          {
            offset: this.updateOffset,
            timeout: afterGap ? 0 : 20,
            allowed_updates: ['message', 'callback_query'],
          },
          abort.signal
        );
        if (!current()) return;
        // The second check covers a computer that slept during the request.
        if (updates.length > 0 && (afterGap || Date.now() - startedAt > STALE_GAP_MS)) {
          await this.skipOldUpdates(updates);
          continue; // More may be waiting: only an empty answer ends the gap.
        }
        this.lastPollAt = Date.now();
        for (const upd of updates) {
          if (!current()) return;
          this.updateOffset = Math.max(this.updateOffset, upd.update_id + 1);
          await this.handleUpdate(upd);
          this.lastPollAt = Date.now();
        }
        this.lastError = null;
      } catch (err) {
        if (!current()) return;
        this.lastError = err instanceof Error ? err.message : String(err);
        await wait(3000);
      }
    }
  }

  private async skipOldUpdates(updates: TelegramUpdate[]): Promise<void> {
    this.lastPollAt = 0;
    this.updateOffset = Math.max(this.updateOffset, ...updates.map((u) => u.update_id + 1));
    const mine = updates.filter(
      (u) => String((u.message ?? u.callback_query?.message)?.chat?.id ?? '') === this.config.chatId
    ).length;
    if (mine === 0) return;
    await this.sendTelegramMessage(
      `⏸ Đã bỏ qua ${mine} tin hoặc lượt bấm nút gửi lúc AICliStudio chưa kết nối. Nếu vẫn cần, hãy gửi lại.`
    ).catch(() => {});
  }

  private resolveSessionByPrefix(prefix: string) {
    const clean = prefix.trim().toLowerCase();
    if (!clean) return null;
    const active = this.sessions.listSessions().filter((s) => !isShellCli(s.cli) && (s.state === 'running' || s.state === 'detached'));
    const exact = active.find((s) => s.sessionId.toLowerCase() === clean);
    if (exact) return this.sessions.getSession(exact.sessionId) ?? null;
    const matches = active.filter((s) => s.sessionId.toLowerCase().startsWith(clean));
    if (matches.length !== 1) return null;
    return this.sessions.getSession(matches[0].sessionId) ?? null;
  }

  private async handleUpdate(upd: TelegramUpdate): Promise<void> {
    if (upd.callback_query) {
      const cb = upd.callback_query;
      const chatId = cb.message?.chat?.id;
      const messageId = cb.message?.message_id;
      if (String(chatId ?? '') !== this.config.chatId) return;

      const data = cb.data || '';
      const parts = data.split(':');
      const action = parts[0];
      const arg1 = parts[1] || '';
      const arg2 = parts[2] || '';

      if (action === 'u' || action === 'use') {
        const target = this.resolveSessionByPrefix(arg1);
        if (!target) {
          await this.answerCallback(cb.id, 'Phiên này đã kết thúc');
          return;
        }
        this.selectedSessionId = target.sessionId;
        await this.answerCallback(cb.id, `Đã chọn ${target.cli} (${target.sessionId.slice(0, 8)})`);
        await this.sendTabsMenu(messageId);
        return;
      }

      if (action === 't' || action === 'rf' || action === 'tail') {
        const target = this.resolveSessionByPrefix(arg1);
        if (!target) {
          await this.answerCallback(cb.id, 'Phiên đã đóng hoặc mã không rõ. Hãy chọn lại bằng /tabs.');
          return;
        }
        const changed = await this.sendSessionTail(target.sessionId, 20, messageId);
        await this.answerCallback(cb.id, changed ? undefined : 'Chưa có log mới');
        return;
      }

      if (action === 'k') {
        const target = this.resolveSessionByPrefix(arg1);
        if (!target) {
          await this.answerCallback(cb.id, 'Phiên đã kết thúc');
          return;
        }
        const shortId = target.sessionId.slice(0, 8);
        const proj = path.basename(target.workspaceRoot) || target.workspaceRoot;
        await this.editOrSendMessage(
          messageId,
          `⚠️ Xác nhận tắt phiên <b>${target.cli.toUpperCase()}</b> (${escapeHtml(proj)} · <code>${shortId}</code>)?`,
          [
            [
              { text: '🛑 Xác nhận tắt', callback_data: `kc:${shortId}` },
              { text: '↩️ Quay lại', callback_data: 'tabs:0' },
            ],
          ]
        );
        await this.answerCallback(cb.id);
        return;
      }

      if (action === 'kc') {
        const target = this.resolveSessionByPrefix(arg1);
        if (target) {
          this.sessions.killSession(target.sessionId);
          await this.answerCallback(cb.id, `Đã tắt phiên ${arg1}`);
        } else {
          await this.answerCallback(cb.id, 'Phiên không còn chạy');
        }
        await this.sendTabsMenu(messageId);
        return;
      }

      if (action === 'tabs') {
        await this.sendTabsMenu(messageId);
        await this.answerCallback(cb.id);
        return;
      }

      if (action === 'nw') {
        if (arg1 === 'menu') {
          await this.sendNewSessionWorkspaceMenu(messageId);
          await this.answerCallback(cb.id);
          return;
        }
        const wsPath = this.workspaceByKey(arg1);
        if (!wsPath) {
          await this.answerCallback(cb.id, 'Danh sách dự án đã đổi. Hãy mở lại /tabs.');
          return;
        }
        if (!arg2) {
          await this.editOrSendMessage(
            messageId,
            `🚀 Chọn CLI để mở tại:\n<code>${escapeHtml(wsPath)}</code>`,
            [
              [
                { text: 'Codex', callback_data: `nw:${arg1}:codex` },
                { text: 'Claude', callback_data: `nw:${arg1}:claude` },
                { text: 'Agy', callback_data: `nw:${arg1}:agy` },
              ],
              [{ text: '↩️ Quay lại', callback_data: 'tabs:0' }],
            ]
          );
          await this.answerCallback(cb.id);
          return;
        }
        const cli = arg2 as CliId;
        try {
          const cfg = loadConfig();
          const created = this.sessions.createSession(cli, wsPath, 120, 34, {
            model: cli === 'agy' && cfg.defaultAgyModel ? cfg.defaultAgyModel : undefined,
            permissionMode: cfg.defaultPermissionMode,
            reasoningEffort: cfg.defaultReasoningEffort,
          });
          this.selectedSessionId = created.sessionId;
          await this.answerCallback(cb.id, `Đã mở ${cli.toUpperCase()} (${created.sessionId.slice(0, 8)})`);
          await this.sendTabsMenu(messageId);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.answerCallback(cb.id, msg.slice(0, 120));
        }
        return;
      }

      if (action === 'g') {
        const cmd = arg1 === 'df' ? 'git diff --stat' : arg1 === 'lg' ? 'git log -5 --oneline' : 'git status -s';
        const wsRoot = this.workspaceByKey(arg2);
        if (!wsRoot) {
          await this.answerCallback(cb.id, 'Nút này đã cũ. Hãy gửi lại /git.');
          return;
        }
        const changed = await this.sendGitResult(cmd, messageId, wsRoot);
        await this.answerCallback(cb.id, changed ? undefined : 'Chưa có thay đổi mới');
        return;
      }

      if (action === 'sig' && arg1 === 'int') {
        // The message names its session, so the button must never act on another one.
        const target = this.resolveSessionByPrefix(arg2);
        await this.answerCallback(cb.id, target ? this.stopTurn(target) : 'Nút này đã cũ. Hãy gửi /stop hoặc mở lại /shortcuts.');
        return;
      }

      if (action === 'un') {
        if (arg1 === 'ask') {
          const target = this.resolveSessionByPrefix(arg2);
          if (!target) {
            await this.answerCallback(cb.id, 'Nút này đã cũ. Hãy gửi /undo hoặc mở lại /shortcuts.');
            return;
          }
          await this.editOrSendMessage(
            messageId,
            `⏪ Xác nhận hoàn tác 1 bước (Shadow Git <code>/undo</code>) tại:\n<code>${escapeHtml(target.workspaceRoot)}</code>?`,
            [
              [
                { text: '✅ Xác nhận Undo', callback_data: `un:ok:${target.sessionId}` },
                { text: '↩️ Hủy', callback_data: 'sc:menu' },
              ],
            ]
          );
          await this.answerCallback(cb.id);
          return;
        }
        if (arg1 === 'ok') {
          const target = arg2 ? this.resolveTargetSession(arg2) : null;
          if (!target) {
            await this.answerCallback(cb.id, 'Không có phiên đang chạy');
            return;
          }
          try {
            const res = await undoCheckpoint(target.workspaceRoot, this.guard);
            const msg = res.restored
              ? `✅ Đã hoàn tác Shadow Git thành công${res.restoredLabel ? ` (${escapeHtml(res.restoredLabel)})` : ''}.`
              : 'ℹ️ Workspace này chưa có Shadow Git checkpoint để hoàn tác.';
            await this.editOrSendMessage(messageId, msg, [[{ text: '⚙️ Lệnh tắt', callback_data: 'sc:menu' }]]);
            await this.answerCallback(cb.id, res.restored ? 'Đã Undo thành công' : 'Chưa có checkpoint');
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const friendly = /NO_CHECKPOINT|not found|chưa có/i.test(detail)
              ? 'Workspace này chưa có Shadow Git checkpoint để hoàn tác.'
              : detail;
            await this.editOrSendMessage(messageId, `⚠️ Không thể Undo: <code>${escapeHtml(friendly)}</code>`, [
              [{ text: '⚙️ Lệnh tắt', callback_data: 'sc:menu' }],
            ]);
            await this.answerCallback(cb.id, 'Chưa có checkpoint');
          }
          return;
        }
      }

      if (action === 'sc') {
        if (arg1 === 'menu') {
          await this.sendShortcutsMenu(messageId);
          await this.answerCallback(cb.id);
          return;
        }
        const shortcut = this.config.shortcuts.find((s) => s.id === arg1 && s.enabled);
        if (!shortcut) {
          await this.answerCallback(cb.id, 'Lệnh tắt không tồn tại hoặc đã tắt');
          return;
        }
        const session = this.resolveSessionByPrefix(arg2);
        if (shortcut.kind === 'git') {
          const wsRoot = session?.workspaceRoot ?? this.workspaceByKey(arg2);
          if (!wsRoot) {
            await this.answerCallback(cb.id, 'Nút này đã cũ. Hãy mở lại /shortcuts.');
            return;
          }
          const changed = await this.sendGitResult(shortcut.command, messageId, wsRoot);
          await this.answerCallback(cb.id, changed ? `Đã chạy ${shortcut.label}` : 'Chưa có thay đổi mới');
        } else if (!session) {
          await this.answerCallback(cb.id, 'Phiên của nút này không còn. Hãy mở lại /shortcuts.');
        } else {
          // Answer first: saving a checkpoint can outlast the time Telegram allows.
          await this.answerCallback(cb.id, `Đang gửi: ${shortcut.label}`);
          await this.submitAndReport(session, shortcut.command, shortcut.label);
        }
        return;
      }

      if (action === 'qt') {
        await this.answerCallback(cb.id, 'Đang đọc hạn mức…');
        this.reportQuota(true, messageId);
        return;
      }

      if (action === 'once' || action === 'reject') {
        const result = this.answerPermission(messageId, action === 'once', arg1);
        await this.answerCallback(cb.id, result);
      } else if (['ay', 'dn', 'a1', 'd2', 'approve', 'deny', 'approve_num', 'deny_num'].includes(action)) {
        await this.answerCallback(cb.id, 'Nút cũ đã hết hạn. Hãy kiểm tra TUI.');
      }
      return;
    }

    const msg = upd.message;
    if (!msg) return;
    if (String(msg.chat?.id ?? '') !== this.config.chatId) return;
    if (!msg.text) {
      if (msg.photo || msg.document || msg.voice || msg.audio || msg.video) {
        await this.sendTelegramMessage('⚠️ Bot chỉ nhận tin chữ. Ảnh, file và tin thoại chưa được gửi tới CLI, kể cả phần chú thích.');
      }
      return;
    }

    // Telegram adds the bot's name to commands picked from the menu in a group.
    const text = msg.text.trim().replace(/^(\/\w+)@\w+/, '$1');
    const lower = text.toLowerCase();

    if (lower === '/hide') {
      await this.sendTelegramMessage('🔽 Đã ẩn bàn phím nhanh. Gõ /menu bất cứ lúc nào để mở lại.', {
        remove_keyboard: true,
      });
      return;
    }

    if (lower === '/help' || lower === '/start' || lower === '/menu' || text === '❓ Trợ giúp') {
      await this.sendTelegramMessage(
        `🤖 <b>AICliStudio Remote Menu</b>\n` +
          `• <code>/tabs</code> — Xem, chuyển, mở mới hoặc tắt tab CLI\n` +
          `• <code>/tail</code> — Xem 20 dòng cuối TUI (có nút Làm mới)\n` +
          `• <code>/git</code> — Xem nhanh git status/diff/log (0 token AI)\n` +
          `• <code>/quota</code> — Hạn mức Claude, Codex, Agy &amp; giờ hồi\n` +
          `• <code>/stop</code> — Dừng lượt đang chạy của tab đích\n` +
          `• <code>/shortcuts</code> — Bảng lệnh tắt dự án\n` +
          `• <code>/undo</code> — Hoàn tác 1 bước Shadow Git\n` +
          `• <code>/use &lt;mã&gt;</code> — Ghim tab CLI đích · <code>/hide</code> — Ẩn bàn phím\n\n` +
          `Tin chữ khác được gửi tới tab đích. Lệnh của CLI như <code>/compact</code> cũng gửi thẳng được. ` +
          `Nếu trùng tên lệnh của bot, dùng <code>/send /status</code>.`,
        this.config.showReplyKeyboard ? this.buildQuickReplyKeyboard() : { remove_keyboard: true }
      );
      return;
    }

    if (lower === '/tabs' || lower === '/status' || lower === '/sessions' || text === '🟢 Tabs' || text === '🟢 Phiên (/status)') {
      await this.sendTabsMenu();
      return;
    }

    if (lower === '/shortcuts' || text === '⚙️ Lệnh tắt') {
      await this.sendShortcutsMenu();
      return;
    }

    if (lower === '/git' || text === '⚡ Git Status') {
      await this.sendGitResult('git status -s');
      return;
    }

    if (lower === '/quota' || text === '📊 Hạn mức') {
      this.reportQuota(false);
      return;
    }

    if (lower === '/stop' || text === '⛔ Dừng') {
      const target = this.resolveTargetSession();
      await this.sendTelegramMessage(target ? `${this.stopTurn(target)} (${this.describe(target)})` : SUBMIT_ERROR['no-target']);
      return;
    }

    if (lower === '/undo') {
      const target = this.resolveTargetSession();
      if (!target) {
        await this.sendTelegramMessage(SUBMIT_ERROR['no-target']);
        return;
      }
      await this.callTelegram('sendMessage', {
        chat_id: this.config.chatId,
        text: `⏪ Xác nhận hoàn tác 1 bước (Shadow Git <code>/undo</code>) tại:\n<code>${escapeHtml(target.workspaceRoot)}</code>?`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ Xác nhận Undo', callback_data: `un:ok:${target.sessionId}` },
              { text: '↩️ Hủy', callback_data: 'sc:menu' },
            ],
          ],
        },
      });
      return;
    }

    if (lower === '/use' || lower.startsWith('/use ')) {
      const arg = text.slice('/use'.length).trim().toLowerCase();
      if (!arg) {
        this.selectedSessionId = null;
        await this.sendTelegramMessage('🔄 Đã bỏ ghim phiên. Nếu có nhiều phiên, hãy chọn đích bằng /tabs.');
        return;
      }
      const matched = this.resolveSessionByPrefix(arg);
      if (!matched) {
        await this.sendTelegramMessage(
          `⚠️ Không tìm thấy phiên nào khớp với mã <code>${escapeHtml(arg)}</code>. Gõ <code>/tabs</code> để xem danh sách.`
        );
        return;
      }
      this.selectedSessionId = matched.sessionId;
      const proj = path.basename(matched.workspaceRoot) || matched.workspaceRoot;
      await this.sendTelegramMessage(
        `🎯 Đã chọn đích điều khiển: <b>${matched.cli.toUpperCase()}</b> (${escapeHtml(proj)} · <code>${matched.sessionId.slice(0, 8)}</code>)`
      );
      return;
    }

    if (lower === '/tail' || lower.startsWith('/tail ') || text === '📺 Log (/tail)' || text === '📺 Xem log (/tail)') {
      const argStr =
        text === '📺 Log (/tail)' || text === '📺 Xem log (/tail)' ? '' : text.slice('/tail'.length).trim();
      let lineCount = 20;
      let explicitId: string | undefined;
      if (argStr) {
        if (/^\d+$/.test(argStr)) {
          lineCount = Math.min(40, Math.max(1, Number.parseInt(argStr, 10)));
        } else {
          explicitId = this.resolveSessionByPrefix(argStr)?.sessionId;
          if (!explicitId) return this.sendTelegramMessage('Mã phiên không rõ. Hãy chọn lại bằng /tabs.');
        }
      }
      await this.sendSessionTail(explicitId, lineCount);
      return;
    }

    const shortAnswer = /^(?:y|yes|n|no|[1-9])$/.test(lower);
    const oldButton = ['✅ Đồng ý', '❌ Từ chối', '✅ Đồng ý (y)', '❌ Từ chối (n)', '✅ Chọn 1', '❌ Chọn 2'].includes(text);
    // Without a waiting menu, a plain "y" or "2" is an ordinary answer to what the AI asked.
    if (oldButton || (shortAnswer && (msg.reply_to_message || this.requests.size > 0))) {
      const approve = lower === 'y' || lower === 'yes' || text.startsWith('✅ Đồng ý');
      const numbered = /^[1-9]$/.test(text) || text.includes('Chọn');
      const result = numbered ? 'Hãy chọn số trực tiếp trong TUI.'
        : this.answerPermission(msg.reply_to_message?.message_id, approve);
      await this.sendTelegramMessage(result);
      return;
    }

    if (lower === '/send') {
      await this.sendTelegramMessage('Hãy thêm nội dung, ví dụ <code>/send npm test</code>.');
      return;
    }
    const payload = lower.startsWith('/send ') ? text.slice('/send '.length).trim() : text;
    const target = this.resolveTargetSession();
    if (!target) {
      await this.sendTelegramMessage(SUBMIT_ERROR['no-target']);
      return;
    }
    await this.submitAndReport(target, payload);
  }

  private describe(session: { cli: CliId; workspaceRoot: string; sessionId: string }): string {
    const project = path.basename(session.workspaceRoot) || session.workspaceRoot;
    return `<b>${session.cli.toUpperCase()}</b> · ${escapeHtml(project)} · <code>${session.sessionId.slice(0, 8)}</code>`;
  }

  private workspaceByKey(key: string): string | null {
    const roots = [...loadConfig().recentWorkspaces, ...this.sessions.listSessions().map((s) => s.workspaceRoot)];
    return roots.find((root) => workspaceKey(root) === key) ?? null;
  }

  private async sendTabsMenu(messageId?: number): Promise<void> {
    const active = this.sessions.listSessions().filter((s) => !isShellCli(s.cli) && (s.state === 'running' || s.state === 'detached'));
    const currentTarget = this.resolveTargetSession();
    // Telegram rejects messages over 4096 characters or 100 inline buttons (3 per session here).
    const shown = active.slice(0, MAX_TABS_IN_MENU);
    const lines =
      active.length === 0
        ? ['ℹ️ Hiện chưa có tab CLI nào đang chạy.']
        : shown.map((s) => {
            const isTarget = currentTarget?.sessionId === s.sessionId;
            const phase = this.turns.get(s.sessionId)?.activity.get().phase;
            const state = phase && phase !== 'unknown' ? ` · ${activityLabel[phase]}` : '';
            return `• <code>${s.sessionId.slice(0, 8)}</code> · <b>${s.cli}</b> · ${escapeHtml(path.basename(s.workspaceRoot))}${state}${isTarget ? ' 🎯' : ''}`;
          });

    if (active.length > shown.length) {
      lines.push(`… và ${active.length - shown.length} phiên khác. Dùng <code>/tail &lt;mã&gt;</code> để xem.`);
    }

    const keyboard = shown.map((s) => {
      const shortId = s.sessionId.slice(0, 8);
      const proj = path.basename(s.workspaceRoot) || s.workspaceRoot;
      return [
        { text: `🎯 ${s.cli} (${proj.slice(0, 12)} · ${shortId})`, callback_data: `u:${shortId}` },
        { text: '📺 Tail', callback_data: `t:${shortId}` },
        { text: '🛑', callback_data: `k:${shortId}` },
      ];
    });
    keyboard.push([{ text: '➕ Mở phiên CLI mới', callback_data: 'nw:menu' }]);

    await this.editOrSendMessage(
      messageId,
      `🟢 <b>Các tab CLI (${active.length}):</b>\n${lines.join('\n')}`,
      keyboard
    );
  }

  private async sendNewSessionWorkspaceMenu(messageId?: number): Promise<void> {
    const recent = loadConfig().recentWorkspaces.slice(0, 8);
    if (recent.length === 0) {
      await this.editOrSendMessage(messageId, '⚠️ Chưa có workspace gần đây trong <code>config.json</code>.', [
        [{ text: '↩️ Quay lại', callback_data: 'tabs:0' }],
      ]);
      return;
    }
    const keyboard = recent.map((ws) => [
      { text: `📁 ${path.basename(ws) || ws}`, callback_data: `nw:${workspaceKey(ws)}` },
    ]);
    keyboard.push([{ text: '↩️ Quay lại', callback_data: 'tabs:0' }]);
    await this.editOrSendMessage(messageId, '📁 <b>Chọn dự án để mở phiên CLI mới:</b>', keyboard);
  }

  private async sendShortcutsMenu(messageId?: number): Promise<void> {
    const target = this.resolveTargetSession();
    const recent = loadConfig().recentWorkspaces[0];
    // Every button carries the target shown in this message, even if another tab is pinned later.
    const bound = target ? target.sessionId.slice(0, 8) : recent ? workspaceKey(recent) : '';
    const enabledShortcuts = this.config.shortcuts.filter((s) => s.enabled);
    const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

    for (let i = 0; i < enabledShortcuts.length; i += 2) {
      const row = enabledShortcuts.slice(i, i + 2).map((sc) => ({
        text: `${sc.kind === 'git' ? '⚡' : '💬'} ${sc.label}`,
        callback_data: `sc:${sc.id}:${bound}`,
      }));
      keyboard.push(row);
    }

    if (target) {
      keyboard.push([
        { text: '⛔ Dừng lượt chạy', callback_data: `sig:int:${bound}` },
        { text: '⏪ Undo Shadow Git', callback_data: `un:ask:${bound}` },
      ]);
    }

    const targetLabel = target
      ? this.describe(target)
      : '<i>Chưa chọn phiên</i>';
    await this.editOrSendMessage(messageId, `⚙️ <b>Lệnh tắt dự án</b> · Đích: ${targetLabel}`, keyboard);
  }

  private async sendGitResult(rawCmd: string, messageId?: number, workspaceRoot?: string): Promise<boolean> {
    const target = this.resolveTargetSession();
    const wsRoot = workspaceRoot || target?.workspaceRoot || loadConfig().recentWorkspaces[0];
    if (!wsRoot) {
      await this.editOrSendMessage(messageId, '⚠️ Chưa xác định được thư mục dự án để chạy Git.');
      return true;
    }
    try {
      const normalized = rawCmd.trim().startsWith('git ') ? rawCmd.trim() : `git ${rawCmd.trim()}`;
      const res = await execGitCommandInWorkspace(wsRoot, this.guard, normalized);
      const out = (res.stdout || res.stderr || '(Sạch — không có thay đổi)').trim().slice(-3200);
      const proj = path.basename(wsRoot) || wsRoot;
      const hint = res.hint ? `\n💡 ${escapeHtml(res.hint)}` : '';
      return await this.editOrSendMessage(
        messageId,
        `⚡ <b>${escapeHtml(normalized)}</b> · ${escapeHtml(proj)}\n<pre>${escapeHtml(out)}</pre>${hint}`,
        [
          [
            { text: 'Status', callback_data: `g:st:${workspaceKey(wsRoot)}` },
            { text: 'Diff Stat', callback_data: `g:df:${workspaceKey(wsRoot)}` },
            { text: 'Log 5', callback_data: `g:lg:${workspaceKey(wsRoot)}` },
          ],
        ]
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return await this.editOrSendMessage(messageId, `⚠️ Lỗi Git: <code>${escapeHtml(detail)}</code>`);
    }
  }

  private async sendSessionTail(
    preferredSessionId: string | undefined,
    lineCount: number,
    messageId?: number
  ): Promise<boolean> {
    const target = this.resolveTargetSession(preferredSessionId);
    if (!target) {
      return await this.editOrSendMessage(messageId, SUBMIT_ERROR['no-target']);
    }
    const shortId = target.sessionId.slice(0, 8);
    const lines = tidyScreen(await target.recentText(Math.max(80, lineCount * 3))).split('\n').filter((l) => l.trim());
    if (lines.length === 0) {
      return await this.editOrSendMessage(messageId, `ℹ️ Phiên <code>${shortId}</code> chưa có nội dung.`, [
        [{ text: '↻ Làm mới', callback_data: `rf:${shortId}` }],
      ]);
    }
    const tailText = lines.slice(-lineCount).join('\n').slice(-3400);
    return await this.editOrSendMessage(
      messageId,
      `📺 <b>${target.cli.toUpperCase()}</b> (<code>${shortId}</code> · ${lineCount} dòng cuối)\n<pre>${escapeHtml(tailText)}</pre>`,
      [
        [
          { text: '↻ Làm mới', callback_data: `rf:${shortId}` },
          { text: '🟢 Tabs', callback_data: 'tabs:0' },
        ],
      ]
    );
  }

  private resolveTargetSession(preferredSessionId?: string) {
    let id = preferredSessionId ?? this.selectedSessionId;
    if (!id) {
      const active = this.sessions.listSessions().filter(s => !isShellCli(s.cli) && (s.state === 'running' || s.state === 'detached'));
      if (active.length !== 1) return null;
      id = active[0].sessionId;
    }
    const target = this.sessions.getSession(id);
    return target && !isShellCli(target.cli) && (target.state === 'running' || target.state === 'detached') ? target : null;
  }

  /** Esc interrupts Claude and Codex. Ctrl+C would also quit them when nothing is running. */
  private stopTurn(target: PtySession): string {
    const esc = target.cli === 'claude' || target.cli === 'codex';
    return target.writeInput(Buffer.from(esc ? '\x1b' : '\x03'))
      ? `⛔ Đã gửi ${esc ? 'Esc' : 'Ctrl+C'} để dừng` : 'Phiên không nhận được lệnh dừng';
  }

  private async submitAndReport(target: PtySession, text: string, label?: string): Promise<void> {
    const { result, checkpointError } = await this.submitPrompt(target, text);
    if (result !== 'sent') {
      await this.sendTelegramMessage(SUBMIT_ERROR[result]);
      return;
    }
    const what = label ? `Đã gửi lệnh tắt <b>${escapeHtml(label)}</b>` : text.startsWith('/') ? `Đã gửi <code>${escapeHtml(text.slice(0, 200))}</code>` : 'Đã gửi';
    const note = checkpointError ? '\n⚠️ Chưa lưu được checkpoint, nên /undo sẽ không lùi về trước tin này.' : '';
    await this.sendTelegramMessage(`💬 ${what} tới ${this.describe(target)}.${note}`);
  }

  /** Same steps as the web composer: checkpoint, paste, a quiet moment, then one Enter. */
  private async submitPrompt(target: PtySession, raw: string): Promise<{ result: SubmitResult; checkpointError?: boolean }> {
    const id = target.sessionId;
    const alive = () => target.state === 'running' || target.state === 'detached';
    const menuOpen = () => {
      const screen = target.visibleScreen();
      return this.requests.has(id) || (screen !== null && permissionMenu(screen) !== null);
    };
    // The screen is unreadable for a moment while output arrives. Never type into an unseen menu.
    const settled = async () => {
      for (let i = 0; i < 40 && alive() && target.visibleScreen() === null; i++) await new Promise((r) => setTimeout(r, 25));
      return target.visibleScreen() !== null;
    };
    const text = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\r?\n/g, '\r');
    if (!text.trim()) return { result: 'failed' };
    if (this.submitting.has(id)) return { result: 'busy' };
    this.submitting.add(id);
    try {
      if (!(await settled())) return { result: alive() ? 'busy' : 'failed' };
      if (menuOpen()) return { result: 'menu' };
      let checkpointError = false;
      if (!text.startsWith('/')) {
        try {
          await createCheckpoint(target.workspaceRoot, this.guard, `Telegram: ${raw}`);
        } catch (err) {
          checkpointError = true;
          logger.warn('Telegram prompt has no checkpoint', { error: err instanceof Error ? err.message : String(err) });
        }
        if (!(await settled())) return { result: alive() ? 'busy' : 'failed' };
        if (menuOpen()) return { result: 'menu' };
      }
      if (!alive() || !target.writeInput(Buffer.from(target.bracketedPaste ? `\x1b[200~${text}\x1b[201~` : text, 'utf8'))) {
        return { result: 'failed' };
      }
      const revision = target.inputRevision;
      // Codex reads an Enter that follows pasted text too closely as a new line. The page watches for the
      // redraw; here nobody sees the delay, so wait half as long again instead.
      const delay = enterDelayMs(target.cli, text.length, target.bracketedPaste);
      await new Promise((r) => setTimeout(r, target.cli === 'codex' ? delay * 1.5 : delay));
      if (!alive() || !(await settled()) || menuOpen() || target.inputRevision !== revision) return { result: 'uncertain', checkpointError };
      if (!target.writeInput(Buffer.from('\r'))) return { result: 'uncertain', checkpointError };
      this.armReplyWatcher(id);
      return { result: 'sent', checkpointError };
    } finally {
      this.submitting.delete(id);
    }
  }

  private armReplyWatcher(sessionId: string): void {
    if (this.config.autoReplyOnIdle) this.awaitingReplySessions.add(sessionId);
    this.clearIdleReplyTimer(sessionId);
  }

  private clearIdleReplyTimer(sessionId: string): void {
    const timer = this.idleReplyTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.idleReplyTimers.delete(sessionId);
    }
  }

  /**
   * Fallback for CLIs whose screen does not tell when a turn ends. Silence proves nothing while
   * the screen still says the CLI is working, so that case waits for `finishTurn`.
   */
  private scheduleIdleReplyFlush(info: PtySessionInfo): void {
    this.clearIdleReplyTimer(info.sessionId);
    const timer = setTimeout(() => {
      this.idleReplyTimers.delete(info.sessionId);
      const phase = this.turns.get(info.sessionId)?.activity.get().phase;
      if (phase === 'running' || phase === 'permission' || this.requests.has(info.sessionId)) return;
      if (!this.running || !this.awaitingReplySessions.has(info.sessionId)) return;
      this.report(this.sendTurnResult(info, `🤖 ${this.describe(info)} phản hồi:`));
    }, IDLE_REPLY_MS);
    timer.unref?.();
    this.idleReplyTimers.set(info.sessionId, timer);
  }

  private report(task: Promise<unknown>): void {
    void task.catch((err) => {
      this.lastError = err instanceof Error ? err.message : String(err);
    });
  }

  private forgetTurn(id: string): void {
    const turn = this.turns.get(id);
    clearTimeout(turn?.poll);
    clearTimeout(turn?.settle);
    this.turns.delete(id);
  }

  /** Reads the screen at a steady pace: spinners redraw all the time, so waiting for silence would miss the turn. */
  private scheduleTurnCheck(info: PtySessionInfo): void {
    const turn: Turn = this.turns.get(info.sessionId) ?? { activity: new TerminalActivity() };
    this.turns.set(info.sessionId, turn);
    if (turn.poll) return;
    const { activity } = turn;
    turn.poll = setTimeout(() => {
      turn.poll = undefined;
      const screen = this.sessions.getSession(info.sessionId)?.visibleScreen();
      if (screen === undefined) return;
      if (screen === null) return this.scheduleTurnCheck(info);
      const before = activity.get().phase;
      activity.observe(screen, permissionMenu(screen) !== null);
      const { phase, start, end } = activity.get();
      if (phase === before) return;
      clearTimeout(turn.settle);
      if (phase !== 'done' && phase !== 'error') return;
      turn.settle = setTimeout(() => this.report(this.finishTurn(info, phase === 'error', start ? end - start : 0)), TURN_SETTLE_MS);
      turn.settle.unref();
    }, ACTIVITY_POLL_MS);
    turn.poll.unref();
  }

  private async finishTurn(info: PtySessionInfo, failed: boolean, tookMs: number): Promise<void> {
    if (!this.running) return;
    const asked = this.awaitingReplySessions.has(info.sessionId);
    if (!asked && (!this.config.notifyOnTurnDone || tookMs < MIN_NOTIFY_TURN_MS)) return;
    const took = tookMs >= 1000 ? ` sau ${formatDuration(tookMs)}` : '';
    await this.sendTurnResult(info, `${failed ? '⚠️' : '✅'} ${this.describe(info)} ${failed ? 'dừng vì lỗi' : 'đã xong'}${took}`);
  }

  private async sendTurnResult(info: PtySessionInfo, title: string): Promise<void> {
    this.awaitingReplySessions.delete(info.sessionId);
    this.clearIdleReplyTimer(info.sessionId);
    const session = this.sessions.getSession(info.sessionId);
    if (!session) return;
    const reply = lastReply(await session.recentText(400));
    const clipped = reply.length > 3400 ? `...\n${reply.slice(-3400)}` : reply;
    const shortId = info.sessionId.slice(0, 8);
    await this.sendTelegramMessage(`${title}${clipped ? `\n<pre>${escapeHtml(clipped)}</pre>` : ''}`, {
      inline_keyboard: [[{ text: '🎯 Chọn tab này', callback_data: `u:${shortId}` }, { text: '📺 Log', callback_data: `t:${shortId}` }]],
    });
  }

  private schedulePermission(info: PtySessionInfo): void {
    const id = info.sessionId;
    clearTimeout(this.permissionTimers.get(id));
    this.permissionTimers.set(id, setTimeout(() => {
      this.permissionTimers.delete(id);
      void this.refreshPermission(info).catch(err => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
    }, 150));
  }

  private async refreshPermission(info: PtySessionInfo): Promise<void> {
    const id = info.sessionId;
    const session = this.sessions.getSession(id);
    if (!this.running || !session || isShellCli(session.cli) || !['running', 'detached'].includes(session.state)) return;
    const screen = session.visibleScreen();
    if (screen === null) return this.schedulePermission(info);
    const current = this.requests.get(id);
    if (current && menuIdentity(current.screen) === menuIdentity(screen)) return;
    this.requests.delete(id);
    const menu = permissionMenu(screen);
    if (!menu) return;

    const request = {
      token: randomUUID(), screen, revision: session.inputRevision, consumed: false,
      messageId: undefined as number | undefined,
    };
    this.requests.set(id, request);
    this.clearIdleReplyTimer(id);
    const project = path.basename(info.workspaceRoot) || info.workspaceRoot;
    const text = `🔐 <b>${info.cli.toUpperCase()} đang xin quyền</b> (${escapeHtml(project)})\n` +
      `<pre>${escapeHtml(screen.slice(-500))}</pre>`;
    try {
      if (menu.kind === 'unknown') {
        // Do not forward the contents of an unrecognized menu.
        await this.sendTelegramMessage(`⚠️ ${escapeHtml(project)} · Chưa rõ lựa chọn. Hãy kiểm tra trực tiếp trong TUI.`);
        return;
      }
      const sent = await this.callTelegram<{ message_id: number }>('sendMessage', {
        chat_id: this.config.chatId, text, parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[
          { text: '✅ Đồng ý một lần', callback_data: 'once:' + request.token },
          { text: '❌ Từ chối', callback_data: 'reject:' + request.token },
        ]] },
      });
      request.messageId = sent.message_id;
    } catch (error) {
      if (this.requests.get(id) === request) this.requests.delete(id);
      throw error;
    }
  }

  private answerPermission(messageId: number | undefined, approve: boolean, token?: string): string {
    if (!messageId) return 'Hãy trả lời đúng tin xin quyền hoặc bấm nút trong tin đó.';
    const stale = 'Yêu cầu đã đổi hoặc hết hạn. Hãy kiểm tra trực tiếp trong TUI.';
    const entry = [...this.requests].find(([, r]) => r.messageId === messageId);
    if (!entry) return stale;
    const [id, request] = entry;
    if (request.consumed || (token !== undefined && request.token !== token)) return stale;
    const session = this.sessions.getSession(id);
    if (!session || !['running', 'detached'].includes(session.state) ||
        session.inputRevision !== request.revision) return stale;
    const screen = session.visibleScreen();
    if (screen === null || menuIdentity(screen) !== menuIdentity(request.screen)) return stale;
    const menu = permissionMenu(request.screen);
    const key = approve ? menu?.approve : menu?.deny;
    if (!key) return stale;
    request.consumed = true;
    if (!session.writeInput(Buffer.from(key))) return stale;
    this.armReplyWatcher(id);
    return approve ? 'Đã gửi phím đồng ý một lần.' : 'Đã gửi phím từ chối.';
  }

  private buildQuickReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🟢 Tabs' }, { text: '📺 Log (/tail)' }, { text: '⚡ Git Status' }],
        [{ text: '⛔ Dừng' }, { text: '📊 Hạn mức' }, { text: '⚙️ Lệnh tắt' }],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  /** Runs beside the message loop: asking three CLIs can take a while and must not hold up /stop. */
  private reportQuota(refresh: boolean, messageId?: number): void {
    this.report(this.sendQuotaReport(refresh, messageId));
  }

  private async sendQuotaReport(refresh: boolean, messageId?: number): Promise<void> {
    const failed = (name: string) => () => `<b>${name}</b>: không đọc được lúc này`;
    const claude = resolveClaudeEntry();
    const parts = await Promise.all([
      claude
        ? getClaudeAccount(claude.mode === 'exe' ? claude.targetPath : null, refresh)
            .then((view) => formatCliQuota('Claude', view)).catch(failed('Claude'))
        : '<b>Claude</b>: chưa cài đặt',
      getCodexAccount(refresh)
        .then((view) => formatCliQuota('Codex', { ...view, accounts: listEarlierAccounts('codex', view.plan) }))
        .catch(failed('Codex')),
      this.agyQuotaText(refresh).catch(failed('Agy')),
    ]);
    await this.editOrSendMessage(messageId, `📊 <b>Hạn mức</b>\n\n${parts.join('\n\n')}`, [
      [{ text: '↻ Làm mới', callback_data: 'qt' }],
    ]);
  }

  private async agyQuotaText(refresh: boolean): Promise<string> {
    const status = await getAgyAccountStatus(refresh);
    if (status.accountState === 'not_installed') return '<b>Agy</b>: chưa cài đặt';
    if (status.accountState === 'logged_out') return '<b>Agy</b>: chưa đăng nhập';
    if (status.accountState === 'unavailable') return '<b>Agy</b>: không đọc được lúc này';
    const lines = status.quotas.map((q) => {
      const reset = q.resetState === 'full' ? 'chưa bắt đầu chu kỳ'
        : q.resetState === 'ready' ? 'đã tới giờ hồi'
        : q.resetAt && q.resetState !== 'unknown' ? formatReset(q.resetAt) : 'chưa rõ giờ hồi';
      return `• ${escapeHtml(q.label)}: còn <code>${q.remainingPct}%</code>, ${reset}`;
    });
    return [
      `<b>Agy</b>${status.accountEmail ? ` · ${escapeHtml(status.accountEmail)}` : ''}`,
      ...(lines.length ? lines : ['• Chưa có số liệu hạn mức']),
      `• Credits G1: ${status.useG1Credits ? 'bật' : 'tắt'}`,
    ].join('\n');
  }

  private async registerBotCommands(): Promise<void> {
    await this.callTelegram('setMyCommands', {
      commands: [
        { command: 'tabs', description: 'Xem, chuyển, mở mới hoặc tắt tab CLI' },
        { command: 'tail', description: 'Xem 20 dòng cuối màn hình TUI' },
        { command: 'git', description: 'Xem nhanh git status/diff/log (0 token)' },
        { command: 'quota', description: 'Hạn mức Claude, Codex, Agy & giờ hồi' },
        { command: 'stop', description: 'Dừng lượt đang chạy của tab đích' },
        { command: 'shortcuts', description: 'Bảng lệnh tắt dự án' },
        { command: 'undo', description: 'Hoàn tác 1 bước qua Shadow Git' },
        { command: 'menu', description: 'Hiện thanh bàn phím nhanh 2 hàng' },
        { command: 'hide', description: 'Ẩn thanh bàn phím nhanh' },
        { command: 'help', description: 'Xem hướng dẫn sử dụng' },
      ],
    }).catch(() => {});
  }

  private async editOrSendMessage(
    messageId: number | undefined,
    htmlText: string,
    inlineKeyboard?: Array<Array<{ text: string; callback_data: string }>>
  ): Promise<boolean> {
    if (messageId) {
      try {
        await this.callTelegram('editMessageText', {
          chat_id: this.config.chatId,
          message_id: messageId,
          text: htmlText,
          parse_mode: 'HTML',
          ...(inlineKeyboard ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}),
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/message is not modified/i.test(msg)) {
          return false;
        }
      }
    }
    await this.callTelegram('sendMessage', {
      chat_id: this.config.chatId,
      text: htmlText,
      parse_mode: 'HTML',
      ...(inlineKeyboard ? { reply_markup: { inline_keyboard: inlineKeyboard } } : {}),
    });
    return true;
  }

  private async answerCallback(callbackQueryId: string, text?: string): Promise<void> {
    await this.callTelegram('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    }).catch(() => {});
  }

  private async sendTelegramMessage(htmlText: string, replyMarkup?: Record<string, unknown>): Promise<void> {
    await this.callTelegram('sendMessage', {
      chat_id: this.config.chatId,
      text: htmlText,
      parse_mode: 'HTML',
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }

  private async callTelegram<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const url = `https://api.telegram.org/bot${this.config.botToken}/${method}`;
    // Longer than the 20 s long poll. Without a limit a dropped connection could hang the bot.
    const timeout = AbortSignal.timeout(30_000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!res.ok || !data.ok) {
      throw new Error(data.description || `TELEGRAM_HTTP_${res.status}`);
    }
    return data.result as T;
  }
}
