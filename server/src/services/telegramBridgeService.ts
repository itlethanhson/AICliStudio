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

export function detectPermissionPrompt(cleanText: string): boolean {
  const tail = cleanText.slice(-500);
  if (!tail.trim()) return false;
  return (
    /\((?:y\/n|yes\/no)\)|\[(?:y\/n|Y\/n|y\/N)\]/i.test(tail) ||
    /\b(?:Allow once|Allow always|Do you want to proceed|Do you want to run|Proceed\?|Continue\?|Approve\?)/i.test(tail) ||
    /❯\s*1\.\s*Yes\b/i.test(tail)
  );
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
  private lastPromptedSessionId: string | null = null;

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
    await this.sendTelegramMessage(
      `✅ <b>AICliStudio</b> kết nối Telegram Bridge thành công!\nBot: @${this.botUsername || 'bot'}`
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
      if (!this.running || !this.config.notifyOnPermission) return;
      const clean = stripAnsiForTelegram(raw);
      if (!clean) return;
      const prev = this.outputBuffers.get(info.sessionId) ?? '';
      const combined = (prev + clean).slice(-2000);
      this.outputBuffers.set(info.sessionId, combined);

      if (detectPermissionPrompt(combined)) {
        const now = Date.now();
        const last = this.lastPromptNotifyAt.get(info.sessionId) ?? 0;
        if (now - last < 8000) return;
        this.lastPromptNotifyAt.set(info.sessionId, now);
        this.lastPromptedSessionId = info.sessionId;
        const snippet = combined.trim().slice(-450);
        void this.sendPermissionAlert(info, snippet).catch((err) => {
          this.lastError = err instanceof Error ? err.message : String(err);
        });
      }
    });

    this.unsubExit = this.sessions.onSessionExit((info, exitCode) => {
      this.outputBuffers.delete(info.sessionId);
      this.lastPromptNotifyAt.delete(info.sessionId);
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
      if (action === 'approve' || action === 'deny') {
        const answer = action === 'approve' ? 'y' : 'n';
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

    if (lower === '/status' || lower === '/sessions') {
      const active = this.sessions.listSessions().filter((s) => s.state === 'running' || s.state === 'detached');
      if (active.length === 0) {
        await this.sendTelegramMessage('ℹ️ Hiện không có phiên CLI nào đang chạy.');
      } else {
        const lines = active.map(
          (s) => `• <code>${s.sessionId.slice(0, 8)}</code> · <b>${s.cli}</b> · ${this.escapeHtml(path.basename(s.workspaceRoot))}`
        );
        await this.sendTelegramMessage(`🟢 <b>Phiên đang chạy (${active.length}):</b>\n${lines.join('\n')}`);
      }
      return;
    }

    if (lower === 'y' || lower === 'yes' || lower === 'n' || lower === 'no') {
      const replyChar = lower.startsWith('y') ? 'y' : 'n';
      const ok = this.sendInputToTargetSession(this.lastPromptedSessionId || undefined, `${replyChar}\r`);
      await this.sendTelegramMessage(
        ok ? `⌨️ Đã gửi <code>${replyChar}</code> tới phiên đang hoạt động.` : '⚠️ Không có phiên CLI nào đang chạy để nhận lệnh.'
      );
      return;
    }

    if (lower.startsWith('/send ')) {
      const payload = text.slice('/send '.length);
      if (payload) {
        const ok = this.sendInputToTargetSession(this.lastPromptedSessionId || undefined, `${payload}\r`);
        await this.sendTelegramMessage(
          ok ? `⌨️ Đã gửi lệnh: <code>${this.escapeHtml(payload)}</code>` : '⚠️ Không có phiên CLI nào đang chạy.'
        );
      }
    }
  }

  private sendInputToTargetSession(preferredSessionId: string | undefined, text: string): boolean {
    let target = preferredSessionId ? this.sessions.getSession(preferredSessionId) : undefined;
    if (!target || (target.state !== 'running' && target.state !== 'detached')) {
      const active = this.sessions.listSessions().find((s) => s.state === 'running' || s.state === 'detached');
      if (active) target = this.sessions.getSession(active.sessionId);
    }
    if (!target || (target.state !== 'running' && target.state !== 'detached')) {
      return false;
    }
    target.writeInput(Buffer.from(text, 'utf8'));
    return true;
  }

  private async sendPermissionAlert(info: PtySessionInfo, snippet: string): Promise<void> {
    const project = path.basename(info.workspaceRoot) || info.workspaceRoot;
    const text =
      `🔐 <b>${info.cli.toUpperCase()} đang xin quyền</b> (${this.escapeHtml(project)})\n` +
      `<pre>${this.escapeHtml(snippet)}</pre>`;

    await this.callTelegram('sendMessage', {
      chat_id: this.config.chatId,
      text,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Đồng ý (y)', callback_data: `approve:${info.sessionId}` },
            { text: '❌ Từ chối (n)', callback_data: `deny:${info.sessionId}` },
          ],
        ],
      },
    });
  }

  private async sendTelegramMessage(htmlText: string): Promise<void> {
    await this.callTelegram('sendMessage', {
      chat_id: this.config.chatId,
      text: htmlText,
      parse_mode: 'HTML',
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
