import { execFileSync, spawnSync } from 'node:child_process';
import pty, { type IPty } from 'node-pty';
import type { PtyLaunchConfig } from '../adapters/types.js';

export function spawnWindowsPty(config: PtyLaunchConfig, cols: number, rows: number): IPty {
  return pty.spawn(config.command, config.args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: config.cwd,
    env: config.env,
    useConpty: true,
  });
}

export function getWindowsProcessStartTime(pid: number): string | null {
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToString('o')`],
      { encoding: 'utf8', timeout: 3000, windowsHide: true }
    ).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function killWindowsProcessTree(pid: number): void {
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
  } catch {
    // Ignore if already exited
  }
}
