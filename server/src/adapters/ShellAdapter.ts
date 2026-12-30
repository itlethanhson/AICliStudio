import fs from 'node:fs';
import path from 'node:path';
import { SHELL_LABELS, type ShellCliId } from '@aiclistudio/shared';
import { BASE_ENV_WHITELIST } from '../config/config.js';
import type { PtyCliAdapter } from './PtyCliAdapter.js';
import type { CliAvailability, PtyLaunchConfig } from './types.js';

export class ShellAdapter implements PtyCliAdapter {
  readonly supportsModelFlag = false;
  readonly supportsResume = false;

  constructor(readonly id: ShellCliId) {}

  private executable(): string | undefined {
    const windows = process.env.SystemRoot || process.env.windir;
    if (process.platform !== 'win32' || !windows) return undefined;
    const name = this.id === 'shell-powershell'
      ? 'WindowsPowerShell/v1.0/powershell.exe'
      : 'cmd.exe';
    const command = path.join(windows, 'System32', name);
    return fs.existsSync(command) ? command : undefined;
  }

  async detectAvailability(): Promise<CliAvailability> {
    const command = this.executable();
    return command
      ? { available: true, path: command, version: SHELL_LABELS[this.id] }
      : { available: false, error: 'Không tìm thấy shell trên Windows.' };
  }

  buildPtyLaunchConfig({ cwd }: { cwd: string }): PtyLaunchConfig {
    const command = this.executable();
    if (!command) throw new Error('SHELL_NOT_AVAILABLE');
    const env: Record<string, string> = {};
    for (const key of BASE_ENV_WHITELIST) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    env.TERM = 'xterm-256color';
    return {
      command,
      args: this.id === 'shell-powershell' ? ['-NoLogo'] : ['/d'],
      cwd,
      env,
    };
  }
}
