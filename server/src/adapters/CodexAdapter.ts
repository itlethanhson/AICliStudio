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

export function resolveCodexEntry(): { mode: 'node-js' | 'ps1'; targetPath: string } | null {
  const appData = process.env.APPDATA || '';
  const npmDir = path.join(appData, 'npm');
  const entryJs = path.join(npmDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (fs.existsSync(entryJs)) {
    return { mode: 'node-js', targetPath: entryJs };
  }
  const ps1 = path.join(npmDir, 'codex.ps1');
  if (fs.existsSync(ps1)) {
    return { mode: 'ps1', targetPath: ps1 };
  }
  return null;
}

export class CodexAdapter implements PtyCliAdapter {
  readonly id = 'codex' as const;
  readonly supportsModelFlag = true;
  readonly supportsResume = true;
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  async detectAvailability(): Promise<CliAvailability> {
    const resolved = resolveCodexEntry();
    if (!resolved) {
      return { available: false, error: 'Codex CLI not found in %APPDATA%\\npm' };
    }

    try {
      if (resolved.mode === 'node-js') {
        const pkgPath = path.resolve(path.dirname(resolved.targetPath), '..', 'package.json');
        if (fs.existsSync(pkgPath)) {
          try {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
            if (pkg.version) {
              const version = `codex-cli ${pkg.version}`;
              const versionWarning = version.includes('0.172.') ? undefined : `Tested with codex-cli 0.172.x, found ${version}`;
              return {
                available: true,
                version,
                path: resolved.targetPath,
                versionWarning,
              };
            }
          } catch {
            // Fallback to CLI invocation below
          }
        }
      }
      const cmd = resolved.mode === 'node-js' ? process.execPath : 'powershell.exe';
      const args =
        resolved.mode === 'node-js'
          ? [resolved.targetPath, '--version']
          : ['-NoLogo', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', resolved.targetPath, '--version'];

      const { stdout } = await execFileAsync(cmd, args, { timeout: 5000, windowsHide: true });
      const version = stdout.trim();
      const versionWarning = version.includes('0.172.') ? undefined : `Tested with codex-cli 0.172.x, found ${version}`;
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
    const resolved = resolveCodexEntry();
    if (!resolved) {
      throw new Error('Codex CLI is not installed');
    }

    const cliArgs: string[] = options.resume ? ['resume', '--no-alt-screen'] : ['--no-alt-screen'];
    if (options.model) {
      cliArgs.push('--model', options.model);
    }
    if (options.permissionMode === 'full-access') {
      cliArgs.push('--dangerously-bypass-approvals-and-sandbox');
    }
    if (options.reasoningEffort && options.reasoningEffort !== 'default') {
      cliArgs.push('-c', `model_reasoning_effort="${options.reasoningEffort}"`);
    }
    if (options.resume) cliArgs.push(options.resume.kind === 'id' ? options.resume.id : '--last');

    const env = buildWhitelistedPtyEnv(this.config);
    if (resolved.mode === 'node-js') {
      return {
        command: process.execPath,
        args: [resolved.targetPath, ...cliArgs],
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
