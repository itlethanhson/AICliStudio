import fs from 'node:fs';
import path from 'node:path';
import { RUN_DIR } from '../config/config.js';
import { logger } from '../logger/logger.js';
import { getWindowsProcessStartTime, isProcessAlive, killWindowsProcessTree } from './windowsSpawn.js';

interface RegisteredProcess {
  sessionId: string;
  serverPid: number;
  childPid: number;
  childStartTime: string;
}

const REGISTRY_FILE = path.join(RUN_DIR, 'sessions.json');
const LOCK_FILE = path.join(RUN_DIR, 'server.lock');

export class ProcessRegistry {
  private entries: RegisteredProcess[] = [];

  private readonly pending = new Map<string, symbol>();

  constructor(private readonly file = REGISTRY_FILE) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.entries = Array.isArray(parsed) ? parsed : [];
      }
    } catch {
      this.entries = [];
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.entries, null, 2), 'utf8');
    } catch (err) {
      logger.warn('Failed to persist process registry', { error: String(err) });
    }
  }

  acquireServerLock(): { ok: true } | { ok: false; existingPid: number } {
    if (fs.existsSync(LOCK_FILE)) {
      try {
        const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
        if (pid && pid !== process.pid && isProcessAlive(pid)) {
          return { ok: false, existingPid: pid };
        }
      } catch {
        // Stale lock
      }
    }
    fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
    return { ok: true };
  }

  releaseServerLock(): void {
    try {
      if (fs.existsSync(LOCK_FILE)) {
        const pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
        if (pid === process.pid) fs.unlinkSync(LOCK_FILE);
      }
    } catch {
      // Ignore
    }
  }

  async register(sessionId: string, childPid: number): Promise<void> {
    const request = Symbol();
    this.pending.set(sessionId, request);
    const childStartTime = await getWindowsProcessStartTime(childPid);
    if (this.pending.get(sessionId) !== request) return;
    this.pending.delete(sessionId);
    if (!childStartTime) return;
    this.entries = this.entries.filter((e) => e.sessionId !== sessionId);
    this.entries.push({
      sessionId,
      serverPid: process.pid,
      childPid,
      childStartTime,
    });
    this.save();
  }

  unregister(sessionId: string): void {
    this.pending.delete(sessionId);
    const next = this.entries.filter((e) => e.sessionId !== sessionId);
    if (next.length !== this.entries.length) {
      this.entries = next;
      this.save();
    }
  }

  async sweepOrphans(): Promise<number> {
    let killed = 0;
    const remaining: RegisteredProcess[] = [];
    for (const entry of this.entries) {
      if (entry.serverPid !== process.pid && !isProcessAlive(entry.serverPid)) {
        const currentStartTime = await getWindowsProcessStartTime(entry.childPid);
        if (currentStartTime && currentStartTime === entry.childStartTime) {
          logger.warn('Killing orphaned child process tree', {
            sessionId: entry.sessionId,
            childPid: entry.childPid,
          });
          if (await killWindowsProcessTree(entry.childPid)) killed++;
          else if (isProcessAlive(entry.childPid)) remaining.push(entry);
        } else if (!currentStartTime && isProcessAlive(entry.childPid)) {
          remaining.push(entry);
        }
        continue;
      }
      remaining.push(entry);
    }
    this.entries = remaining;
    this.save();
    return killed;
  }
}
