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

  constructor() {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(REGISTRY_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
        this.entries = Array.isArray(parsed) ? parsed : [];
      }
    } catch {
      this.entries = [];
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(REGISTRY_FILE, JSON.stringify(this.entries, null, 2), 'utf8');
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

  register(sessionId: string, childPid: number): void {
    const childStartTime = getWindowsProcessStartTime(childPid);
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
    const next = this.entries.filter((e) => e.sessionId !== sessionId);
    if (next.length !== this.entries.length) {
      this.entries = next;
      this.save();
    }
  }

  sweepOrphans(): number {
    let killed = 0;
    const remaining: RegisteredProcess[] = [];
    for (const entry of this.entries) {
      if (entry.serverPid !== process.pid && !isProcessAlive(entry.serverPid)) {
        const currentStartTime = getWindowsProcessStartTime(entry.childPid);
        if (currentStartTime && currentStartTime === entry.childStartTime) {
          logger.warn('Killing orphaned child process tree', {
            sessionId: entry.sessionId,
            childPid: entry.childPid,
          });
          killWindowsProcessTree(entry.childPid);
          killed++;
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
