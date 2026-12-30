export type BuiltinCliId = 'codex' | 'claude' | 'agy';

export const BUILTIN_CLIS: readonly BuiltinCliId[] = ['codex', 'claude', 'agy'];

export type CliId = string;

export const SHELL_LABELS = {
  'shell-powershell': 'Windows PowerShell',
  'shell-cmd': 'Command Prompt',
} as const;

export type ShellCliId = keyof typeof SHELL_LABELS;

export function isShellCli(id: CliId): id is ShellCliId {
  return Object.prototype.hasOwnProperty.call(SHELL_LABELS, id);
}

export type PermissionMode = 'default' | 'full-access';

export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh';

export type SessionState = 'starting' | 'running' | 'detached' | 'closing' | 'exited';

export interface CliQuotaWindow {
  key: 'five_hour' | 'seven_day';
  /** null once the window has reset and no newer number has been reported. */
  usedPercentage: number | null;
  resetsAt: string;
  capturedAt: string;
}

export interface CliTokenTotals {
  messages: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface CliModelUsage extends CliTokenTotals {
  model: string;
}

export interface CliPlan {
  loggedIn: boolean;
  authMethod: string | null;
  email: string | null;
  subscriptionType: string | null;
}

/** CLIs whose own login the settings panel can manage (Agy has a separate flow). */
export type AuthCli = 'claude' | 'codex';

export interface CliLoginState {
  status: 'idle' | 'pending' | 'success' | 'failed';
  /** Sign-in page, for when the browser did not open by itself. */
  url: string | null;
  /** The sign-in page can show a code that must be pasted back. */
  acceptsCode: boolean;
  error: string | null;
}

/** An account that was logged in on this machine, with the last limits seen for it. */
export interface CliSavedAccount {
  id: string;
  email: string;
  subscriptionType: string | null;
  lastSeenAt: string;
  quota: CliQuotaWindow[];
}

export interface CliUsageView {
  plan: CliPlan | null;
  quota: CliQuotaWindow[];
  /** Earlier accounts, without the one in `plan`. */
  accounts: CliSavedAccount[];
  today: CliModelUsage[];
  last7Days: CliModelUsage[];
}

export type ClientMsg =
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'flow'; action: 'pause' | 'resume' }
  | { type: 'ping'; t: number }
  | { type: 'kill' };

export type ServerMsg =
  | {
      type: 'ready';
      sessionId: string;
      state: SessionState;
      cols: number;
      rows: number;
      replayBytes: number;
      /** Windows build hosting ConPTY; xterm needs it to match how that build wraps and resizes. */
      windowsBuild?: number;
    }
  | { type: 'status'; state: SessionState }
  | { type: 'exit'; exitCode: number | null; signal?: string | null }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong'; t: number };

export const WS_CLOSE_CODES = {
  UNAUTHORIZED: 4401,
  FORBIDDEN_ORIGIN_OR_HOST: 4403,
  HEARTBEAT_TIMEOUT: 4408,
  TAKEN_OVER: 4409,
  PAYLOAD_TOO_LARGE: 4413,
  TOO_MANY_CONNECTIONS: 4429,
} as const;

export const PROTOCOL_LIMITS = {
  MAX_WS_PAYLOAD_BYTES: 1024 * 1024, // 1 MiB
  PASTE_CHUNK_BYTES: 64 * 1024, // 64 KiB
  COLS_MIN: 20,
  COLS_MAX: 500,
  ROWS_MIN: 5,
  ROWS_MAX: 200,
  MAX_CONTROL_MSG_PER_SEC: 50,
  HEARTBEAT_INTERVAL_MS: 10_000,
  HEARTBEAT_TIMEOUT_MS: 25_000,
  GRACE_PERIOD_MS: 10 * 60_000, // Keep a detached CLI alive long enough for the client to auto-reconnect
  RING_BUFFER_MAX_BYTES: 1024 * 1024, // 1 MiB
  SERVER_HIGH_WATER_BYTES: 256 * 1024,
  SERVER_LOW_WATER_BYTES: 64 * 1024,
  CLIENT_HIGH_WATER_BYTES: 128 * 1024,
  CLIENT_LOW_WATER_BYTES: 32 * 1024,
} as const;

export function isValidResize(cols: unknown, rows: unknown): boolean {
  return (
    typeof cols === 'number' &&
    typeof rows === 'number' &&
    Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    cols >= PROTOCOL_LIMITS.COLS_MIN &&
    cols <= PROTOCOL_LIMITS.COLS_MAX &&
    rows >= PROTOCOL_LIMITS.ROWS_MIN &&
    rows <= PROTOCOL_LIMITS.ROWS_MAX
  );
}

export function parseClientMsg(raw: string): ClientMsg | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || typeof obj.type !== 'string') return null;

    switch (obj.type) {
      case 'resize':
        if (isValidResize(obj.cols, obj.rows)) {
          return { type: 'resize', cols: obj.cols as number, rows: obj.rows as number };
        }
        return null;
      case 'flow':
        if (obj.action === 'pause' || obj.action === 'resume') {
          return { type: 'flow', action: obj.action };
        }
        return null;
      case 'ping':
        if (typeof obj.t === 'number' && Number.isFinite(obj.t)) {
          return { type: 'ping', t: obj.t };
        }
        return null;
      case 'kill':
        return { type: 'kill' };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Normalize a workspace path or file:// URI consistently across server and client.
 * Handles Windows drive letters (encoded %3A or plain :), UNC paths, slashes, trailing slashes,
 * and case-insensitivity on Windows paths while preserving Unicode and spaces.
 */
export function normalizeWorkspacePath(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';

  let value = trimmed;
  if (/^file:\/\//i.test(value)) {
    // file:///D:/foo -> D:/foo ; file://server/share -> //server/share
    if (/^file:\/\/\//i.test(value)) {
      value = value.replace(/^file:\/\/\//i, '');
    } else {
      value = '//' + value.replace(/^file:\/\//i, '');
    }
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep raw string if malformed percent-encoding
    }
  }

  value = value.replace(/\\/g, '/');

  // Strip trailing slashes while preserving root ("/" or "d:/")
  while (value.length > 1 && value.endsWith('/') && !/^[a-z]:\/$/i.test(value)) {
    value = value.slice(0, -1);
  }

  // Windows drive paths (e.g. D:/foo) and UNC paths (//server/share) are case-insensitive
  if (/^[a-z]:(?:\/|$)/i.test(value) || value.startsWith('//')) {
    value = value.toLowerCase();
  }

  return value;
}

export * from './permissionMenu.js';
export * from './enterDelay.js';
export * from './terminalActivity.js';
export * from './sessionInsights.js';
