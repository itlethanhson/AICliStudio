import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';

const execFileAsync = promisify(execFile);

export interface GitExecResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const ALLOWED_GIT_SUBCOMMANDS = new Set([
  'init',
  'status',
  'add',
  'commit',
  'branch',
  'remote',
  'push',
  'pull',
  'rebase',
  'fetch',
  'diff',
  'log',
  'show',
  'checkout',
  'switch',
  'merge',
  'revert',
  'cherry-pick',
  'stash',
  'restore',
  'reset',
  'tag',
]);

function splitAndChainRespectingQuotes(input: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote && input[i - 1] !== '\\') {
        quote = null;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '&' && input[i + 1] === '&') {
      segments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '`' || ch === '>' || ch === '<' || ch === '\n' || ch === '\r') {
      throw new Error(`UNSAFE_SHELL_OPERATOR: "${ch}" không được phép trong lệnh Git trực tiếp.`);
    }
    if (ch === '$' && input[i + 1] === '(') {
      throw new Error('UNSAFE_SHELL_OPERATOR: "$(...)" không được phép trong lệnh Git trực tiếp.');
    }
    current += ch;
  }

  if (quote) {
    throw new Error('UNCLOSED_QUOTE: Dấu ngoặc kép/đơn chưa được đóng.');
  }
  if (current.trim()) {
    segments.push(current.trim());
  }
  return segments;
}

function tokenizeArgs(segment: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        i++;
        current += segment[i];
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    args.push(current);
  }
  return args;
}

const ALLOWED_SAFE_SHELL_COMMANDS = new Set([
  'git',
  'npm',
  'npx',
  'node',
  'php',
  'composer',
  'python',
  'pip',
  'vitest',
  'tsc',
  'ls',
  'dir',
]);

const WIN_CMD_WRAPPERS = new Set(['npm', 'npx', 'composer', 'vitest', 'tsc']);

export interface ParsedShellCommand {
  bin: string;
  args: string[];
}

export function parseSafeShellCommandChain(rawCommand: string): ParsedShellCommand[] {
  const trimmed = rawCommand.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new Error('INVALID_SHELL_COMMAND: Lệnh trống hoặc quá dài (tối đa 500 ký tự).');
  }
  if (trimmed.includes('<URL_REPO>')) {
    throw new Error('Vui lòng thay <URL_REPO> bằng URL repository Git thật trước khi chạy.');
  }

  const segments = splitAndChainRespectingQuotes(trimmed);
  if (segments.length === 0 || segments.length > 4) {
    throw new Error('INVALID_SHELL_COMMAND: Chỉ hỗ trợ tối đa 4 lệnh nối bằng &&.');
  }

  return segments.map((seg) => {
    const tokens = tokenizeArgs(seg);
    if (tokens.length === 0) {
      throw new Error('INVALID_SHELL_COMMAND: Lệnh không hợp lệ.');
    }
    const bin = tokens[0].toLowerCase();
    if (!ALLOWED_SAFE_SHELL_COMMANDS.has(bin)) {
      throw new Error(
        `UNSUPPORTED_SHELL_COMMAND: Không hỗ trợ "${tokens[0]}" ở chế độ chạy nhanh. Hỗ trợ: ${Array.from(ALLOWED_SAFE_SHELL_COMMANDS).join(', ')}.`
      );
    }
    if (bin === 'git') {
      const sub = tokens[1];
      if (!sub || !ALLOWED_GIT_SUBCOMMANDS.has(sub)) {
        throw new Error(`UNSUPPORTED_GIT_SUBCOMMAND: Không hỗ trợ "git ${sub || ''}" ở chế độ chạy nhanh.`);
      }
    }
    return { bin, args: tokens.slice(1) };
  });
}

export async function execSafeShellInWorkspace(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  rawCommand: string
): Promise<GitExecResult> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) {
    throw new Error(check.reason);
  }

  const commands = parseSafeShellCommandChain(rawCommand);
  const startedAt = Date.now();
  const stdoutParts: string[] = [];
  const stderrParts: string[] = [];

  for (const { bin, args } of commands) {
    if (bin === 'ls' || bin === 'dir') {
      const targetSub = args[0] && !args[0].startsWith('-') ? args[0] : '.';
      const resolved = guard.resolveInsideWorkspace(check.realPath, targetSub);
      if (!resolved.ok) {
        throw new Error(resolved.reason);
      }
      const entries = fs.readdirSync(resolved.realPath, { withFileTypes: true });
      const lines = entries
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .map((e) => (e.isDirectory() ? `[DIR]  ${e.name}/` : `       ${e.name}`));
      stdoutParts.push(lines.join('\n') || '(Thư mục trống)');
      continue;
    }

    try {
      const useWinCmd = process.platform === 'win32' && WIN_CMD_WRAPPERS.has(bin);
      const execBin = useWinCmd ? process.env.ComSpec || 'cmd.exe' : bin;
      const execArgs = useWinCmd ? ['/d', '/s', '/c', bin, ...args] : args;
      const { stdout, stderr } = await execFileAsync(execBin, execArgs, {
        cwd: check.realPath,
        timeout: 45_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
      if (stdout.trim()) stdoutParts.push(stdout.trimEnd());
      if (stderr.trim()) stderrParts.push(stderr.trimEnd());
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      if (typeof e.stdout === 'string' && e.stdout.trim()) stdoutParts.push(e.stdout.trimEnd());
      if (typeof e.stderr === 'string' && e.stderr.trim()) {
        stderrParts.push(e.stderr.trimEnd());
      } else if (e.message) {
        stderrParts.push(e.message);
      }
      return {
        ok: false,
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: stdoutParts.join('\n'),
        stderr: stderrParts.join('\n'),
        durationMs: Date.now() - startedAt,
      };
    }
  }

  return {
    ok: true,
    exitCode: 0,
    stdout: stdoutParts.join('\n'),
    stderr: stderrParts.join('\n'),
    durationMs: Date.now() - startedAt,
  };
}

export function parseGitCommandChain(rawCommand: string): string[][] {
  const trimmed = rawCommand.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new Error('INVALID_GIT_COMMAND: Lệnh Git trống hoặc quá dài.');
  }
  if (trimmed.includes('<URL_REPO>')) {
    throw new Error('Vui lòng thay <URL_REPO> bằng URL repository Git thật trước khi chạy.');
  }

  const segments = splitAndChainRespectingQuotes(trimmed);
  if (segments.length === 0 || segments.length > 4) {
    throw new Error('INVALID_GIT_COMMAND: Chỉ hỗ trợ tối đa 4 lệnh git nối bằng &&.');
  }

  return segments.map((seg) => {
    const tokens = tokenizeArgs(seg);
    if (tokens.length < 2 || tokens[0] !== 'git') {
      throw new Error('INVALID_GIT_COMMAND: Mỗi lệnh phải bắt đầu bằng "git <subcommand>".');
    }
    const sub = tokens[1];
    if (!ALLOWED_GIT_SUBCOMMANDS.has(sub)) {
      throw new Error(`UNSUPPORTED_GIT_SUBCOMMAND: Không hỗ trợ subcommand "${sub}" ở chế độ chạy nhanh.`);
    }
    return tokens.slice(1);
  });
}

export async function execGitCommandInWorkspace(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  rawCommand: string
): Promise<GitExecResult> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  const chains = parseGitCommandChain(rawCommand);
  const startedAt = Date.now();
  const stdoutParts: string[] = [];
  const stderrParts: string[] = [];
  let lastExitCode = 0;

  for (const args of chains) {
    try {
      const { stdout, stderr } = await execFileAsync('git', args, {
        cwd: check.realPath,
        timeout: 30_000,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      });
      if (stdout.trim()) stdoutParts.push(stdout.trimEnd());
      if (stderr.trim()) stderrParts.push(stderr.trimEnd());
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      if (typeof e.stdout === 'string' && e.stdout.trim()) stdoutParts.push(e.stdout.trimEnd());
      if (typeof e.stderr === 'string' && e.stderr.trim()) {
        stderrParts.push(e.stderr.trimEnd());
      } else if (e.message) {
        stderrParts.push(e.message);
      }
      lastExitCode = typeof e.code === 'number' ? e.code : 1;
      break;
    }
  }

  return {
    ok: lastExitCode === 0,
    exitCode: lastExitCode,
    stdout: stdoutParts.join('\n'),
    stderr: stderrParts.join('\n'),
    durationMs: Date.now() - startedAt,
  };
}
