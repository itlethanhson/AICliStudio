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

  perf(op: string, durationMs: number, meta?: Record<string, unknown>): void {
    const rounded = Math.round(durationMs);
    const level = rounded >= 500 ? 'WARN' : 'INFO';
    this.write(level, `PERF ${op}`, { op, durationMs: rounded, ...meta });
  }

  readLogs(limit = 200): Array<{ ts: string; level: string; message: string; [key: string]: unknown }> {
    const max = Math.max(1, Math.min(1000, limit));
    const files: string[] = [];
    const rotated = `${this.logFile}.1`;
    if (fs.existsSync(rotated)) files.push(rotated);
    if (fs.existsSync(this.logFile)) files.push(this.logFile);
    const parsed: Array<{ ts: string; level: string; message: string; [key: string]: unknown }> = [];
    for (const fp of files) {
      try {
        const content = fs.readFileSync(fp, 'utf8');
        for (const line of content.split(/\r?\n/)) {
          const t = line.trim();
          if (!t) continue;
          try {
            const obj = JSON.parse(t) as { ts?: string; level?: string; message?: string };
            if (obj && typeof obj.message === 'string') {
              parsed.push({
                ts: obj.ts || '',
                level: obj.level || 'INFO',
                message: obj.message,
                ...obj,
              });
            }
          } catch {
            // Skip malformed log line
          }
        }
      } catch {
        // Ignore read failure
      }
    }
    return parsed.slice(-max).reverse();
  }

  clearLogs(): void {
    try {
      if (fs.existsSync(this.logFile)) fs.writeFileSync(this.logFile, '', 'utf8');
      const rotated = `${this.logFile}.1`;
      if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
    } catch {
      // Ignore clear failure
    }
  }
}

export const logger = new Logger();
