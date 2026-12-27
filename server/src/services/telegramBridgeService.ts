import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { permissionMenu, type CliId } from '@aiclistudio/shared';
import { APP_DATA_DIR, loadConfig } from '../config/config.js';
import { logger } from '../logger/logger.js';
import type { PtySessionInfo, PtySessionManager } from '../pty/PtySessionManager.js';
import { WorkspaceGuard } from '../security/workspaceGuard.js';
import { execGitCommandInWorkspace } from './gitExecService.js';
import { getAgyAccountStatus } from './cliSettingsService.js';
import { undoCheckpoint } from './shadowGitService.js';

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

const DEFAULT_TELEGRAM_CONFIG: TelegramBridgeConfig = {
  enabled: false,
  botToken: '',
  chatId: '',
  notifyOnPermission: true,
  notifyOnComplete: true,
  autoReplyOnIdle: true,
  showReplyKeyboard: true,
  shortcuts: DEFAULT_TELEGRAM_SHORTCUTS.map((s) => ({ ...s })),
};

export type PermissionPromptKind = 'yn' | 'numbered';

export function stripAnsiForTelegram(raw: string): string {
  return raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r/g, '');
}

export function detectPromptKind(cleanText: string): PermissionPromptKind | null {
  const menu = permissionMenu(cleanText);
  return menu && menu.kind !== 'unknown' ? menu.kind : null;
}

export function detectPermissionPrompt(cleanText: string): boolean {
  return detectPromptKind(cleanText) !== null;
}

export function formatTuiResponseChunk(rawChunk: string): string {
  const withoutAnsi = rawChunk
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  const normalized = withoutAnsi.replace(/\r\n/g, '\n');
  const lines = normalized
    .split('\n')
    .map((line) => (line.includes('\r') ? (line.split('\r').pop() ?? '') : line).trimEnd())
    .filter((line) => !/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏\s]+$/.test(line));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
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
  private polling = false;
  private pollAbort: AbortController | null = null;
  private updateOffset = 0;
  private botUsername: string | null = null;
  private lastError: string | null = null;
  private unsubData: (() => void) | null = null;
  private unsubExit: (() => void) | null = null;

  private readonly outputBuffers = new Map<string, string>();
  private readonly permissionTimers = new Map<string, NodeJS.Timeout>();
  private readonly requests = new Map<string, {
    token: string; screen: string; revision: number; messageId?: number; consumed: boolean;
  }>();
  private readonly awaitingReplySessions = new Set<string>();
  private readonly pendingReplyChunks = new Map<string, string>();
  private readonly idleReplyTimers = new Map<string, NodeJS.Timeout>();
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

    this.config = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : this.config.enabled,
      botToken: nextToken,
      chatId: typeof patch.chatId === 'string' ? patch.chatId.trim() : this.config.chatId,
      notifyOnPermission:
        typeof patch.notifyOnPermission === 'boolean' ? patch.notifyOnPermission : this.config.notifyOnPermission,
      notifyOnComplete:
        typeof patch.notifyOnComplete === 'boolean' ? patch.notifyOnComplete : this.config.notifyOnComplete,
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
    void this.verifyAndPoll();
  }

  stop(): void {
    this.running = false;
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
    this.pendingReplyChunks.clear();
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
    this.unsubData = this.sessions.onSessionData((info, raw) => {
      if (this.running && this.config.notifyOnPermission) this.schedulePermission(info);
      const clean = stripAnsiForTelegram(raw);
      if (!clean) return;
      const prev = this.outputBuffers.get(info.sessionId) ?? '';
      const combined = (prev + clean).slice(-6000);
      this.outputBuffers.set(info.sessionId, combined);

      if (this.running && this.config.autoReplyOnIdle && this.awaitingReplySessions.has(info.sessionId)) {
        const prevReply = this.pendingReplyChunks.get(info.sessionId) ?? '';
        this.pendingReplyChunks.set(info.sessionId, (prevReply + raw).slice(-16_000));
        this.scheduleIdleReplyFlush(info);
      }

    });

    this.unsubExit = this.sessions.onSessionExit((info, exitCode) => {
      this.clearIdleReplyTimer(info.sessionId);
      this.awaitingReplySessions.delete(info.sessionId);
      this.pendingReplyChunks.delete(info.sessionId);
      this.outputBuffers.delete(info.sessionId);
      clearTimeout(this.permissionTimers.get(info.sessionId));
      this.permissionTimers.delete(info.sessionId);
      this.requests.delete(info.sessionId);
      // Retain a stale selection until /use or /tabs explicitly changes it.
      if (!this.running || !this.config.notifyOnComplete) return;
      const project = path.basename(info.workspaceRoot) || info.workspaceRoot;
      void this.sendTelegramMessage(
        `🏁 <b>Phiên ${info.cli.toUpperCase()}</b> (${this.escapeHtml(project)}) đã hoàn tất.\nExit code: <code>${exitCode}</code>`
      ).catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
    });
  }

  private async verifyAndPoll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const me = await this.callTelegram<{ username?: string }>('getMe', {});
      this.botUsername = me.username ?? null;
      this.lastError = null;
      await this.registerBotCommands();
      logger.info('Telegram bridge started', { botUsername: this.botUsername });

      while (this.running) {
        try {
          this.pollAbort = new AbortController();
          const updates = await this.callTelegram<TelegramUpdate[]>(
            'getUpdates',
            {
              offset: this.updateOffset,
              timeout: 20,
              allowed_updates: ['message', 'callback_query'],
            },
            this.pollAbort.signal
          );
          for (const upd of updates) {
            this.updateOffset = Math.max(this.updateOffset, upd.update_id + 1);
            await this.handleUpdate(upd);
          }
          this.lastError = null;
        } catch (err) {
          if (!this.running) break;
          const msg = err instanceof Error ? err.message : String(err);
          if (!/abort/i.test(msg)) {
            this.lastError = msg;
            await new Promise((r) => setTimeout(r, 3000));
          }
        } finally {
          this.pollAbort = null;
        }
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      logger.warn('Telegram bridge failed to verify bot token', { error: this.lastError });
    } finally {
      this.polling = false;
    }
  }

  private resolveSessionByPrefix(prefix: string) {
    const clean = prefix.trim().toLowerCase();
    if (!clean) return null;
    const active = this.sessions.listSessions().filter((s) => s.state === 'running' || s.state === 'detached');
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
          `⚠️ Xác nhận tắt phiên <b>${target.cli.toUpperCase()}</b> (${this.escapeHtml(proj)} · <code>${shortId}</code>)?`,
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
        const wsIdx = Number.parseInt(arg1, 10);
        const recent = loadConfig().recentWorkspaces.slice(0, 8);
        const wsPath = recent[wsIdx];
        if (!wsPath) {
          await this.answerCallback(cb.id, 'Thư mục không hợp lệ');
          return;
        }
        if (!arg2) {
          await this.editOrSendMessage(
            messageId,
            `🚀 Chọn CLI để mở tại:\n<code>${this.escapeHtml(wsPath)}</code>`,
            [
              [
                { text: 'Codex', callback_data: `nw:${wsIdx}:codex` },
                { text: 'Claude', callback_data: `nw:${wsIdx}:claude` },
                { text: 'Agy', callback_data: `nw:${wsIdx}:agy` },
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
        const changed = await this.sendGitResult(cmd, messageId);
        await this.answerCallback(cb.id, changed ? undefined : 'Chưa có thay đổi mới');
        return;
      }

      if (action === 'sig' && arg1 === 'int') {
        const target = arg2 ? this.resolveSessionByPrefix(arg2) : this.resolveTargetSession();
        if (!target) {
          await this.answerCallback(cb.id, arg2 ? 'Phiên đã kết thúc' : 'Hãy chọn tab (/tabs) trước khi gửi Ctrl+C');
          return;
        }
        const sent = this.sendInputToTargetSession(target.sessionId, '\x03');
        await this.answerCallback(cb.id, sent ? 'Đã gửi Ctrl+C' : 'Không có phiên đang chạy');
        return;
      }

      if (action === 'un') {
        if (arg1 === 'ask') {
          const target = this.resolveTargetSession();
          if (!target) {
            await this.answerCallback(cb.id, 'Không có phiên đang chạy');
            return;
          }
          await this.editOrSendMessage(
            messageId,
            `⏪ Xác nhận hoàn tác 1 bước (Shadow Git <code>/undo</code>) tại:\n<code>${this.escapeHtml(target.workspaceRoot)}</code>?`,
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
              ? `✅ Đã hoàn tác Shadow Git thành công${res.restoredLabel ? ` (${this.escapeHtml(res.restoredLabel)})` : ''}.`
              : 'ℹ️ Workspace này chưa có Shadow Git checkpoint để hoàn tác.';
            await this.editOrSendMessage(messageId, msg, [[{ text: '⚙️ Lệnh tắt', callback_data: 'sc:menu' }]]);
            await this.answerCallback(cb.id, res.restored ? 'Đã Undo thành công' : 'Chưa có checkpoint');
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const friendly = /NO_CHECKPOINT|not found|chưa có/i.test(detail)
              ? 'Workspace này chưa có Shadow Git checkpoint để hoàn tác.'
              : detail;
            await this.editOrSendMessage(messageId, `⚠️ Không thể Undo: <code>${this.escapeHtml(friendly)}</code>`, [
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
        if (shortcut.kind === 'git') {
          const changed = await this.sendGitResult(shortcut.command, messageId);
          await this.answerCallback(cb.id, changed ? `Đã chạy ${shortcut.label}` : 'Chưa có thay đổi mới');
        } else {
          const sent = this.sendInputToTargetSession(undefined, `${shortcut.command}\r`);
          await this.answerCallback(cb.id, sent ? `Đã gửi: ${shortcut.label}` : 'Kiểm tra TUI và chọn phiên bằng /tabs');
          if (sent) {
            await this.sendTelegramMessage(
              `💬 Đã chạy lệnh tắt <b>${this.escapeHtml(shortcut.label)}</b> trên <b>${sent.cli.toUpperCase()}</b> (<code>${sent.sessionId.slice(0, 8)}</code>).`
            ).catch(() => {});
          }
        }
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
    if (!msg || !msg.text) return;
    if (String(msg.chat?.id ?? '') !== this.config.chatId) return;

    const text = msg.text.trim();
    const lower = text.toLowerCase();

    if (lower === '/hide') {
      await this.sendTelegramMessage('🔽 Đã ẩn bàn phím nhanh. Gõ `/menu` bất cứ lúc nào để mở lại.', {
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
          `• <code>/quota</code> — Xem quota Google Agy &amp; thời gian hồi\n` +
          `• <code>/shortcuts</code> — Bảng lệnh tắt dự án & dừng Ctrl+C\n` +
          `• <code>/undo</code> — Hoàn tác 1 bước Shadow Git\n` +
          `• <code>/use &lt;mã&gt;</code> — Ghim tab CLI đích · <code>/hide</code> — Ẩn bàn phím`,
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

    if (lower === '/quota') {
      await this.sendAgyQuotaReport();
      return;
    }

    if (lower === '/undo') {
      const target = this.resolveTargetSession();
      if (!target) {
        await this.sendTelegramMessage('⚠️ Hiện không có phiên CLI nào đang chạy.');
        return;
      }
      await this.callTelegram('sendMessage', {
        chat_id: this.config.chatId,
        text: `⏪ Xác nhận hoàn tác 1 bước (Shadow Git <code>/undo</code>) tại:\n<code>${this.escapeHtml(target.workspaceRoot)}</code>?`,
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
          `⚠️ Không tìm thấy phiên nào khớp với mã <code>${this.escapeHtml(arg)}</code>. Gõ <code>/tabs</code> để xem danh sách.`
        );
        return;
      }
      this.selectedSessionId = matched.sessionId;
      const proj = path.basename(matched.workspaceRoot) || matched.workspaceRoot;
      await this.sendTelegramMessage(
        `🎯 Đã chọn đích điều khiển: <b>${matched.cli.toUpperCase()}</b> (${this.escapeHtml(proj)} · <code>${matched.sessionId.slice(0, 8)}</code>)`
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

    if (
      lower === 'y' ||
      lower === 'yes' ||
      lower === 'n' ||
      lower === 'no' ||
      /^[1-9]$/.test(lower) ||
      text === '✅ Đồng ý' ||
      text === '❌ Từ chối' ||
      text === '✅ Đồng ý (y)' ||
      text === '❌ Từ chối (n)' ||
      text === '✅ Chọn 1' ||
      text === '❌ Chọn 2'
    ) {
      const approve = lower === 'y' || lower === 'yes' || text.startsWith('✅ Đồng ý');
      const numbered = /^[1-9]$/.test(text) || text.includes('Chọn');
      const result = numbered ? 'Hãy chọn số trực tiếp trong TUI.'
        : this.answerPermission(msg.reply_to_message?.message_id, approve);
      await this.sendTelegramMessage(result);
      return;
    }

    if (lower.startsWith('/send ') || !text.startsWith('/')) {
      const target = this.resolveTargetSession();
      if (!target) {
        await this.sendTelegramMessage('Hãy chọn đúng phiên CLI bằng /tabs trước khi gửi.');
        return;
      }
      const screen = target.visibleScreen();
      if (screen === null || permissionMenu(screen) || this.requests.has(target.sessionId)) {
        await this.sendTelegramMessage('Hãy dùng nút trong tin xin quyền hoặc kiểm tra trực tiếp trong TUI.');
        return;
      }
    }
    if (lower.startsWith('/send ')) {
      const payload = text.slice('/send '.length);
      if (payload) {
        const sent = this.sendInputToTargetSession(undefined, `${payload}\r`);
        await this.sendTelegramMessage(
          sent
            ? `💬 Đã gửi tới <b>${sent.cli.toUpperCase()}</b> (<code>${sent.sessionId.slice(0, 8)}</code>): <code>${this.escapeHtml(payload)}</code>`
            : '⚠️ Không có phiên CLI nào đang chạy.'
        );
      }
      return;
    }

    if (!text.startsWith('/')) {
      const sent = this.sendInputToTargetSession(undefined, `${text}\r`);
      await this.sendTelegramMessage(
        sent
          ? `💬 Đã gửi tới <b>${sent.cli.toUpperCase()}</b> (<code>${sent.sessionId.slice(0, 8)}</code>). Đang chờ AI phản hồi...`
          : '⚠️ Hiện không có phiên CLI nào đang chạy. Hãy bấm <b>Tabs</b> hoặc gõ <code>/tabs</code> để mở phiên mới.'
      );
    }
  }

  private async sendTabsMenu(messageId?: number): Promise<void> {
    const active = this.sessions.listSessions().filter((s) => s.state === 'running' || s.state === 'detached');
    const currentTarget = this.resolveTargetSession();
    // Telegram rejects messages over 4096 characters or 100 inline buttons (3 per session here).
    const shown = active.slice(0, MAX_TABS_IN_MENU);
    const lines =
      active.length === 0
        ? ['ℹ️ Hiện chưa có tab CLI nào đang chạy.']
        : shown.map((s) => {
            const isTarget = currentTarget?.sessionId === s.sessionId;
            return `• <code>${s.sessionId.slice(0, 8)}</code> · <b>${s.cli}</b> · ${this.escapeHtml(path.basename(s.workspaceRoot))}${isTarget ? ' 🎯' : ''}`;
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
      await this.editOrSendMessage(messageId, '⚠️ Chưa có workspace gần đây trong `config.json`.', [
        [{ text: '↩️ Quay lại', callback_data: 'tabs:0' }],
      ]);
      return;
    }
    const keyboard = recent.map((ws, idx) => [
      { text: `📁 ${path.basename(ws) || ws}`, callback_data: `nw:${idx}` },
    ]);
    keyboard.push([{ text: '↩️ Quay lại', callback_data: 'tabs:0' }]);
    await this.editOrSendMessage(messageId, '📁 <b>Chọn dự án để mở phiên CLI mới:</b>', keyboard);
  }

  private async sendShortcutsMenu(messageId?: number): Promise<void> {
    const target = this.resolveTargetSession();
    const enabledShortcuts = this.config.shortcuts.filter((s) => s.enabled);
    const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

    for (let i = 0; i < enabledShortcuts.length; i += 2) {
      const row = enabledShortcuts.slice(i, i + 2).map((sc) => ({
        text: `${sc.kind === 'git' ? '⚡' : '💬'} ${sc.label}`,
        callback_data: `sc:${sc.id}`,
      }));
      keyboard.push(row);
    }

    keyboard.push([
      { text: '⛔ Dừng lệnh (Ctrl+C)', callback_data: 'sig:int' },
      { text: '⏪ Undo Shadow Git', callback_data: 'un:ask' },
    ]);

    const targetLabel = target
      ? `<b>${target.cli.toUpperCase()}</b> (<code>${target.sessionId.slice(0, 8)}</code>)`
      : '<i>Chưa có phiên đang chạy</i>';
    await this.editOrSendMessage(messageId, `⚙️ <b>Lệnh tắt dự án</b> · Đích: ${targetLabel}`, keyboard);
  }

  private async sendGitResult(rawCmd: string, messageId?: number): Promise<boolean> {
    const target = this.resolveTargetSession();
    const wsRoot = target?.workspaceRoot || loadConfig().recentWorkspaces[0];
    if (!wsRoot) {
      await this.editOrSendMessage(messageId, '⚠️ Chưa xác định được thư mục dự án để chạy Git.');
      return true;
    }
    try {
      const normalized = rawCmd.trim().startsWith('git ') ? rawCmd.trim() : `git ${rawCmd.trim()}`;
      const res = await execGitCommandInWorkspace(wsRoot, this.guard, normalized);
      const out = (res.stdout || res.stderr || '(Sạch — không có thay đổi)').trim().slice(-3200);
      const proj = path.basename(wsRoot) || wsRoot;
      return await this.editOrSendMessage(
        messageId,
        `⚡ <b>${this.escapeHtml(normalized)}</b> · ${this.escapeHtml(proj)}\n<pre>${this.escapeHtml(out)}</pre>`,
        [
          [
            { text: 'Status', callback_data: 'g:st' },
            { text: 'Diff Stat', callback_data: 'g:df' },
            { text: 'Log 5', callback_data: 'g:lg' },
          ],
        ]
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return await this.editOrSendMessage(messageId, `⚠️ Lỗi Git: <code>${this.escapeHtml(detail)}</code>`);
    }
  }

  private async sendSessionTail(
    preferredSessionId: string | undefined,
    lineCount: number,
    messageId?: number
  ): Promise<boolean> {
    const target = this.resolveTargetSession(preferredSessionId);
    if (!target) {
      return await this.editOrSendMessage(messageId, '⚠️ Hiện không có phiên CLI nào đang chạy.');
    }
    const shortId = target.sessionId.slice(0, 8);
    const rawBuf = this.outputBuffers.get(target.sessionId) ?? '';
    const lines = rawBuf
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) {
      return await this.editOrSendMessage(messageId, `ℹ️ Phiên <code>${shortId}</code> chưa có output mới.`, [
        [{ text: '↻ Làm mới', callback_data: `rf:${shortId}` }],
      ]);
    }
    const tailText = lines.slice(-lineCount).join('\n').slice(-3400);
    return await this.editOrSendMessage(
      messageId,
      `📺 <b>${target.cli.toUpperCase()}</b> (<code>${shortId}</code> · ${lineCount} dòng cuối)\n<pre>${this.escapeHtml(tailText)}</pre>`,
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
      const active = this.sessions.listSessions().filter(s => s.state === 'running' || s.state === 'detached');
      if (active.length !== 1) return null;
      id = active[0].sessionId;
    }
    const target = this.sessions.getSession(id);
    return target && (target.state === 'running' || target.state === 'detached') ? target : null;
  }

  private sendInputToTargetSession(preferredSessionId: string | undefined, text: string): PtySessionInfo | null {
    const target = this.resolveTargetSession(preferredSessionId);
    if (!target) return null;
    if (text !== '\x03') {
      const screen = target.visibleScreen();
      if (this.requests.has(target.sessionId) || screen === null || permissionMenu(screen)) return null;
    }
    if (!target.writeInput(Buffer.from(text, 'utf8'))) return null;
    this.armReplyWatcher(target.sessionId);
    return target.info();
  }

  private armReplyWatcher(sessionId: string): void {
    this.awaitingReplySessions.add(sessionId);
    this.pendingReplyChunks.delete(sessionId);
    this.clearIdleReplyTimer(sessionId);
  }

  private clearIdleReplyTimer(sessionId: string): void {
    const timer = this.idleReplyTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.idleReplyTimers.delete(sessionId);
    }
  }

  private scheduleIdleReplyFlush(info: PtySessionInfo): void {
    this.clearIdleReplyTimer(info.sessionId);
    const timer = setTimeout(() => {
      this.idleReplyTimers.delete(info.sessionId);
      if (!this.running || !this.config.autoReplyOnIdle || !this.awaitingReplySessions.has(info.sessionId)) return;
      const raw = this.pendingReplyChunks.get(info.sessionId) ?? '';
      this.pendingReplyChunks.delete(info.sessionId);
      const cleaned = formatTuiResponseChunk(raw);
      if (cleaned.length < 2) return;
      this.awaitingReplySessions.delete(info.sessionId);
      const clipped = cleaned.length > 3400 ? `...\n${cleaned.slice(-3400)}` : cleaned;
      void this.sendTelegramMessage(
        `🤖 <b>${info.cli.toUpperCase()}</b> (<code>${info.sessionId.slice(0, 8)}</code>) phản hồi:\n<pre>${this.escapeHtml(clipped)}</pre>`
      ).catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
    }, 3500);
    timer.unref?.();
    this.idleReplyTimers.set(info.sessionId, timer);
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
    if (!this.running || !session || !['running', 'detached'].includes(session.state)) return;
    const screen = session.visibleScreen();
    if (screen === null) return this.schedulePermission(info);
    const current = this.requests.get(id);
    if (current?.screen === screen) return;
    this.requests.delete(id);
    const menu = permissionMenu(screen);
    if (!menu) return;

    const request = {
      token: randomUUID(), screen, revision: session.inputRevision, consumed: false,
      messageId: undefined as number | undefined,
    };
    this.requests.set(id, request);
    this.clearIdleReplyTimer(id);
    this.pendingReplyChunks.delete(id);
    const project = path.basename(info.workspaceRoot) || info.workspaceRoot;
    const text = `🔐 <b>${info.cli.toUpperCase()} đang xin quyền</b> (${this.escapeHtml(project)})\n` +
      `<pre>${this.escapeHtml(screen.slice(-500))}</pre>`;
    try {
      if (menu.kind === 'unknown') {
        // Do not forward the contents of an unrecognized menu.
        await this.sendTelegramMessage(`⚠️ ${this.escapeHtml(project)} · Chưa rõ lựa chọn. Hãy kiểm tra trực tiếp trong TUI.`);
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
        session.inputRevision !== request.revision || session.visibleScreen() !== request.screen) return stale;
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
        [{ text: '✅ Đồng ý' }, { text: '❌ Từ chối' }, { text: '⚙️ Lệnh tắt' }],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  private async sendAgyQuotaReport(): Promise<void> {
    const status = await getAgyAccountStatus(false);
    if (status.accountState === 'not_installed') {
      await this.sendTelegramMessage('⚠️ <b>Agy CLI</b> chưa được cài đặt trên máy chủ.');
      return;
    }
    if (status.accountState === 'logged_out') {
      await this.sendTelegramMessage('⚠️ <b>Agy CLI</b> chưa đăng nhập Google. Hãy mở Agy trên desktop để đăng nhập.');
      return;
    }
    if (status.accountState === 'unavailable') {
      const err = status.error ? `\n<code>${this.escapeHtml(status.error)}</code>` : '';
      await this.sendTelegramMessage(`⚠️ Không thể đọc quota Agy lúc này.${err}`);
      return;
    }
    if (status.quotas.length === 0) {
      const accLine = status.accountEmail ? ` (<code>${this.escapeHtml(status.accountEmail)}</code>)` : '';
      await this.sendTelegramMessage(`ℹ️ Đã đăng nhập Agy${accLine} nhưng chưa có dữ liệu quota.`);
      return;
    }
    const formatReset = (resetAt: string | null, resetState: string): string => {
      if (resetState === 'full') return 'Đầy 100% · Chưa bắt đầu chu kỳ';
      if (resetState === 'ready') return 'Đã tới giờ hồi · Bấm Làm mới';
      if (resetState === 'unknown' || !resetAt) return 'Không rõ';
      const ms = Date.parse(resetAt) - Date.now();
      if (!Number.isFinite(ms) || ms <= 0) return 'Đã tới giờ hồi · Bấm Làm mới';
      const mins = Math.floor(ms / 60000);
      const days = Math.floor(mins / 1440);
      const hrs = Math.floor((mins % 1440) / 60);
      const remMins = mins % 60;
      const d = new Date(resetAt);
      const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (days > 0) return `Hồi sau: ${days}n ${hrs}g (${hhmm})`;
      if (hrs > 0) return `Hồi sau: ${hrs}g ${remMins}p (${hhmm})`;
      return `Hồi sau: ${remMins}p (${hhmm})`;
    };
    const lines = status.quotas.map((q) => {
      const delta = typeof q.deltaPoints === 'number' && q.deltaPoints !== 0
        ? ` (${q.deltaPoints > 0 ? `+${q.deltaPoints}` : q.deltaPoints}%)`
        : '';
      return `• <b>${this.escapeHtml(q.label)}</b>: <code>${q.remainingPct}%</code>${delta} — ${this.escapeHtml(formatReset(q.resetAt, q.resetState))}`;
    });
    const cacheNote = status.fromCache ? ' (cache 60s)' : '';
    const emailLine = status.accountEmail
      ? `👤 Tài khoản: <code>${this.escapeHtml(status.accountEmail)}</code>\n`
      : '';
    await this.sendTelegramMessage(
      `📊 <b>Google Agy Quota</b>${cacheNote}\n` +
        emailLine +
        lines.join('\n') +
        `\nCredits G1: <code>${status.useG1Credits ? 'Bật' : 'Tắt'}</code>`
    );
  }

  private async registerBotCommands(): Promise<void> {
    await this.callTelegram('setMyCommands', {
      commands: [
        { command: 'tabs', description: 'Xem, chuyển, mở mới hoặc tắt tab CLI' },
        { command: 'tail', description: 'Xem 20 dòng cuối màn hình TUI' },
        { command: 'git', description: 'Xem nhanh git status/diff/log (0 token)' },
        { command: 'quota', description: 'Xem quota Google Agy & thời gian hồi' },
        { command: 'shortcuts', description: 'Bảng lệnh tắt dự án & Ctrl+C' },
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
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!res.ok || !data.ok) {
      throw new Error(data.description || `TELEGRAM_HTTP_${res.status}`);
    }
    return data.result as T;
  }

  private escapeHtml(str: string): string {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}
