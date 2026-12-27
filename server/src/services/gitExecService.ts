import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';
import { backupBeforeOverwrite } from './shadowGitService.js';

const execFileAsync = promisify(execFile);

export interface GitExecResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  /** What to do next, in Vietnamese, when the command failed or left conflicts. */
  hint?: string;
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
    const placeholder = ch === '<' ? /^<[^<>]+>/.exec(input.slice(i)) : null;
    if (placeholder) {
      throw new Error(`MISSING_VALUE: Vui lòng thay ${placeholder[0]} bằng giá trị thật trước khi chạy.`);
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

// Git runs without a terminal, so an editor would wait unseen until the timeout. ":" keeps the prepared message.
export const GIT_NO_EDITOR = { GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' };

/** Commands that can throw away changes in the working tree. */
export function discardsChanges(args: string[]): boolean {
  const [sub, ...rest] = args;
  const has = (...flags: string[]) => rest.some((arg) => flags.includes(arg));
  switch (sub) {
    case 'restore':
      return !has('--staged', '-S') || has('--worktree', '-W');
    case 'reset':
      return has('--hard', '--merge');
    case 'checkout':
      return !has('-b') || has('-f', '--force');
    case 'switch':
      return has('-f', '--force', '--discard-changes');
    case 'merge':
    case 'rebase':
    case 'revert':
    case 'cherry-pick':
      return has('--abort', '--skip');
    default:
      return false;
  }
}

async function readGit(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, timeout: 10_000, windowsHide: true });
    return stdout.trim();
  } catch {
    return '';
  }
}

/** Explains files left in conflict, or returns null. `git pull --autostash` exits 0 in that state. */
export async function describeConflict(cwd: string): Promise<string | null> {
  const files = (await readGit(cwd, ['diff', '--name-only', '--diff-filter=U'])).split(/\r?\n/).filter(Boolean);
  if (files.length === 0) return null;
  const list = files.slice(0, 5).join(', ') + (files.length > 5 ? ` và ${files.length - 5} file khác` : '');
  const inProgress = async (ref: string) => Boolean(await readGit(cwd, ['rev-parse', '-q', '--verify', ref]));

  let next: string;
  if (await inProgress('MERGE_HEAD')) {
    next = 'chạy: git add . && git commit --no-edit. Muốn hủy: git merge --abort';
  } else if (await inProgress('REBASE_HEAD')) {
    next = 'chạy: git add . && git rebase --continue. Muốn hủy: git rebase --abort';
  } else if (await inProgress('REVERT_HEAD')) {
    next = 'chạy: git add . && git revert --continue. Muốn hủy: git revert --abort';
  } else if (await inProgress('CHERRY_PICK_HEAD')) {
    next = 'chạy: git add . && git cherry-pick --continue. Muốn hủy: git cherry-pick --abort';
  } else {
    next = 'chạy: git add . Bản sửa dở của bạn vẫn còn trong git stash list';
  }
  return `Còn conflict ở: ${list}. Sửa các file này, xóa hết dấu <<<<<<< và >>>>>>>, rồi ${next}.`;
}

export function explainFailure(output: string): string | undefined {
  if (/no tracking information/i.test(output)) {
    return 'Nhánh này chưa nối với nhánh nào trên remote nên chưa pull được. Nhánh mới tạo trên máy: chạy git push -u origin HEAD. Nhánh đã có trên remote: chạy git branch --set-upstream-to=origin/<ten-nhanh>, rồi pull lại.';
  }
  if (/has no upstream branch/i.test(output)) {
    return 'Nhánh này chưa có trên remote. Chạy: git push -u origin HEAD';
  }
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(output)) {
    return 'Remote có commit mà máy bạn chưa có. Chạy: git pull --rebase --autostash, rồi push lại.';
  }
  if (/nothing to commit/i.test(output)) {
    return 'Không có thay đổi mới để commit.';
  }
  return undefined;
}

async function runCommands(root: string, guard: WorkspaceGuard, commands: ParsedShellCommand[]): Promise<GitExecResult> {
  const startedAt = Date.now();
  const stdoutParts: string[] = [];
  const stderrParts: string[] = [];
  const finish = (exitCode: number, hint?: string): GitExecResult => ({
    ok: exitCode === 0,
    exitCode,
    stdout: stdoutParts.join('\n'),
    stderr: stderrParts.join('\n'),
    durationMs: Date.now() - startedAt,
    ...(hint ? { hint } : {}),
  });

  for (const { bin, args } of commands) {
    if (bin === 'ls' || bin === 'dir') {
      const targetSub = args[0] && !args[0].startsWith('-') ? args[0] : '.';
      const resolved = guard.resolveInsideWorkspace(root, targetSub);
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

    const isGit = bin === 'git';
    if (isGit && discardsChanges(args)) {
      try {
        await backupBeforeOverwrite(root, guard, `Sao lưu tự động trước git ${args.join(' ')}`);
      } catch (err) {
        stderrParts.push(err instanceof Error ? err.message : String(err));
        return finish(1, `Chưa chạy git ${args[0]} vì không sao lưu được file hiện tại.`);
      }
    }

    try {
      const useWinCmd = process.platform === 'win32' && WIN_CMD_WRAPPERS.has(bin);
      const execBin = useWinCmd ? process.env.ComSpec || 'cmd.exe' : bin;
      const execArgs = useWinCmd ? ['/d', '/s', '/c', bin, ...args] : args;
      const { stdout, stderr } = await execFileAsync(execBin, execArgs, {
        cwd: root,
        timeout: 45_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        ...(isGit ? { env: { ...process.env, ...GIT_NO_EDITOR } } : {}),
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
      const hint = isGit
        ? (await describeConflict(root)) ?? explainFailure(`${e.stdout ?? ''}\n${e.stderr ?? ''}`)
        : undefined;
      return finish(typeof e.code === 'number' ? e.code : 1, hint);
    }

    if (isGit && (args[0] === 'pull' || args[0] === 'rebase' || args[0] === 'merge')) {
      const conflict = await describeConflict(root);
      if (conflict) return finish(1, conflict);
    }
  }

  return finish(0);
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
  return runCommands(check.realPath, guard, parseSafeShellCommandChain(rawCommand));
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
  const commands = parseGitCommandChain(rawCommand).map((args) => ({ bin: 'git', args }));
  return runCommands(check.realPath, guard, commands);
}
