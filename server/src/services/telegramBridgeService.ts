import fs from 'node:fs';
import path from 'node:path';
import { APP_DATA_DIR } from '../config/config.js';
import type { PtySessionInfo, PtySessionManager } from '../pty/PtySessionManager.js';
import { logger } from '../logger/logger.js';

export const TELEGRAM_CONFIG_FILE = path.join(APP_DATA_DIR, 'telegram.json');

export interface TelegramBridgeConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  notifyOnPermission: boolean;
  notifyOnComplete: boolean;
}

export interface TelegramBridgeStatus {
  enabled: boolean;
  running: boolean;
  botTokenConfigured: boolean;
  botTokenMasked: string;
  chatId: string;
  notifyOnPermission: boolean;
  notifyOnComplete: boolean;
  botUsername: string | null;
  lastError: string | null;
}

const DEFAULT_TELEGRAM_CONFIG: TelegramBridgeConfig = {
  enabled: false,
  botToken: '',
  chatId: '',
  notifyOnPermission: true,
  notifyOnComplete: true,
};

export function stripAnsiForTelegram(raw: string): string {
  return raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r/g, '');
}

export type PermissionPromptKind = 'yn' | 'numbered';

export function detectPromptKind(cleanText: string): PermissionPromptKind | null {
  const tail = cleanText.slice(-500);
  if (!tail.trim()) return null;
  if (/❯\s*1\.\s*Yes\b/i.test(tail) || /\b1\.\s*Yes\b[\s\S]{0,120}\b2\.\s*No\b/i.test(tail)) {
    return 'numbered';
  }
  if (
    /\((?:y\/n|yes\/no)\)|\[(?:y\/n|Y\/n|y\/N)\]/i.test(tail) ||
    /\b(?:Allow once|Allow always|Do you want to proceed|Do you want to run|Proceed\?|Continue\?|Approve\?)/i.test(tail)
  ) {
    return 'yn';
  }
  return null;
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

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat?: { id: number | string };
    text?: string;
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat?: { id: number | string } };
  };
}

export class TelegramBridgeService {
  private readonly configPath: string;
  private readonly sessions: PtySessionManager;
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
  private readonly lastPromptNotifyAt = new Map<string, number>();
  private readonly sessionPromptKind = new Map<string, PermissionPromptKind>();
  private readonly awaitingReplySessions = new Set<string>();
  private readonly pendingReplyChunks = new Map<string, string>();
  private readonly idleReplyTimers = new Map<string, NodeJS.Timeout>();
  private lastPromptedSessionId: string | null = null;
  private selectedSessionId: string | null = null;

  constructor(sessions: PtySessionManager, configPath = TELEGRAM_CONFIG_FILE) {
    this.sessions = sessions;
    this.configPath = configPath;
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
        return { ...DEFAULT_TELEGRAM_CONFIG };
      }
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as Partial<TelegramBridgeConfig>;
      return {
        enabled: Boolean(raw.enabled),
        botToken: typeof raw.botToken === 'string' ? raw.botToken.trim() : '',
        chatId: typeof raw.chatId === 'string' || typeof raw.chatId === 'number' ? String(raw.chatId).trim() : '',
        notifyOnPermission: raw.notifyOnPermission !== false,
        notifyOnComplete: raw.notifyOnComplete !== false,
      };
    } catch {
      return { ...DEFAULT_TELEGRAM_CONFIG };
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
      `✅ <b>AICliStudio</b> kết nối Telegram Bridge thành công!\nBot: @${this.botUsername || 'bot'}\nĐã bật <b>≡ Menu</b> & bàn phím thao tác nhanh bên dưới.`,
      this.buildQuickReplyKeyboard()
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
      const clean = stripAnsiForTelegram(raw);
      if (!clean) return;
      const prev = this.outputBuffers.get(info.sessionId) ?? '';
      const combined = (prev + clean).slice(-6000);
      this.outputBuffers.set(info.sessionId, combined);

      if (this.running && this.awaitingReplySessions.has(info.sessionId)) {
        const prevReply = this.pendingReplyChunks.get(info.sessionId) ?? '';
        this.pendingReplyChunks.set(info.sessionId, (prevReply + raw).slice(-16_000));
        this.scheduleIdleReplyFlush(info);
      }

      if (!this.running || !this.config.notifyOnPermission) return;

      const kind = detectPromptKind(combined);
      if (kind) {
        const now = Date.now();
        const last = this.lastPromptNotifyAt.get(info.sessionId) ?? 0;
        if (now - last < 8000) return;
        this.lastPromptNotifyAt.set(info.sessionId, now);
        this.sessionPromptKind.set(info.sessionId, kind);
        this.lastPromptedSessionId = info.sessionId;
        this.clearIdleReplyTimer(info.sessionId);
        this.pendingReplyChunks.delete(info.sessionId);
        const snippet = combined.trim().slice(-500);
        void this.sendPermissionAlert(info, snippet, kind).catch((err) => {
          this.lastError = err instanceof Error ? err.message : String(err);
        });
      }
    });

    this.unsubExit = this.sessions.onSessionExit((info, exitCode) => {
      this.clearIdleReplyTimer(info.sessionId);
      this.awaitingReplySessions.delete(info.sessionId);
      this.pendingReplyChunks.delete(info.sessionId);
      this.outputBuffers.delete(info.sessionId);
      this.lastPromptNotifyAt.delete(info.sessionId);
      this.sessionPromptKind.delete(info.sessionId);
      if (this.selectedSessionId === info.sessionId) this.selectedSessionId = null;
      if (this.lastPromptedSessionId === info.sessionId) this.lastPromptedSessionId = null;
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

  private async handleUpdate(upd: TelegramUpdate): Promise<void> {
    if (upd.callback_query) {
      const cb = upd.callback_query;
      const chatId = cb.message?.chat?.id;
      if (String(chatId ?? '') !== this.config.chatId) return;

      const data = cb.data || '';
      const [action, sessionId] = data.split(':');
      if (action === 'use' && sessionId) {
        const target = this.sessions.getSession(sessionId);
        if (!target || (target.state !== 'running' && target.state !== 'detached')) {
          await this.callTelegram('answerCallbackQuery', {
            callback_query_id: cb.id,
            text: 'Phiên này đã kết thúc',
          }).catch(() => {});
          return;
        }
        this.selectedSessionId = target.sessionId;
        const project = path.basename(target.workspaceRoot) || target.workspaceRoot;
        await this.callTelegram('answerCallbackQuery', {
          callback_query_id: cb.id,
          text: `Đã chọn ${target.cli} (${target.sessionId.slice(0, 8)})`,
        }).catch(() => {});
        await this.sendTelegramMessage(
          `🎯 Đã chuyển đích điều khiển sang <b>${target.cli.toUpperCase()}</b> (${this.escapeHtml(project)} · <code>${target.sessionId.slice(0, 8)}</code>)`
        ).catch(() => {});
        return;
      }
      if (action === 'tail' && sessionId) {
        await this.callTelegram('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
        await this.sendSessionTail(sessionId, 20);
        return;
      }
      if (action === 'approve' || action === 'deny' || action === 'approve_num' || action === 'deny_num') {
        const answer =
          action === 'approve_num'
            ? '1'
            : action === 'deny_num'
              ? '2'
              : action === 'approve'
                ? 'y'
                : 'n';
        const ok = this.sendInputToTargetSession(sessionId, `${answer}\r`);
        await this.callTelegram('answerCallbackQuery', {
          callback_query_id: cb.id,
          text: ok ? `Đã gửi "${answer}" vào terminal` : 'Không tìm thấy phiên đang chạy',
        }).catch(() => {});
        if (ok) {
          await this.sendTelegramMessage(`⌨️ Đã gửi <code>${answer}</code> tới phiên <code>${(sessionId || '').slice(0, 8)}</code>`).catch(() => {});
        }
      }
      return;
    }

    const msg = upd.message;
    if (!msg || !msg.text) return;
    if (String(msg.chat?.id ?? '') !== this.config.chatId) return;

    const text = msg.text.trim();
    const lower = text.toLowerCase();

    if (lower === '/help' || lower === '/start' || lower === '/menu' || text === '❓ Trợ giúp') {
      await this.sendTelegramMessage(
        `🤖 <b>AICliStudio Remote Menu</b>\n` +
          `• <code>/status</code> — Xem các phiên CLI đang chạy & bấm chọn tab\n` +
          `• <code>/use &lt;mã_phiên&gt;</code> — Ghim tab CLI đích (vd: <code>/use a1b2c3d4</code>)\n` +
          `• <code>/tail</code> (hoặc <code>/tail 30</code>) — Xem 20 dòng cuối TUI\n` +
          `• <code>y</code> / <code>n</code> hoặc <code>1</code> / <code>2</code> — Trả lời prompt xin quyền\n` +
          `• <code>/send &lt;lệnh&gt;</code> — Gửi lệnh bất kỳ vào TUI\n` +
          `• <code>/menu</code> — Hiện lại bàn phím nút bấm nhanh`,
        this.buildQuickReplyKeyboard()
      );
      return;
    }

    if (lower === '/status' || lower === '/sessions' || text === '🟢 Phiên (/status)') {
      const active = this.sessions.listSessions().filter((s) => s.state === 'running' || s.state === 'detached');
      if (active.length === 0) {
        await this.sendTelegramMessage('ℹ️ Hiện không có phiên CLI nào đang chạy.');
      } else {
        const currentTarget = this.resolveTargetSession();
        const lines = active.map((s) => {
          const isTarget = currentTarget?.sessionId === s.sessionId;
          const marker = isTarget ? ' 🎯' : '';
          return `• <code>${s.sessionId.slice(0, 8)}</code> · <b>${s.cli}</b> · ${this.escapeHtml(path.basename(s.workspaceRoot))}${marker}`;
        });
        const keyboard = active.map((s) => {
          const proj = path.basename(s.workspaceRoot) || s.workspaceRoot;
          const shortId = s.sessionId.slice(0, 8);
          return [
            { text: `🎯 Chọn ${s.cli} (${proj} · ${shortId})`, callback_data: `use:${s.sessionId}` },
            { text: '📺 Tail', callback_data: `tail:${s.sessionId}` },
          ];
        });
        await this.callTelegram('sendMessage', {
          chat_id: this.config.chatId,
          text: `🟢 <b>Phiên đang chạy (${active.length}):</b>\n${lines.join('\n')}`,
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: keyboard },
        });
      }
      return;
    }

    if (lower === '/use' || lower.startsWith('/use ')) {
      const arg = text.slice('/use'.length).trim().toLowerCase();
      if (!arg) {
        this.selectedSessionId = null;
        await this.sendTelegramMessage('🔄 Đã bỏ ghim phiên. Bot sẽ tự động gửi vào phiên hỏi quyền gần nhất.');
        return;
      }
      const active = this.sessions.listSessions().filter((s) => s.state === 'running' || s.state === 'detached');
      const matched = active.find((s) => s.sessionId.toLowerCase().startsWith(arg));
      if (!matched) {
        await this.sendTelegramMessage(`⚠️ Không tìm thấy phiên nào khớp với mã <code>${this.escapeHtml(arg)}</code>. Gõ <code>/status</code> để xem danh sách.`);
        return;
      }
      this.selectedSessionId = matched.sessionId;
      const proj = path.basename(matched.workspaceRoot) || matched.workspaceRoot;
      await this.sendTelegramMessage(
        `🎯 Đã chọn đích điều khiển: <b>${matched.cli.toUpperCase()}</b> (${this.escapeHtml(proj)} · <code>${matched.sessionId.slice(0, 8)}</code>)`
      );
      return;
    }

    if (lower === '/tail' || lower.startsWith('/tail ') || text === '📺 Xem log (/tail)') {
      const argStr = text === '📺 Xem log (/tail)' ? '' : text.slice('/tail'.length).trim();
      let lineCount = 20;
      let explicitId: string | undefined;
      if (argStr) {
        if (/^\d+$/.test(argStr)) {
          lineCount = Math.min(40, Math.max(1, Number.parseInt(argStr, 10)));
        } else {
          const active = this.sessions.listSessions().filter((s) => s.state === 'running' || s.state === 'detached');
          const matched = active.find((s) => s.sessionId.toLowerCase().startsWith(argStr.toLowerCase()));
          explicitId = matched?.sessionId;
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
      lower === '1' ||
      lower === '2' ||
      text === '✅ Đồng ý (y)' ||
      text === '❌ Từ chối (n)' ||
      text === '✅ Chọn 1' ||
      text === '❌ Chọn 2'
    ) {
      const replyChar =
        text === '✅ Đồng ý (y)'
          ? 'y'
          : text === '❌ Từ chối (n)'
            ? 'n'
            : text === '✅ Chọn 1'
              ? '1'
              : text === '❌ Chọn 2'
                ? '2'
                : lower === '1' || lower === '2'
                  ? lower
                  : lower.startsWith('y')
                    ? 'y'
                    : 'n';
      const ok = this.sendInputToTargetSession(undefined, `${replyChar}\r`);
      await this.sendTelegramMessage(
        ok ? `⌨️ Đã gửi <code>${replyChar}</code> tới phiên đang hoạt động.` : '⚠️ Không có phiên CLI nào đang chạy để nhận lệnh.'
      );
      return;
    }

    if (lower.startsWith('/send ')) {
      const payload = text.slice('/send '.length);
      if (payload) {
        const sent = this.sendInputToTargetSession(undefined, `${payload}\r`);
        await this.sendTelegramMessage(
          sent
            ? `💬 Đã gửi tới <b>${sent.cli.toUpperCase()}</b> (<code>${sent.sessionId.slice(0, 8)}</code>): <code>${this.escapeHtml(payload)}</code>\n<i>Đang chờ AI phản hồi...</i>`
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
          : '⚠️ Hiện không có phiên CLI nào đang chạy. Hãy mở CLI trên AICliStudio rồi chọn bằng /status.'
      );
    }
  }

  private async sendSessionTail(preferredSessionId: string | undefined, lineCount: number): Promise<void> {
    const target = this.resolveTargetSession(preferredSessionId);
    if (!target) {
      await this.sendTelegramMessage('⚠️ Hiện không có phiên CLI nào đang chạy.');
      return;
    }
    const rawBuf = this.outputBuffers.get(target.sessionId) ?? '';
    const lines = rawBuf
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) {
      await this.sendTelegramMessage(`ℹ️ Phiên <code>${target.sessionId.slice(0, 8)}</code> chưa có output mới.`);
      return;
    }
    const tailText = lines.slice(-lineCount).join('\n').slice(-3400);
    await this.sendTelegramMessage(
      `📺 <b>${target.cli.toUpperCase()}</b> (<code>${target.sessionId.slice(0, 8)}</code> · ${lineCount} dòng cuối)\n<pre>${this.escapeHtml(tailText)}</pre>`
    );
  }

  private resolveTargetSession(preferredSessionId?: string) {
    const candidates = [preferredSessionId, this.selectedSessionId, this.lastPromptedSessionId].filter(
      (id): id is string => Boolean(id)
    );
    for (const id of candidates) {
      const candidate = this.sessions.getSession(id);
      if (candidate && (candidate.state === 'running' || candidate.state === 'detached')) {
        return candidate;
      }
    }
    const active = this.sessions.listSessions().find((s) => s.state === 'running' || s.state === 'detached');
    if (active) {
      const fallback = this.sessions.getSession(active.sessionId);
      if (fallback && (fallback.state === 'running' || fallback.state === 'detached')) {
        return fallback;
      }
    }
    return null;
  }

  private sendInputToTargetSession(preferredSessionId: string | undefined, text: string): PtySessionInfo | null {
    const target = this.resolveTargetSession(preferredSessionId);
    if (!target) return null;
    this.armReplyWatcher(target.sessionId);
    target.writeInput(Buffer.from(text, 'utf8'));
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
      if (!this.running || !this.awaitingReplySessions.has(info.sessionId)) return;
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

  private async sendPermissionAlert(
    info: PtySessionInfo,
    snippet: string,
    kind: PermissionPromptKind
  ): Promise<void> {
    const project = path.basename(info.workspaceRoot) || info.workspaceRoot;
    const text =
      `🔐 <b>${info.cli.toUpperCase()} đang xin quyền</b> (${this.escapeHtml(project)})\n` +
      `<pre>${this.escapeHtml(snippet)}</pre>`;

    const buttons =
      kind === 'numbered'
        ? [
            { text: '✅ Chọn 1 (Yes)', callback_data: `approve_num:${info.sessionId}` },
            { text: '❌ Chọn 2 (No)', callback_data: `deny_num:${info.sessionId}` },
          ]
        : [
            { text: '✅ Đồng ý (y)', callback_data: `approve:${info.sessionId}` },
            { text: '❌ Từ chối (n)', callback_data: `deny:${info.sessionId}` },
          ];

    await this.callTelegram('sendMessage', {
      chat_id: this.config.chatId,
      text,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [buttons],
      },
    });
  }

  private buildQuickReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🟢 Phiên (/status)' }, { text: '📺 Xem log (/tail)' }],
        [{ text: '✅ Đồng ý (y)' }, { text: '❌ Từ chối (n)' }],
        [{ text: '✅ Chọn 1' }, { text: '❌ Chọn 2' }, { text: '❓ Trợ giúp' }],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  private async registerBotCommands(): Promise<void> {
    await this.callTelegram('setMyCommands', {
      commands: [
        { command: 'status', description: 'Xem & chọn tab CLI đang chạy' },
        { command: 'tail', description: 'Xem 20 dòng cuối màn hình TUI' },
        { command: 'use', description: 'Ghim tab CLI theo mã (vd: /use a1b2)' },
        { command: 'send', description: 'Gửi lệnh vào TUI (/send <nội dung>)' },
        { command: 'menu', description: 'Hiện bàn phím nút bấm nhanh' },
        { command: 'help', description: 'Xem hướng dẫn lệnh' },
      ],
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
