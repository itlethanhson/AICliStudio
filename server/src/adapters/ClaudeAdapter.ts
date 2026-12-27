import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PermissionMode, ReasoningEffort } from '@aiclistudio/shared';
import type { AppConfig } from '../config/config.js';
import { prepareClaudeStatusLineSettings } from '../services/claudeUsageService.js';
import { buildWhitelistedPtyEnv } from './envBuilder.js';
import type { PtyCliAdapter } from './PtyCliAdapter.js';
import type { CliAvailability, PtyLaunchConfig, ResumeTarget } from './types.js';

const execFileAsync = promisify(execFile);

export function resolveClaudeEntry(): { mode: 'exe' | 'ps1'; targetPath: string } | null {
  const appData = process.env.APPDATA || '';
  const npmDir = path.join(appData, 'npm');
  const nativeExe = path.join(npmDir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (fs.existsSync(nativeExe)) {
    return { mode: 'exe', targetPath: nativeExe };
  }
  const ps1 = path.join(npmDir, 'claude.ps1');
  if (fs.existsSync(ps1)) {
    return { mode: 'ps1', targetPath: ps1 };
  }
  return null;
}

export class ClaudeAdapter implements PtyCliAdapter {
  readonly id = 'claude' as const;
  readonly supportsModelFlag = true;
  readonly supportsResume = true;
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  async detectAvailability(): Promise<CliAvailability> {
    const resolved = resolveClaudeEntry();
    if (!resolved) {
      return { available: false, error: 'Claude Code CLI not found in %APPDATA%\\npm' };
    }

    try {
      const cmd = resolved.mode === 'exe' ? resolved.targetPath : 'powershell.exe';
      const args =
        resolved.mode === 'exe'
          ? ['--version']
          : ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, '--version'];

      const { stdout } = await execFileAsync(cmd, args, { timeout: 5000, windowsHide: true });
      const version = stdout.trim();
      const versionWarning = version.includes('2.1.') ? undefined : `Tested with Claude Code 2.1.x, found ${version}`;
      return {
        available: true,
        version,
        path: resolved.targetPath,
        versionWarning,
      };
    } catch (err) {
      return {
        available: false,
        path: resolved.targetPath,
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
    const resolved = resolveClaudeEntry();
    if (!resolved) {
      throw new Error('Claude Code CLI is not installed');
    }

    const cliArgs: string[] = [];
    if (options.resume?.kind === 'latest') {
      cliArgs.push('--continue');
    } else if (options.resume?.kind === 'id') {
      cliArgs.push('--resume', options.resume.id);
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
    const statusLineSettings = prepareClaudeStatusLineSettings(options.cwd);
    if (statusLineSettings) {
      cliArgs.push('--settings', statusLineSettings);
    }

    const env = buildWhitelistedPtyEnv(this.config, [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CONFIG_DIR',
      'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN',
    ]);
    // Claude's fullscreen renderer leaves no scrollback, and ConPTY on Windows 10 also drops its
    // mouse-tracking sequences, so the web terminal could neither show a scrollbar nor scroll.
    env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN ??= '1';
    if (resolved.mode === 'exe') {
      return {
        command: resolved.targetPath,
        args: cliArgs,
        cwd: options.cwd,
        env,
      };
    }

    return {
      command: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, ...cliArgs],
      cwd: options.cwd,
      env,
    };
  }
}
