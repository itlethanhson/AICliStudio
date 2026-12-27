import { execFile, spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import readline from 'node:readline';
import { promisify } from 'node:util';
import type { AuthCli, CliLoginState, CliPlan } from '@aiclistudio/shared';
import { resolveClaudeEntry } from '../adapters/ClaudeAdapter.js';
import { openBrowser } from '../utils/openBrowser.js';
import { getClaudePlan } from './claudeUsageService.js';
import { codexCommand, getCodexAccount } from './codexUsageService.js';

const execFileAsync = promisify(execFile);
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const IDLE: CliLoginState = { status: 'idle', url: null, acceptsCode: false, error: null };

interface Attempt {
  state: CliLoginState;
  child: ChildProcess;
  timer: NodeJS.Timeout;
  settled: boolean;
  /** Lets the CLI close its callback server and exit. */
  stop: () => void;
}

const attempts = new Map<AuthCli, Attempt>();
process.once('exit', () => attempts.forEach((a) => a.child.kill()));

function claudeExe(): string {
  const entry = resolveClaudeEntry();
  if (!entry) throw new Error('Claude Code CLI chưa được cài đặt.');
  if (entry.mode !== 'exe') throw new Error('Bản Claude Code này quá cũ. Hãy cập nhật CLI rồi thử lại.');
  return entry.targetPath;
}

function codexCli(args: string[]) {
  const command = codexCommand(args);
  if (!command) throw new Error('Codex CLI chưa được cài đặt.');
  return command;
}

/** Reads the account again so the usage panel does not show the previous login from its cache. */
async function refreshPlan(cli: AuthCli): Promise<CliPlan | null> {
  if (cli === 'claude') return getClaudePlan(claudeExe(), true);
  await getCodexAccount(); // A read that started before the change would otherwise be reused.
  return (await getCodexAccount(true)).plan;
}

async function finish(cli: AuthCli, attempt: Attempt, error: string | null) {
  // Only the first outcome counts: closing the CLI also ends here.
  if (attempts.get(cli) !== attempt || attempt.settled) return;
  attempt.settled = true;
  clearTimeout(attempt.timer);
  attempt.stop();
  if (!error) await refreshPlan(cli).catch(() => null);
  attempt.state = { ...attempt.state, status: error ? 'failed' : 'success', url: null, error };
}

function track(cli: AuthCli, child: ChildProcess, acceptsCode: boolean, stop: () => void): Attempt {
  const attempt: Attempt = {
    state: { status: 'pending', url: null, acceptsCode, error: null },
    child,
    stop,
    settled: false,
    timer: setTimeout(() => void finish(cli, attempt, 'Quá 10 phút chưa hoàn tất đăng nhập.'), LOGIN_TIMEOUT_MS),
  };
  attempts.set(cli, attempt);
  child.once('error', (err) => void finish(cli, attempt, err.message));
  child.stdin?.on('error', () => {}); // The CLI can exit while we are still writing to it.
  return attempt;
}

/** `claude auth login` opens the browser itself. Its printed link shows a code to paste back. */
function startClaude() {
  const child = spawn(claudeExe(), ['auth', 'login', '--claudeai'], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: os.homedir(),
  });
  const attempt = track('claude', child, true, () => child.kill());
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    out += chunk;
    attempt.state.url ??= /https:\/\/\S+(?=\s)/.exec(out)?.[0] ?? null;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err += chunk; });
  child.once('close', (code) => void finish('claude', attempt, code === 0
    ? null
    : err.trim().split(/\r?\n/).pop()?.slice(0, 300) || 'Claude CLI đã dừng trước khi đăng nhập xong.'));
}

/** Codex only returns the link, so we open the browser. The CLI receives the callback on its own port. */
function startCodex() {
  const { file, args } = codexCli(['app-server', '--listen', 'stdio://']);
  const child = spawn(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: os.homedir() });
  let loginId: string | null = null;
  const send = (method: string, id?: number, params?: object) =>
    child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
  const attempt = track('codex', child, false, () => {
    if (loginId) send('account/login/cancel', 3, { loginId });
    child.stdin.end();
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg?.error && msg.id != null) {
      void finish('codex', attempt, String(msg.error.message || 'Codex từ chối yêu cầu đăng nhập.').slice(0, 300));
    } else if (msg?.id === 1) {
      send('initialized');
      send('account/login/start', 2, { type: 'chatgpt' });
    } else if (msg?.id === 2) {
      const url = msg.result?.authUrl;
      if (typeof url !== 'string' || !url.startsWith('https://')) {
        void finish('codex', attempt, 'Codex không trả về liên kết đăng nhập.');
        return;
      }
      loginId = msg.result.loginId;
      if (attempt.settled || attempts.get('codex') !== attempt) {
        attempt.stop();
        return;
      }
      attempt.state.url = url;
      openBrowser(url);
    } else if (msg?.method === 'account/login/completed') {
      loginId = null;
      void finish('codex', attempt, msg.params?.success
        ? null
        : String(msg.params?.error || 'Đăng nhập Codex không thành công.').slice(0, 300));
    }
  });
  child.once('close', () => void finish('codex', attempt, 'Codex CLI đã dừng trước khi đăng nhập xong.'));
  send('initialize', 1, { clientInfo: { name: 'aiclistudio', version: '0.1.0' } });
}

export function getCliLogin(cli: AuthCli): CliLoginState {
  return attempts.get(cli)?.state ?? IDLE;
}

/** The current login stays valid until the new one succeeds, so this also switches accounts. */
export function startCliLogin(cli: AuthCli): CliLoginState {
  if (getCliLogin(cli).status !== 'pending') (cli === 'claude' ? startClaude : startCodex)();
  return getCliLogin(cli);
}

export function submitCliLoginCode(cli: AuthCli, code: unknown): CliLoginState {
  const value = typeof code === 'string' ? code.trim() : '';
  if (!/^[\x21-\x7e]{1,4096}$/.test(value)) throw new Error('Mã đăng nhập không hợp lệ.');
  const attempt = attempts.get(cli);
  if (attempt?.state.status !== 'pending' || !attempt.state.acceptsCode) {
    throw new Error('Không có lượt đăng nhập nào đang chờ mã.');
  }
  attempt.child.stdin?.write(value + '\n');
  return attempt.state;
}

export function cancelCliLogin(cli: AuthCli): CliLoginState {
  const attempt = attempts.get(cli);
  attempts.delete(cli);
  if (attempt && !attempt.settled) {
    clearTimeout(attempt.timer);
    attempt.stop();
  }
  return IDLE;
}

/** Returns the account the CLI still reports, which can be an API key set outside its login. */
export async function logoutCli(cli: AuthCli): Promise<CliPlan | null> {
  const { file, args } = cli === 'claude' ? { file: claudeExe(), args: ['auth', 'logout'] } : codexCli(['logout']);
  cancelCliLogin(cli);
  await execFileAsync(file, args, { timeout: 20_000, windowsHide: true, cwd: os.homedir() });
  return refreshPlan(cli);
}
