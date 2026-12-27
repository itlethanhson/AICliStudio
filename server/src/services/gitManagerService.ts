import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, saveRecentWorkspace } from '../config/config.js';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';
import { describeConflict, explainFailure } from './gitExecService.js';
import { backupBeforeOverwrite } from './shadowGitService.js';

const execFileAsync = promisify(execFile);

export interface GitIdentitySide {
  name: string;
  email: string;
}

export interface GitWorkspaceInfo {
  workspace: string;
  isGitRepo: boolean;
  currentBranch: string | null;
  dirtyCount: number;
  remoteOrigin: string;
  globalIdentity: GitIdentitySide;
  localIdentity: GitIdentitySide;
  ghUser: string | null;
}

export interface GitBranchItem {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string;
  track: string;
}

export interface ManagedGitRepoItem {
  path: string;
  name: string;
  exists: boolean;
  isGitRepo: boolean;
  branch: string | null;
  dirtyCount: number;
  remoteOrigin: string | null;
}

export interface GitHubRepoItem {
  nameWithOwner: string;
  url: string;
  isPrivate: boolean;
  updatedAt: string;
}

const VALID_BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const VALID_REMOTE_URL_RE = /^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/i;
const VALID_FOLDER_RE = /^[A-Za-z0-9._-]+$/;

export function validateRepoName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.length > 100 || clean === '.' || clean === '..' || !VALID_FOLDER_RE.test(clean)) {
    throw new Error('INVALID_REPO_NAME: Tên Repository chỉ được chứa chữ, số, ".", "_", "-".');
  }
  return clean;
}

const VALID_OWNER_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export function validateOwnerRepo(nameWithOwner: string): string {
  const clean = nameWithOwner.trim();
  if (!clean || clean.length > 200 || !VALID_OWNER_REPO_RE.test(clean) || clean.includes('..')) {
    throw new Error('INVALID_OWNER_REPO: Tên repository phải có dạng owner/repo.');
  }
  return clean;
}

const GITIGNORE_TEMPLATES: Record<'node' | 'php' | 'python', string> = {
  node: [
    'node_modules/',
    'dist/',
    'build/',
    '*.tsbuildinfo',
    '.env',
    '.env.*',
    '!.env.example',
    'logs/',
    '*.log',
    '.DS_Store',
    'Thumbs.db',
    '',
  ].join('\n'),
  php: [
    'vendor/',
    'node_modules/',
    '.env',
    '.env.*',
    '!.env.example',
    'storage/logs/*.log',
    '*.log',
    '.DS_Store',
    'Thumbs.db',
    '',
  ].join('\n'),
  python: [
    '__pycache__/',
    '*.py[cod]',
    '.venv/',
    'venv/',
    '.env',
    '.env.*',
    'dist/',
    'build/',
    '*.log',
    '.DS_Store',
    '',
  ].join('\n'),
};

async function runGit(cwd: string | undefined, args: string[], timeout = 15_000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

async function safeGitConfigGet(cwd: string | undefined, scopeFlag: '--global' | '--local', key: string): Promise<string> {
  try {
    const out = await runGit(cwd, ['config', scopeFlag, '--get', key], 4000);
    return out.trim();
  } catch {
    return '';
  }
}

async function detectIsGitRepo(realRoot: string): Promise<boolean> {
  try {
    const out = await runGit(realRoot, ['rev-parse', '--is-inside-work-tree'], 4000);
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

function resolveGhBinary(): string {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    process.env.AICLI_GH_PATH || '',
    process.env.GH_PATH || '',
    ...pathDirs.map((d) => path.join(d, 'gh.exe')),
    'E:\\REPO_GITHUB\\GithubCli\\gh.exe',
    'E:\\REPO_GITHUB\\GithubCli\\bin\\gh.exe',
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'GitHub CLI', 'gh.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'GitHub CLI', 'gh.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'GitHub CLI', 'gh.exe'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'gh';
}

async function detectGhUser(): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(resolveGhBinary(), ['auth', 'status'], {
      timeout: 4000,
      windowsHide: true,
    });
    const combined = `${stdout}\n${stderr}`;
    const m = combined.match(/Logged in to [^\s]+ account ([^\s(]+)/i);
    return m ? m[1] : 'authenticated';
  } catch {
    return null;
  }
}

export function validateBranchName(name: string): string {
  const clean = name.trim();
  if (
    !clean ||
    clean.length > 120 ||
    clean.startsWith('-') ||
    clean.includes('..') ||
    clean.includes('//') ||
    !VALID_BRANCH_RE.test(clean)
  ) {
    throw new Error('INVALID_BRANCH_NAME: Tên nhánh không hợp lệ.');
  }
  return clean;
}

export function validateRemoteUrl(url: string): string {
  const clean = url.trim();
  if (!clean || clean.length > 300 || !VALID_REMOTE_URL_RE.test(clean)) {
    throw new Error('INVALID_REMOTE_URL: URL phải bắt đầu bằng https://, http://, ssh:// hoặc git@.');
  }
  return clean;
}

export async function getGitIdentityAndRemote(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<GitWorkspaceInfo> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const [isGitRepo, globalName, globalEmail, ghUser] = await Promise.all([
    detectIsGitRepo(root),
    safeGitConfigGet(undefined, '--global', 'user.name'),
    safeGitConfigGet(undefined, '--global', 'user.email'),
    detectGhUser(),
  ]);

  let currentBranch: string | null = null;
  let dirtyCount = 0;
  let remoteOrigin = '';
  let localName = '';
  let localEmail = '';

  if (isGitRepo) {
    const [branchRes, statusRes, remoteRes, lName, lEmail] = await Promise.all([
      runGit(root, ['branch', '--show-current'], 4000).catch(() => ''),
      runGit(root, ['status', '--porcelain'], 4000).catch(() => ''),
      runGit(root, ['remote', 'get-url', 'origin'], 4000).catch(() => ''),
      safeGitConfigGet(root, '--local', 'user.name'),
      safeGitConfigGet(root, '--local', 'user.email'),
    ]);
    currentBranch = branchRes.trim() || null;
    dirtyCount = statusRes
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0).length;
    remoteOrigin = remoteRes.trim();
    localName = lName;
    localEmail = lEmail;
  }

  return {
    workspace: root,
    isGitRepo,
    currentBranch,
    dirtyCount,
    remoteOrigin,
    globalIdentity: { name: globalName, email: globalEmail },
    localIdentity: { name: localName, email: localEmail },
    ghUser,
  };
}

export async function saveGitIdentity(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  options: { scope: 'global' | 'local'; name: string; email: string }
): Promise<GitWorkspaceInfo> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const cleanName = options.name.trim().slice(0, 120);
  const cleanEmail = options.email.trim().slice(0, 160);
  if (!cleanName || !cleanEmail) {
    throw new Error('MISSING_IDENTITY: Vui lòng nhập đầy đủ Tên (user.name) và Email (user.email).');
  }

  const scopeFlag = options.scope === 'local' ? '--local' : '--global';
  const cwd = options.scope === 'local' ? root : undefined;
  if (options.scope === 'local' && !(await detectIsGitRepo(root))) {
    throw new Error('NOT_A_GIT_REPO: Thư mục hiện tại chưa khởi tạo Git để lưu cấu hình local.');
  }

  await runGit(cwd, ['config', scopeFlag, 'user.name', cleanName]);
  await runGit(cwd, ['config', scopeFlag, 'user.email', cleanEmail]);
  return getGitIdentityAndRemote(root, guard);
}

export async function saveGitRemote(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  url: string
): Promise<GitWorkspaceInfo> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;
  if (!(await detectIsGitRepo(root))) {
    throw new Error('NOT_A_GIT_REPO: Hãy khởi tạo Git trước khi gắn Remote.');
  }

  const cleanUrl = validateRemoteUrl(url);
  const existing = await runGit(root, ['remote', 'get-url', 'origin'], 4000).catch(() => '');
  if (existing.trim()) {
    await runGit(root, ['remote', 'set-url', 'origin', cleanUrl]);
  } else {
    await runGit(root, ['remote', 'add', 'origin', cleanUrl]);
  }
  return getGitIdentityAndRemote(root, guard);
}

export async function testGitRemoteConnection(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<{ ok: boolean; message: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;
  if (!(await detectIsGitRepo(root))) {
    return { ok: false, message: 'Thư mục chưa phải Git repository.' };
  }
  try {
    const out = await runGit(root, ['ls-remote', '--heads', 'origin'], 12_000);
    const count = out
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0).length;
    return { ok: true, message: `Kết nối origin thành công (${count} nhánh trên remote).` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function listGitBranches(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<{ current: string | null; branches: GitBranchItem[] }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;
  if (!(await detectIsGitRepo(root))) {
    return { current: null, branches: [] };
  }

  const current = (await runGit(root, ['branch', '--show-current'], 4000).catch(() => '')).trim() || null;
  const raw = await runGit(
    root,
    ['branch', '-a', '--format=%(refname:short)\t%(HEAD)\t%(upstream:short)\t%(upstream:track)'],
    6000
  ).catch(() => '');

  const branches: GitBranchItem[] = raw
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0)
    .map((line) => {
      const [name, headMark, upstream, track] = line.split('\t');
      const isRemote = Boolean(name && name.startsWith('origin/'));
      return {
        name: name || '',
        isCurrent: headMark?.trim() === '*' || (!isRemote && Boolean(current && name === current)),
        isRemote,
        upstream: upstream || '',
        track: track || '',
      };
    })
    .filter((b) => b.name && !b.name.endsWith('/HEAD'));

  return { current, branches };
}

export async function createGitBranch(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  name: string,
  checkout = true
): Promise<{ ok: boolean; branch: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const branch = validateBranchName(name);
  if (checkout) {
    await runGit(check.realPath, ['switch', '-c', branch]);
  } else {
    await runGit(check.realPath, ['branch', branch]);
  }
  return { ok: true, branch };
}

export async function switchGitBranch(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  name: string
): Promise<{ ok: boolean; branch: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const branch = validateBranchName(name);
  if (branch.startsWith('origin/')) {
    await runGit(check.realPath, ['switch', '--track', branch]);
    return { ok: true, branch: branch.slice('origin/'.length) };
  }
  await runGit(check.realPath, ['switch', branch]);
  return { ok: true, branch };
}

export async function mergeGitBranch(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  sourceBranch: string
): Promise<{ ok: boolean; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const branch = validateBranchName(sourceBranch);
  const output = await runGit(check.realPath, ['merge', branch], 20_000);
  return { ok: true, output: output.trim() || `Đã merge ${branch}` };
}

export async function deleteGitBranch(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  name: string,
  force = false
): Promise<{ ok: boolean }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const branch = validateBranchName(name);
  const current = (await runGit(check.realPath, ['branch', '--show-current'], 4000).catch(() => '')).trim();
  if (current === branch) {
    throw new Error('CANNOT_DELETE_CURRENT_BRANCH: Không thể xóa nhánh đang đứng.');
  }
  await runGit(check.realPath, ['branch', force ? '-D' : '-d', branch]);
  return { ok: true };
}

export async function pushGitBranch(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  name: string
): Promise<{ ok: boolean; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const branch = validateBranchName(name);
  const output = await runGit(check.realPath, ['push', '-u', 'origin', branch], 30_000);
  return { ok: true, output: output.trim() || `Đã push nhánh ${branch} lên origin` };
}

export async function initGitRepoWithGitignore(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  template: 'node' | 'php' | 'python' | 'none' = 'node'
): Promise<GitWorkspaceInfo> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  if (!(await detectIsGitRepo(root))) {
    await runGit(root, ['init']);
  }

  if (template !== 'none') {
    const gitignorePath = path.join(root, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(gitignorePath, GITIGNORE_TEMPLATES[template], 'utf8');
    }
  }
  return getGitIdentityAndRemote(root, guard);
}

export async function listManagedRepos(guard: WorkspaceGuard): Promise<ManagedGitRepoItem[]> {
  const cfg = loadConfig();
  const list = cfg.recentWorkspaces ?? [];
  const results = await Promise.all(
    list.map(async (wsPath): Promise<ManagedGitRepoItem> => {
      const name = path.basename(wsPath) || wsPath;
      const check = guard.validateWorkspaceRoot(wsPath);
      if (!check.ok) {
        return {
          path: wsPath,
          name,
          exists: false,
          isGitRepo: false,
          branch: null,
          dirtyCount: 0,
          remoteOrigin: null,
        };
      }
      const root = check.realPath;
      const isGitRepo = await detectIsGitRepo(root);
      if (!isGitRepo) {
        return {
          path: root,
          name: path.basename(root) || root,
          exists: true,
          isGitRepo: false,
          branch: null,
          dirtyCount: 0,
          remoteOrigin: null,
        };
      }
      const [branchOut, statusOut, remoteOut] = await Promise.all([
        runGit(root, ['branch', '--show-current'], 4000).catch(() => ''),
        runGit(root, ['status', '--porcelain'], 4000).catch(() => ''),
        runGit(root, ['remote', 'get-url', 'origin'], 4000).catch(() => ''),
      ]);
      return {
        path: root,
        name: path.basename(root) || root,
        exists: true,
        isGitRepo: true,
        branch: branchOut.trim() || null,
        dirtyCount: statusOut.split(/\r?\n/).filter((l) => l.trim().length > 0).length,
        remoteOrigin: remoteOut.trim() || null,
      };
    })
  );
  return results;
}

export async function cloneGitRepo(
  parentDir: string,
  url: string,
  folderName: string | undefined,
  guard: WorkspaceGuard
): Promise<{ clonedPath: string }> {
  const check = guard.validateWorkspaceRoot(parentDir);
  if (!check.ok) throw new Error(check.reason);
  const cleanUrl = validateRemoteUrl(url);

  const inferred = cleanUrl
    .replace(/\.git\/?$/i, '')
    .split(/[/:]/)
    .filter(Boolean)
    .pop();
  const targetFolder = (folderName?.trim() || inferred || 'cloned-repo').trim();
  if (!VALID_FOLDER_RE.test(targetFolder) || targetFolder === '.' || targetFolder === '..') {
    throw new Error('INVALID_FOLDER_NAME: Tên thư mục đích không hợp lệ.');
  }

  const dest = path.join(check.realPath, targetFolder);
  if (fs.existsSync(dest)) {
    throw new Error(`TARGET_EXISTS: Thư mục "${targetFolder}" đã tồn tại.`);
  }

  await execFileAsync('git', ['clone', cleanUrl, dest], {
    cwd: check.realPath,
    timeout: 60_000,
    windowsHide: true,
  });

  saveRecentWorkspace(dest);
  return { clonedPath: dest };
}

export async function listGitHubRepos(): Promise<{ available: boolean; repos: GitHubRepoItem[] }> {
  try {
    const { stdout } = await execFileAsync(
      resolveGhBinary(),
      ['repo', 'list', '--limit', '100', '--json', 'nameWithOwner,url,isPrivate,updatedAt'],
      { timeout: 10_000, windowsHide: true }
    );
    const parsed = JSON.parse(stdout);
    return {
      available: true,
      repos: Array.isArray(parsed) ? (parsed as GitHubRepoItem[]) : [],
    };
  } catch {
    return { available: false, repos: [] };
  }
}

export async function createGitHubRepo(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  options: {
    name: string;
    visibility: 'public' | 'private';
    description?: string;
    pushCurrent?: boolean;
  }
): Promise<{ ok: boolean; url: string; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;
  const repoName = validateRepoName(options.name);
  const visibilityFlag = options.visibility === 'public' ? '--public' : '--private';

  const args = ['repo', 'create', repoName, visibilityFlag];
  const desc = options.description?.trim().slice(0, 200);
  if (desc) {
    args.push('--description', desc);
  }

  let canPushWithGhSource = false;
  let hasExistingOrigin = false;
  if (options.pushCurrent) {
    if (!(await detectIsGitRepo(root))) {
      await runGit(root, ['init']);
    }
    const existingRemote = await runGit(root, ['remote', 'get-url', 'origin'], 4000).catch(() => '');
    hasExistingOrigin = Boolean(existingRemote.trim());
    const hasHead = await runGit(root, ['rev-parse', '--verify', 'HEAD'], 4000)
      .then(() => true)
      .catch(() => false);
    if (!hasHead) {
      await runGit(root, ['add', '-A']);
      const statusOut = await runGit(root, ['status', '--porcelain'], 4000).catch(() => '');
      if (statusOut.trim()) {
        await runGit(root, ['commit', '-m', 'Initial commit']);
      } else {
        await runGit(root, ['commit', '--allow-empty', '-m', 'Initial commit']);
      }
    }
    canPushWithGhSource = !hasExistingOrigin;
  }

  if (canPushWithGhSource) {
    args.push('--source', root, '--remote', 'origin', '--push');
  }

  const { stdout, stderr } = await execFileAsync(resolveGhBinary(), args, {
    cwd: root,
    timeout: 45_000,
    windowsHide: true,
  });
  const combined = `${stdout}\n${stderr}`.trim();
  const urlMatch = combined.match(/https:\/\/github\.com\/[^\s]+/i);
  const createdUrl = urlMatch ? urlMatch[0] : '';

  if (options.pushCurrent && hasExistingOrigin && createdUrl) {
    const gitUrl = createdUrl.endsWith('.git') ? createdUrl : `${createdUrl}.git`;
    await runGit(root, ['remote', 'set-url', 'origin', gitUrl]);
    await runGit(root, ['push', '-u', 'origin', 'HEAD'], 45_000);
  }

  return {
    ok: true,
    url: createdUrl,
    output: combined || `Đã tạo repository ${repoName} trên GitHub.`,
  };
}

export async function deleteGitHubRepo(nameWithOwner: string): Promise<{ ok: boolean; output: string }> {
  const target = validateOwnerRepo(nameWithOwner);
  try {
    const { stdout, stderr } = await execFileAsync(resolveGhBinary(), ['repo', 'delete', target, '--yes'], {
      timeout: 25_000,
      windowsHide: true,
    });
    return {
      ok: true,
      output: `${stdout}\n${stderr}`.trim() || `Đã xóa repository ${target} trên GitHub.`,
    };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = `${e.stderr || ''}\n${e.stdout || ''}\n${e.message || ''}`;
    if (/delete_repo|403|scope/i.test(detail)) {
      throw new Error(
        'MISSING_DELETE_REPO_SCOPE: Token GitHub CLI chưa có quyền xóa repo. Hãy chạy "gh auth refresh -h github.com -s delete_repo" trong terminal rồi thử lại.'
      );
    }
    throw new Error(detail.trim() || `Không thể xóa repository ${target}.`);
  }
}

export interface GitSyncStatus {
  isGitRepo: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
  dirtyCount: number;
  hasRemote: boolean;
  conflictFiles: string[];
}

export async function getGitSyncStatus(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  doFetch = false
): Promise<GitSyncStatus> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  if (!(await detectIsGitRepo(root))) {
    return {
      isGitRepo: false,
      branch: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      hasRemote: false,
      conflictFiles: [],
    };
  }

  const remoteUrl = await runGit(root, ['remote', 'get-url', 'origin'], 4000).catch(() => '');
  const hasRemote = Boolean(remoteUrl.trim());
  if (doFetch && hasRemote) {
    await runGit(root, ['fetch', '--prune'], 12_000).catch(() => '');
  }

  let branch = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'], 4000).catch(() => '');
  if (!branch) {
    branch = await runGit(root, ['symbolic-ref', '--short', 'HEAD'], 4000).catch(() => '');
  }

  const statusOut = await runGit(root, ['status', '--porcelain'], 5000).catch(() => '');
  const statusLines = statusOut ? statusOut.split(/\r?\n/).filter(Boolean) : [];
  const conflictCodes = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);
  const conflictFiles = statusLines
    .filter((line) => conflictCodes.has(line.slice(0, 2)))
    .map((line) => line.slice(3).trim());

  let ahead = 0;
  let behind = 0;
  if (hasRemote) {
    let counts = await runGit(root, ['rev-list', '--left-right', '--count', '@{u}...HEAD'], 4000).catch(() => '');
    if (!counts && branch) {
      counts = await runGit(root, ['rev-list', '--left-right', '--count', `origin/${branch}...HEAD`], 4000).catch(() => '');
    }
    const parts = counts.trim().split(/\s+/);
    if (parts.length === 2) {
      behind = Number.parseInt(parts[0], 10) || 0;
      ahead = Number.parseInt(parts[1], 10) || 0;
    }
  }

  return {
    isGitRepo: true,
    branch: branch || null,
    ahead,
    behind,
    dirtyCount: statusLines.length,
    hasRemote,
    conflictFiles,
  };
}

export async function runGitSyncAction(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  action: 'fetch' | 'pull' | 'push'
): Promise<{ ok: boolean; output: string; status: GitSyncStatus }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  let output = '';
  if (action === 'fetch') {
    output = await runGit(root, ['fetch', '--all', '--prune'], 30_000);
  } else if (action === 'pull') {
    try {
      output = await runGit(root, ['pull', '--rebase', '--autostash'], 45_000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const hint = (await describeConflict(root)) ?? explainFailure(msg);
      throw hint ? new Error(hint) : err;
    }
    // Git exits 0 when only the autostashed changes conflict.
    const conflict = await describeConflict(root);
    if (conflict) throw new Error(conflict);
  } else {
    try {
      output = await runGit(root, ['push'], 45_000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/has no upstream branch/i.test(msg)) {
        output = await runGit(root, ['push', '-u', 'origin', 'HEAD'], 45_000);
      } else {
        throw err;
      }
    }
  }

  const status = await getGitSyncStatus(root, guard, false);
  return {
    ok: true,
    output: output || `Đã ${action} thành công.`,
    status,
  };
}

export interface GitHubPullRequestItem {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  mergeable: string;
  updatedAt: string;
  author?: { login?: string };
}

export async function listGitHubPullRequests(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<{ available: boolean; prs: GitHubPullRequestItem[]; error?: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  try {
    const { stdout } = await execFileAsync(
      resolveGhBinary(),
      [
        'pr',
        'list',
        '--limit',
        '30',
        '--state',
        'open',
        '--json',
        'number,title,url,headRefName,baseRefName,author,isDraft,mergeable,updatedAt',
      ],
      { cwd: root, timeout: 15_000, windowsHide: true }
    );
    const parsed = JSON.parse(stdout);
    return {
      available: true,
      prs: Array.isArray(parsed) ? (parsed as GitHubPullRequestItem[]) : [],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      available: false,
      prs: [],
      error: msg.slice(0, 240),
    };
  }
}

export async function summarizeBranchForPr(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  base = 'main'
): Promise<{ title: string; body: string; branch: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;
  const cleanBase = validateBranchName(base || 'main');

  const branch =
    (await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'], 4000).catch(() => '')) || 'HEAD';
  let logOut = await runGit(root, ['log', '-n', '15', '--pretty=format:- %s (%h)', `${cleanBase}..HEAD`], 5000).catch(
    () => ''
  );
  if (!logOut) {
    logOut = await runGit(
      root,
      ['log', '-n', '15', '--pretty=format:- %s (%h)', `origin/${cleanBase}..HEAD`],
      5000
    ).catch(() => '');
  }
  if (!logOut) {
    logOut = await runGit(root, ['log', '-n', '5', '--pretty=format:- %s (%h)'], 5000).catch(() => '');
  }

  let statOut = await runGit(root, ['diff', '--stat', `${cleanBase}...HEAD`], 5000).catch(() => '');
  if (!statOut) {
    statOut = await runGit(root, ['diff', '--stat', `origin/${cleanBase}...HEAD`], 5000).catch(() => '');
  }

  const firstCommit = logOut.split(/\r?\n/)[0]?.replace(/^-\s*/, '').replace(/\s*\([a-f0-9]+\)$/i, '') || '';
  const title = firstCommit || `Merge ${branch} into ${cleanBase}`;
  const sections: string[] = [];
  if (logOut) sections.push(`## Thay đổi chính\n${logOut}`);
  if (statOut) sections.push(`## Thống kê file\n\`\`\`\n${statOut}\n\`\`\``);
  return {
    title: title.slice(0, 120),
    body: sections.join('\n\n') || `Cập nhật từ nhánh \`${branch}\`.`,
    branch,
  };
}

export async function createGitHubPullRequest(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  options: { title: string; body?: string; base?: string; draft?: boolean }
): Promise<{ ok: boolean; url: string; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const title = (options.title || '').trim().slice(0, 160);
  if (!title) throw new Error('MISSING_PR_TITLE: Cần nhập tiêu đề Pull Request.');

  // Ensure current branch is pushed to origin before gh pr create
  await runGit(root, ['push', '-u', 'origin', 'HEAD'], 45_000).catch(() => '');

  const args = ['pr', 'create', '--title', title, '--body', (options.body || '').trim() || title];
  if (options.base?.trim()) {
    args.push('--base', validateBranchName(options.base.trim()));
  }
  if (options.draft) {
    args.push('--draft');
  }

  const { stdout, stderr } = await execFileAsync(resolveGhBinary(), args, {
    cwd: root,
    timeout: 30_000,
    windowsHide: true,
  });
  const combined = `${stdout}\n${stderr}`.trim();
  const urlMatch = combined.match(/https:\/\/github\.com\/[^\s]+/i);
  return {
    ok: true,
    url: urlMatch ? urlMatch[0] : '',
    output: combined || 'Đã tạo Pull Request thành công.',
  };
}

export async function checkoutGitHubPullRequest(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  prNumber: number
): Promise<{ ok: boolean; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error('INVALID_PR_NUMBER');
  }
  const { stdout, stderr } = await execFileAsync(resolveGhBinary(), ['pr', 'checkout', String(prNumber)], {
    cwd: check.realPath,
    timeout: 30_000,
    windowsHide: true,
  });
  return { ok: true, output: `${stdout}\n${stderr}`.trim() || `Đã checkout PR #${prNumber}.` };
}

export async function mergeGitHubPullRequest(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  prNumber: number,
  method: 'merge' | 'squash' | 'rebase' = 'squash'
): Promise<{ ok: boolean; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error('INVALID_PR_NUMBER');
  }
  const flag = method === 'merge' ? '--merge' : method === 'rebase' ? '--rebase' : '--squash';
  const { stdout, stderr } = await execFileAsync(
    resolveGhBinary(),
    ['pr', 'merge', String(prNumber), flag],
    { cwd: check.realPath, timeout: 30_000, windowsHide: true }
  );
  return { ok: true, output: `${stdout}\n${stderr}`.trim() || `Đã merge PR #${prNumber} (${method}).` };
}

export interface GitWorkingFileItem {
  path: string;
  code: string;
  staged: boolean;
  unstaged: boolean;
  conflict: boolean;
}

export interface GitWorkingTreeState {
  files: GitWorkingFileItem[];
  inMerge: boolean;
  inRebase: boolean;
}

function sanitizeRepoRelativePaths(root: string, guard: WorkspaceGuard, files: string[]): string[] {
  const clean: string[] = [];
  for (const raw of files) {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed.includes('\0')) continue;
    const resolved = guard.resolveInsideWorkspace(root, trimmed);
    if (!resolved.ok) {
      throw new Error(`INVALID_FILE_PATH: ${trimmed}`);
    }
    const rel = path.relative(root, resolved.realPath).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..')) clean.push(rel);
  }
  return Array.from(new Set(clean));
}

async function detectGitOpState(root: string): Promise<{ inMerge: boolean; inRebase: boolean }> {
  const [mergeHead, rebaseMerge, rebaseApply] = await Promise.all([
    runGit(root, ['rev-parse', '--git-path', 'MERGE_HEAD'], 3000).catch(() => ''),
    runGit(root, ['rev-parse', '--git-path', 'rebase-merge'], 3000).catch(() => ''),
    runGit(root, ['rev-parse', '--git-path', 'rebase-apply'], 3000).catch(() => ''),
  ]);
  const existsRel = (p: string) => {
    if (!p) return false;
    const abs = path.isAbsolute(p) ? p : path.join(root, p);
    return fs.existsSync(abs);
  };
  return {
    inMerge: existsRel(mergeHead),
    inRebase: existsRel(rebaseMerge) || existsRel(rebaseApply),
  };
}

export async function getGitWorkingTree(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<GitWorkingTreeState> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  if (!(await detectIsGitRepo(root))) {
    return { files: [], inMerge: false, inRebase: false };
  }

  const [statusOut, opState] = await Promise.all([
    runGit(root, ['status', '--porcelain', '-uall'], 5000).catch(() => ''),
    detectGitOpState(root),
  ]);

  const conflictCodes = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);
  const files: GitWorkingFileItem[] = [];
  for (const line of statusOut.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    const code = line.slice(0, 2);
    let filePath = line.slice(3).trim();
    const arrowIdx = filePath.indexOf(' -> ');
    if (arrowIdx !== -1) filePath = filePath.slice(arrowIdx + 4).trim();
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }
    const x = code[0];
    const y = code[1];
    const conflict = conflictCodes.has(code);
    const staged = !conflict && x !== ' ' && x !== '?';
    const unstaged = conflict || y !== ' ' || code === '??';
    files.push({ path: filePath, code, staged, unstaged, conflict });
    if (files.length >= 250) break;
  }

  return { files, ...opState };
}

export async function stageGitFiles(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  files: string[],
  stage: boolean
): Promise<GitWorkingTreeState> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const cleanFiles = sanitizeRepoRelativePaths(root, guard, files);
  if (stage) {
    if (cleanFiles.length === 0) {
      await runGit(root, ['add', '-A'], 15_000);
    } else {
      await runGit(root, ['add', '--', ...cleanFiles], 15_000);
    }
  } else {
    if (cleanFiles.length === 0) {
      await runGit(root, ['reset', 'HEAD', '--'], 15_000).catch(() => '');
    } else {
      await runGit(root, ['reset', 'HEAD', '--', ...cleanFiles], 15_000).catch(() => '');
    }
  }

  return getGitWorkingTree(root, guard);
}

export async function suggestCommitMessage(
  workspaceRoot: string,
  guard: WorkspaceGuard
): Promise<{ message: string; stagedCount: number }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const tree = await getGitWorkingTree(root, guard);
  const stagedFiles = tree.files.filter((f) => f.staged);
  const targetFiles = stagedFiles.length > 0 ? stagedFiles : tree.files;
  if (targetFiles.length === 0) {
    return { message: 'chore: update workspace', stagedCount: 0 };
  }

  const paths = targetFiles.map((f) => f.path);
  const allDocs = paths.every((p) => /\.(md|txt)$/i.test(p) || p.startsWith('docs/'));
  const allTests = paths.every((p) => /test|spec/i.test(p));
  const hasNew = targetFiles.some((f) => f.code.includes('A') || f.code === '??');
  const diffOut = await runGit(root, ['diff', '--cached', '--unified=0'], 4000).catch(() => '');
  const hasFixHint = /\b(fix|bug|error|issue|patch|ssrf|timeout)\b/i.test(diffOut);

  const prefix = allDocs ? 'docs' : allTests ? 'test' : hasFixHint ? 'fix' : hasNew ? 'feat' : 'chore';
  const topNames = paths.slice(0, 3).map((p) => path.basename(p));
  const suffix = paths.length > 3 ? ` (+${paths.length - 3} files)` : '';
  return {
    message: `${prefix}: update ${topNames.join(', ')}${suffix}`,
    stagedCount: stagedFiles.length,
  };
}

export async function commitGitChanges(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  options: { message: string; files?: string[]; pushAfter?: boolean }
): Promise<{ ok: boolean; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const msg = (options.message || '').trim().slice(0, 500);
  if (!msg) throw new Error('MISSING_COMMIT_MESSAGE: Cần nhập nội dung commit.');

  if (Array.isArray(options.files) && options.files.length > 0) {
    const cleanFiles = sanitizeRepoRelativePaths(root, guard, options.files);
    if (cleanFiles.length > 0) {
      await runGit(root, ['add', '--', ...cleanFiles], 15_000);
    }
  }

  let output = await runGit(root, ['commit', '-m', msg], 25_000);
  if (options.pushAfter) {
    try {
      const pushOut = await runGit(root, ['push'], 45_000);
      output = `${output}\n${pushOut}`.trim();
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/has no upstream branch/i.test(errMsg)) {
        const pushOut = await runGit(root, ['push', '-u', 'origin', 'HEAD'], 45_000);
        output = `${output}\n${pushOut}`.trim();
      } else {
        throw err;
      }
    }
  }

  return { ok: true, output: output || 'Đã commit thành công.' };
}

export async function runConflictAction(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  action: 'continue' | 'abort'
): Promise<{ ok: boolean; output: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;

  const op = await detectGitOpState(root);
  if (op.inRebase) {
    if (action === 'abort') {
      await backupBeforeOverwrite(root, guard, 'Sao lưu tự động trước git rebase --abort');
      const out = await runGit(root, ['rebase', '--abort'], 20_000);
      return { ok: true, output: out || 'Đã hủy bỏ quá trình Rebase.' };
    }
    const out = await runGit(root, ['-c', 'core.editor=true', 'rebase', '--continue'], 25_000);
    return { ok: true, output: out || 'Đã tiếp tục Rebase thành công.' };
  }

  if (op.inMerge) {
    if (action === 'abort') {
      await backupBeforeOverwrite(root, guard, 'Sao lưu tự động trước git merge --abort');
      const out = await runGit(root, ['merge', '--abort'], 20_000);
      return { ok: true, output: out || 'Đã hủy bỏ quá trình Merge.' };
    }
    const out = await runGit(root, ['commit', '--no-edit'], 25_000);
    return { ok: true, output: out || 'Đã hoàn tất Merge commit.' };
  }

  throw new Error('NO_ACTIVE_MERGE_OR_REBASE: Hiện không có phiên Merge hoặc Rebase nào đang chạy.');
}

export async function readConflictSnippet(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  filePath: string
): Promise<{ path: string; snippet: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) throw new Error(check.reason);
  const root = check.realPath;
  const resolved = guard.resolveInsideWorkspace(root, filePath);
  if (!resolved.ok) throw new Error(resolved.reason);

  const raw = fs.readFileSync(resolved.realPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const excerpts: string[] = [];
  let inConflict = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('<<<<<<<')) inConflict = true;
    if (inConflict) excerpts.push(`${i + 1}: ${l}`);
    if (l.startsWith('>>>>>>>')) {
      inConflict = false;
      excerpts.push('---');
    }
    if (excerpts.length >= 160) break;
  }
  const snippet = (excerpts.length > 0 ? excerpts.join('\n') : raw).slice(0, 6000);
  return { path: path.relative(root, resolved.realPath).replace(/\\/g, '/'), snippet };
}
