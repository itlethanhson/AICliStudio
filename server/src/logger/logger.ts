import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const SECRET_KEY_RE = /(key|token|secret|password|auth|credential)/i;
const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB rotation

export function redactValue(key: string, val: unknown): unknown {
  if (SECRET_KEY_RE.test(key)) {
    return '[REDACTED]';
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = redactValue(k, v);
    }
    return out;
  }
  return val;
}

export class Logger {
  private readonly logFile: string;

  constructor(logDir?: string) {
    const baseDir = logDir ?? path.join(os.homedir(), '.aiclistudio', 'logs');
    fs.mkdirSync(baseDir, { recursive: true });
    this.logFile = path.join(baseDir, 'server.log');
  }

  private rotateIfNeeded(): void {
    try {
      if (fs.existsSync(this.logFile)) {
        const stat = fs.statSync(this.logFile);
        if (stat.size >= MAX_LOG_SIZE_BYTES) {
          const rotated = `${this.logFile}.1`;
          if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
          fs.renameSync(this.logFile, rotated);
        }
      }
    } catch {
      // Ignore rotation errors to avoid crashing server
    }
  }

  private write(level: 'INFO' | 'WARN' | 'ERROR' | 'SECURITY', message: string, meta?: Record<string, unknown>): void {
    this.rotateIfNeeded();
    const entry = {
      ts: new Date().toISOString(),
      level,
      message,
      ...(meta ? (redactValue('meta', meta) as Record<string, unknown>) : {}),
    };
    const line = JSON.stringify(entry) + '\n';
    try {
      fs.appendFileSync(this.logFile, line, 'utf8');
    } catch {
      // Fallback silently
    }
    if (level === 'ERROR' || level === 'SECURITY') {
      console.error(`[${level}] ${message}`);
    }
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.write('INFO', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.write('WARN', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.write('ERROR', message, meta);
  }

  security(message: string, meta?: Record<string, unknown>): void {
    this.write('SECURITY', message, meta);
  }
}

export const logger = new Logger();
