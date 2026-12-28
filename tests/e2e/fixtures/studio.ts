import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../../..');
export const FAKE_CLI_ID = 'fakecli';
export const FAKE_CLI_NAME = 'Fake CLI';

export interface FakeCliEntry {
  t: number;
  pid: number;
  cwd: string;
  event: 'start' | 'data' | 'submit' | 'menu' | 'csi' | 'ctrl-c' | 'resize' | 'empty-enter' | 'done';
  cols?: number;
  rows?: number;
  data?: string;
  text?: string;
  choice?: string;
  argv?: string[];
  env?: Record<string, string>;
}

export interface Studio {
  /** PID of the server process. */
  pid: number;
  baseUrl: string;
  url: string;
  token: string;
  root: string;
  home: string;
  workspaces: { a: string; b: string };
  logFile: string;
  readLog(): FakeCliEntry[];
  submits(): string[];
  api<T = unknown>(method: string, route: string, body?: unknown): Promise<T>;
  stop(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function git(cwd: string, ...args: string[]) {
  const r = spawnSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

function makeWorkspace(dir: string, name: string) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n\nWorkspace thử nghiệm.\n`);
  fs.writeFileSync(path.join(dir, 'src', 'hello.ts'), 'export const greeting = "xin chào";\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=E2E', '-c', 'user.email=e2e@example.invalid', 'add', '.');
  git(dir, '-c', 'user.name=E2E', '-c', 'user.email=e2e@example.invalid', 'commit', '-q', '-m', 'init');
}

function killTree(pid: number) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

/** Starts an isolated AICliStudio server: temp home, temp workspaces, free port, fake CLI only. */
export interface StudioOptions {
  /** Extra environment for the fake CLI (the PTY env is whitelisted, so it must go through custom_clis.json). */
  fakeCliEnv?: Record<string, string>;
}

export async function startStudio(options: StudioOptions = {}): Promise<Studio> {
  const entry = path.join(repoRoot, 'server', 'dist', 'index.js');
  if (!fs.existsSync(entry) || !fs.existsSync(path.join(repoRoot, 'client', 'dist', 'index.html'))) {
    throw new Error('Run `npm run build` before `npm run test:e2e`.');
  }
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-e2e-')));
  const home = path.join(root, 'home');
  const dataDir = path.join(home, '.aiclistudio');
  const workspaces = { a: path.join(root, 'ws-a'), b: path.join(root, 'ws-b') };
  makeWorkspace(workspaces.a, 'ws-a');
  makeWorkspace(workspaces.b, 'ws-b');
  const logFile = path.join(root, 'fake-cli.jsonl');
  fs.writeFileSync(logFile, '');
  fs.mkdirSync(dataDir, { recursive: true });

  const port = await freePort();
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    port,
    autoOpenBrowser: false,
    recentWorkspaces: [workspaces.a, workspaces.b],
    allowedRoots: [],
    defaultCli: FAKE_CLI_ID,
  }, null, 2));
  fs.writeFileSync(path.join(dataDir, 'custom_clis.json'), JSON.stringify([{
    id: FAKE_CLI_ID,
    name: FAKE_CLI_NAME,
    command: process.execPath,
    args: [path.join(here, 'fake-cli.mjs')],
    modelFlag: '',
    defaultModel: '',
    models: [],
    baseUrl: '',
    envVars: { FAKE_CLI_LOG: logFile, FAKE_CLI_LABEL: FAKE_CLI_NAME, ...options.fakeCliEnv },
    testArgs: ['--version'],
    enabled: true,
  }], null, 2));

  // A stand-in for Codex at the place the server looks for it. Like the real one it opens a chat at
  // start, but only writes its log with the first prompt, and appends to the same log after `resume`.
  const appData = path.join(home, 'AppData', 'Roaming');
  const codexDir = path.join(appData, 'npm', 'node_modules', '@openai', 'codex');
  fs.mkdirSync(path.join(codexDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(codexDir, 'package.json'), JSON.stringify({ version: '0.172.0', type: 'module' }));
  fs.writeFileSync(path.join(codexDir, 'bin', 'codex.js'), `
    import crypto from 'node:crypto';
    import fs from 'node:fs';
    import path from 'node:path';
    process.env.FAKE_CLI_LOG = ${JSON.stringify(logFile)};
    const args = process.argv.slice(2);
    // The server also calls it in the background, e.g. to read the usage limits.
    if (!process.stdin.isTTY) process.exit(1);
    const id = args[0] === 'resume' ? args.at(-1) : crypto.randomUUID();
    const dir = ${JSON.stringify(path.join(home, '.codex', 'sessions'))};
    const file = path.join(dir, 'rollout-' + id + '.jsonl');
    const meta = { type: 'session_meta', payload: { id, cwd: process.cwd(), source: 'cli', timestamp: new Date().toISOString() } };
    process.stdin.on('data', (data) => {
      if (String(data) !== '\\r') return;
      fs.mkdirSync(dir, { recursive: true });
      const row = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Yêu cầu thử' }] } };
      fs.appendFileSync(file, (fs.existsSync(file) ? '' : JSON.stringify(meta) + '\\n') + JSON.stringify(row) + '\\n');
    });
    await import(${JSON.stringify(pathToFileURL(path.join(here, 'fake-cli.mjs')).href)});
  `);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    APPDATA: appData,
    USERPROFILE: home,
    HOME: home,
    AICLI_PORT: String(port),
    AICLI_NO_OPEN: '1',
    AICLI_NO_BROWSER: '1',
    AICLI_DATA_DIR: dataDir,
    CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    AICLI_AGY_DIR: path.join(home, '.gemini', 'antigravity-cli'),
    AICLI_AGY_BASE_DIR: path.join(home, '.gemini', 'antigravity'),
  };
  // Real CLIs must never be picked up: keep node and git, hide user-level CLI shims.
  const pathDirs = (process.env.PATH || '').split(path.delimiter)
    .filter((d) => !/[\\/](npm|\.local[\\/]bin|antigravity|claude|codex)/i.test(d));
  env.PATH = [path.dirname(process.execPath), ...pathDirs].join(path.delimiter);
  delete env.Path;

  const child: ChildProcess = spawn(process.execPath, [entry], {
    cwd: path.join(repoRoot, 'server'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start:\n${output}`)), 30_000);
    const onData = (d: Buffer) => {
      output += d.toString();
      const m = /Open URL: (\S+)/.exec(output);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}):\n${output}`)); });
  });
  const token = new URL(url.replace('/#', '/?')).searchParams.get('token') || '';
  const baseUrl = `http://127.0.0.1:${port}`;

  const readLog = (): FakeCliEntry[] => fs.readFileSync(logFile, 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l) as FakeCliEntry);

  const api = async <T,>(method: string, route: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${baseUrl}/api${route}`, {
      method,
      headers: { 'X-AICli-Token': token, 'Content-Type': 'application/json', Origin: baseUrl },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${route} -> ${res.status}: ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  };

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    try { await api('POST', '/shutdown'); } catch { /* fall through to force kill */ }
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 8_000));
    if (await Promise.race([exited, timeout]) === 'timeout' && child.pid) killTree(child.pid);
    // Fake CLI processes must be gone with the server.
    const pids = new Set(readLog().filter((e) => e.event === 'start').map((e) => e.pid));
    for (const pid of pids) {
      try { process.kill(pid, 0); killTree(pid); } catch { /* exited */ }
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  return {
    pid: child.pid ?? 0, baseUrl, url, token, root, home, workspaces, logFile, readLog,
    submits: () => readLog().filter((e) => e.event === 'submit').map((e) => e.text ?? ''),
    api, stop,
  };
}
