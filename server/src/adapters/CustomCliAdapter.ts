import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PermissionMode, ReasoningEffort } from '@aiclistudio/shared';
import type { AppConfig } from '../config/config.js';
import type { CustomCliDefinition } from '../services/customCliService.js';
import { buildWhitelistedPtyEnv } from './envBuilder.js';
import type { PtyCliAdapter } from './PtyCliAdapter.js';
import type { CliAvailability, PtyLaunchConfig, ResumeTarget } from './types.js';

const execFileAsync = promisify(execFile);

export function resolveCustomExecutable(command: string): string | null {
  const clean = command.trim();
  if (!clean) return null;
  if (path.isAbsolute(clean) || clean.includes('\\') || clean.includes('/')) {
    return fs.existsSync(clean) ? clean : null;
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${clean}${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export class CustomCliAdapter implements PtyCliAdapter {
  readonly id: string;
  readonly supportsModelFlag: boolean;
  readonly supportsResume = false;
  readonly definition: CustomCliDefinition;
  private readonly config: AppConfig;

  constructor(definition: CustomCliDefinition, config: AppConfig) {
    this.definition = definition;
    this.id = definition.id;
    this.supportsModelFlag = Boolean(definition.modelFlag);
    this.config = config;
  }

  async detectAvailability(): Promise<CliAvailability> {
    const resolved = resolveCustomExecutable(this.definition.command);
    if (!resolved) {
      return {
        available: false,
        error: `Không tìm thấy lệnh "${this.definition.command}"`,
      };
    }

    const testArgs = this.definition.testArgs.length > 0 ? this.definition.testArgs : ['--version'];
    try {
      const lower = resolved.toLowerCase();
      let execBin = resolved;
      let execArgs = testArgs;
      if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
        execBin = process.env.ComSpec || 'cmd.exe';
        execArgs = ['/d', '/c', resolved, ...testArgs];
      } else if (process.platform === 'win32' && lower.endsWith('.ps1')) {
        execBin = 'powershell.exe';
        execArgs = ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', resolved, ...testArgs];
      }
      const { stdout, stderr } = await execFileAsync(execBin, execArgs, {
        timeout: 4000,
        windowsHide: true,
      });
      const version = (stdout || stderr || '').split(/\r?\n/)[0]?.trim() || this.definition.name;
      return {
        available: true,
        version: version.slice(0, 64),
        path: resolved,
      };
    } catch {
      // Executable exists on disk even if --version isn't supported
      return {
        available: true,
        version: this.definition.name,
        path: resolved,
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
    const resolved = resolveCustomExecutable(this.definition.command) || this.definition.command;
    const args = [...this.definition.args];
    const effectiveModel = options.model?.trim() || this.definition.defaultModel;
    if (this.definition.modelFlag && effectiveModel) {
      args.push(this.definition.modelFlag, effectiveModel);
    }

    const baseEnv = buildWhitelistedPtyEnv(this.config);
    const mergedEnv: Record<string, string> = {
      ...baseEnv,
      ...this.definition.envVars,
    };

    const lower = resolved.toLowerCase();
    if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
      return {
        command: process.env.ComSpec || 'cmd.exe',
        args: ['/c', resolved, ...args],
        cwd: options.cwd,
        env: mergedEnv,
      };
    }
    if (process.platform === 'win32' && lower.endsWith('.ps1')) {
      return {
        command: 'powershell.exe',
        args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved, ...args],
        cwd: options.cwd,
        env: mergedEnv,
      };
    }

    return {
      command: resolved,
      args,
      cwd: options.cwd,
      env: mergedEnv,
    };
  }
}
