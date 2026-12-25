import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PermissionMode, ReasoningEffort } from '@aiclistudio/shared';
import type { AppConfig } from '../config/config.js';
import { buildWhitelistedPtyEnv } from './envBuilder.js';
import type { PtyCliAdapter } from './PtyCliAdapter.js';
import type { CliAvailability, PtyLaunchConfig, ResumeTarget } from './types.js';

const execFileAsync = promisify(execFile);

export function resolveAgyEntry(): string | null {
  const localAppData = process.env.LOCALAPPDATA || '';
  const defaultExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
  if (fs.existsSync(defaultExe)) return defaultExe;

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, 'agy.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export class AgyAdapter implements PtyCliAdapter {
  readonly id = 'agy' as const;
  readonly supportsModelFlag = true;
  readonly supportsResume = true;
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  async detectAvailability(): Promise<CliAvailability> {
    const exePath = resolveAgyEntry();
    if (!exePath) {
      return { available: false, error: 'Antigravity CLI (agy.exe) not found' };
    }

    try {
      const { stdout } = await execFileAsync(exePath, ['--version'], { timeout: 5000, windowsHide: true });
      const version = stdout.trim();
      const versionWarning = version.includes('1.0.') ? undefined : `Tested with agy 1.0.x, found ${version}`;
      return {
        available: true,
        version: `agy ${version}`,
        path: exePath,
        versionWarning,
      };
    } catch (err) {
      return {
        available: false,
        path: exePath,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  buildPtyLaunchConfig(options: {
    cwd: string;
    model?: string;
    resume?: ResumeTarget;
    permissionMode?: PermissionMode;
    reasoningEffort?: ReasoningEffort;
  }): PtyLaunchConfig {
    const exePath = resolveAgyEntry();
    if (!exePath) {
      throw new Error('Antigravity CLI (agy.exe) is not installed');
    }

    // Keep chat history in xterm even if the user's desktop CLI prefers full screen.
    const cliArgs = ['--settings', JSON.stringify({ altScreenMode: 'never' })];
    if (options.resume?.kind === 'latest') {
      cliArgs.push('--continue');
    } else if (options.resume?.kind === 'id') {
      cliArgs.push('--conversation', options.resume.id);
    }
    if (options.model) {
      cliArgs.push('--model', options.model);
    }
    if (options.permissionMode === 'full-access') {
      cliArgs.push('--dangerously-skip-permissions');
    }
    if (options.reasoningEffort && options.reasoningEffort !== 'default') {
      cliArgs.push('--effort', options.reasoningEffort);
    }

    const env = buildWhitelistedPtyEnv(this.config, ['GEMINI_API_KEY', 'GOOGLE_API_KEY']);
    return {
      command: exePath,
      args: cliArgs,
      cwd: options.cwd,
      env,
    };
  }
}
