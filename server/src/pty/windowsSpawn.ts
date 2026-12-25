import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import pty, { type IPty } from 'node-pty';
import type { PtyLaunchConfig } from '../adapters/types.js';

const execFileAsync = promisify(execFile);

export function spawnWindowsPty(config: PtyLaunchConfig, cols: number, rows: number): IPty {
  const proc = pty.spawn(config.command, config.args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: config.cwd,
    env: config.env,
    useConpty: true,
    useConptyDll: process.platform === 'win32',
  });
  if (process.platform === 'win32') {
    // node-pty's DLL path can leave the conout worker listening after the final data event.
    const agent = (proc as IPty & {
      _agent?: { _conoutSocketWorker?: { dispose(): void } };
    })._agent;
    proc.onExit(() => agent?._conoutSocketWorker?.dispose?.());
  }
  return proc;
}

export async function getWindowsProcessStartTime(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToString('o')`],
      { encoding: 'utf8', timeout: 3000, windowsHide: true }
    );
    return stdout.trim() || null;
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

export async function killWindowsProcessTree(pid: number): Promise<boolean> {
  try {
    await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
