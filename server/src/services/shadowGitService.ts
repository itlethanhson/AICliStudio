import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { APP_DATA_DIR } from '../config/config.js';
import type { WorkspaceGuard } from '../security/workspaceGuard.js';

const execFileAsync = promisify(execFile);

export interface CheckpointStatus {
  count: number;
  dirty: boolean;
  latestLabel: string | null;
  latestAt: string | null;
}

export interface CheckpointCreateResult {
  created: boolean;
  status: CheckpointStatus;
}

export interface CheckpointUndoResult {
  restored: boolean;
  mode: 'working-tree' | 'previous-commit' | 'none';
  restoredLabel: string | null;
  status: CheckpointStatus;
}

export interface CheckpointTimelineEntry {
  hash: string;
  shortHash: string;
  label: string;
  createdAt: string;
  isHead: boolean;
}

export interface CheckpointTimelineResult {
  status: CheckpointStatus;
  entries: CheckpointTimelineEntry[];
}

export interface CheckpointDiffResult {
  hash: string;
  shortHash: string;
  label: string;
  createdAt: string;
  files: Array<{ status: string; path: string }>;
  patch: string;
}

export interface CheckpointRestoreResult {
  restored: boolean;
  restoredHash: string;
  restoredLabel: string | null;
  status: CheckpointStatus;
}

function getShadowPaths(workspaceRealRoot: string): { baseDir: string; gitDir: string } {
  const hash = crypto.createHash('sha256').update(workspaceRealRoot.toLowerCase()).digest('hex').slice(0, 16);
  const baseDir = path.join(APP_DATA_DIR, 'checkpoints', hash);
  const gitDir = path.join(baseDir, '.git');
  return { baseDir, gitDir };
}

async function runShadowGit(gitDir: string, workTree: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--git-dir', gitDir, '--work-tree', workTree, ...args], {
    cwd: workTree,
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

async function ensureShadowRepo(workspaceRoot: string, guard: WorkspaceGuard): Promise<{ gitDir: string; workTree: string }> {
  const check = guard.validateWorkspaceRoot(workspaceRoot);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  const workTree = check.realPath;
  const { baseDir, gitDir } = getShadowPaths(workTree);

  if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
    fs.mkdirSync(baseDir, { recursive: true });
    await execFileAsync('git', ['init', baseDir], { timeout: 10_000, windowsHide: true });
    await runShadowGit(gitDir, workTree, ['config', 'user.name', 'AICliStudio Shadow']);
    await runShadowGit(gitDir, workTree, ['config', 'user.email', 'shadow@aiclistudio.local']);
    await runShadowGit(gitDir, workTree, ['config', 'core.autocrlf', 'false']);

    const excludePath = path.join(gitDir, 'info', 'exclude');
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    fs.writeFileSync(
      excludePath,
      [
        '.git/',
        '.aiclistudio/',
        'node_modules/',
        'dist/',
        'build/',
        'vendor/',
        '',
      ].join('\n'),
      'utf8'
    );
  }

  return { gitDir, workTree };
}

// Every operation uses the same index, including status and first-time setup.
const workspaceQueues = new Map<string, Promise<void>>();

function serialized<Args extends unknown[], Result>(
  operation: (root: string, guard: WorkspaceGuard, ...args: Args) => Promise<Result>
) {
  return async (root: string, guard: WorkspaceGuard, ...args: Args): Promise<Result> => {
    const check = guard.validateWorkspaceRoot(root);
    if (!check.ok) throw new Error(check.reason);
    const key = getShadowPaths(check.realPath).gitDir;
    const previous = workspaceQueues.get(key) ?? Promise.resolve();
    const result = previous.then(() => operation(check.realPath, guard, ...args));
    const tail = result.then(() => {}, () => {});
    workspaceQueues.set(key, tail);
    try {
      return await result;
    } finally {
      if (workspaceQueues.get(key) === tail) workspaceQueues.delete(key);
    }
  };
}

async function getCheckpointStatusUnlocked(workspaceRoot: string, guard: WorkspaceGuard): Promise<CheckpointStatus> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);

  // Porcelain v2 distinguishes an unborn branch from a failed Git command.
  const output = await runShadowGit(gitDir, workTree, ['status', '--porcelain=v2', '--branch', '-z']);
  const records = output.split('\0');
  const dirty = records.some(record => record.length > 0 && !record.startsWith('# '));
  if (records.includes('# branch.oid (initial)')) {
    return { count: 0, dirty, latestLabel: null, latestAt: null };
  }

  const [countText, logLine] = await Promise.all([
    runShadowGit(gitDir, workTree, ['rev-list', '--count', 'HEAD']),
    runShadowGit(gitDir, workTree, ['log', '-1', '--format=%s%x09%cI']),
  ]);
  const count = Number.parseInt(countText, 10);
  const [latestLabel, latestAt] = logLine.trim().split('\t');
  return { count, dirty, latestLabel, latestAt };
}

async function createCheckpointUnlocked(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  label?: string
): Promise<CheckpointCreateResult> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const current = await getCheckpointStatusUnlocked(workTree, guard);

  if (current.count > 0 && !current.dirty) {
    return { created: false, status: current };
  }

  await runShadowGit(gitDir, workTree, ['add', '-A']);
  const safeLabel = (label?.trim() || 'Checkpoint').replace(/[\r\n]+/g, ' ').slice(0, 80);

  if (current.count === 0) {
    await runShadowGit(gitDir, workTree, ['commit', '--allow-empty', '-m', safeLabel]);
  } else {
    const diffCheck = await runShadowGit(gitDir, workTree, ['status', '--porcelain']);
    if (!diffCheck.trim()) {
      return { created: false, status: current };
    }
    await runShadowGit(gitDir, workTree, ['commit', '-m', safeLabel]);
  }

  const nextStatus = await getCheckpointStatusUnlocked(workTree, guard);
  return { created: true, status: nextStatus };
}

const BACKUP_REF_PREFIX = 'refs/aicli-backup/';
const MAX_BACKUP_REFS = 20;

/**
 * Saves the current working tree under a private ref before a destructive restore.
 * It also stages every non-ignored file, so `read-tree --reset -u` can then remove files
 * created since the checkpoint without `git clean`, which could delete files that are
 * not in the backup (e.g. a `.env` that is only ignored by the newer .gitignore).
 */
async function backupWorkingTree(gitDir: string, workTree: string, label: string): Promise<string> {
  await runShadowGit(gitDir, workTree, ['add', '-A']);
  const [treeText, revisions] = await Promise.all([
    runShadowGit(gitDir, workTree, ['write-tree']),
    runShadowGit(gitDir, workTree, ['rev-parse', 'HEAD', 'HEAD^{tree}']),
  ]);
  const tree = treeText.trim();
  const [head, headTree] = revisions.trim().split(/\r?\n/);
  const commit =
    tree === headTree
      ? head
      : (await runShadowGit(gitDir, workTree, ['commit-tree', tree, '-p', head, '-m', label])).trim();

  const refName = `${BACKUP_REF_PREFIX}${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await runShadowGit(gitDir, workTree, ['update-ref', refName, commit]);

  try {
    const refs = (await runShadowGit(gitDir, workTree, ['for-each-ref', '--format=%(refname)', BACKUP_REF_PREFIX]))
      .split(/\r?\n/)
      .filter(Boolean)
      .sort();
    for (const old of refs.slice(0, Math.max(0, refs.length - MAX_BACKUP_REFS))) {
      await runShadowGit(gitDir, workTree, ['update-ref', '-d', old]);
    }
  } catch {
    // Pruning old backups is best effort
  }
  return commit;
}

async function undoCheckpointUnlocked(workspaceRoot: string, guard: WorkspaceGuard): Promise<CheckpointUndoResult> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const before = await getCheckpointStatusUnlocked(workTree, guard);

  if (before.count === 0) {
    return { restored: false, mode: 'none', restoredLabel: null, status: before };
  }

  if (before.dirty) {
    await backupWorkingTree(gitDir, workTree, 'Sao lưu tự động trước khi Undo');
    await runShadowGit(gitDir, workTree, ['read-tree', '--reset', '-u', 'HEAD']);
    const after = await getCheckpointStatusUnlocked(workTree, guard);
    return {
      restored: true,
      mode: 'working-tree',
      restoredLabel: before.latestLabel,
      status: after,
    };
  }

  if (before.count >= 2) {
    await backupWorkingTree(gitDir, workTree, 'Sao lưu tự động trước khi Undo');
    await runShadowGit(gitDir, workTree, ['reset', '--hard', 'HEAD~1']);
    const after = await getCheckpointStatusUnlocked(workTree, guard);
    return {
      restored: true,
      mode: 'previous-commit',
      restoredLabel: after.latestLabel,
      status: after,
    };
  }

  return { restored: false, mode: 'none', restoredLabel: before.latestLabel, status: before };
}

const VALID_HASH_RE = /^[0-9a-f]{7,40}$/i;

async function listCheckpointTimelineUnlocked(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  limit = 40
): Promise<CheckpointTimelineResult> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const status = await getCheckpointStatusUnlocked(workTree, guard);
  if (status.count === 0) {
    return { status, entries: [] };
  }

  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const raw = await runShadowGit(gitDir, workTree, [
    'log',
    '-n',
    String(safeLimit),
    '--format=%H%x09%h%x09%s%x09%cI',
    'HEAD',
    `--glob=${BACKUP_REF_PREFIX}*`,
  ]);

  let headHash = '';
  try {
    headHash = (await runShadowGit(gitDir, workTree, ['rev-parse', 'HEAD'])).trim();
  } catch {
    headHash = '';
  }

  const entries: CheckpointTimelineEntry[] = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [hash, shortHash, label, createdAt] = line.split('\t');
      return {
        hash: hash ?? '',
        shortHash: shortHash ?? '',
        label: label || 'Checkpoint',
        createdAt: createdAt || '',
        isHead: Boolean(headHash && hash === headHash),
      };
    })
    .filter((e) => e.hash.length > 0);

  return { status, entries };
}

async function getCheckpointCommitDiffUnlocked(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  hash: string
): Promise<CheckpointDiffResult> {
  if (!VALID_HASH_RE.test(hash)) {
    throw new Error('INVALID_CHECKPOINT_HASH');
  }
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const resolved = (await runShadowGit(gitDir, workTree, ['rev-parse', '--verify', `${hash}^{commit}`])).trim();
  const [metaRaw, filesRaw, fullPatch] = await Promise.all([
    runShadowGit(gitDir, workTree, ['log', '-1', '--format=%h%x09%s%x09%cI', resolved]),
    runShadowGit(gitDir, workTree, ['diff-tree', '--root', '--no-commit-id', '--name-status', '-r', resolved]),
    runShadowGit(gitDir, workTree, ['show', '--root', '--format=', '--no-color', resolved]),
  ]);
  const [shortHash, label, createdAt] = metaRaw.trim().split('\t');
  const files = filesRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [st, ...rest] = l.split(/\s+/);
      return { status: st || 'M', path: rest.join(' ') };
    });

  let patch = fullPatch;
  if (patch.length > 64_000) {
    patch = `${patch.slice(0, 64_000)}\n\n... (Diff đã được rút gọn ở 64 KB)`;
  }

  return {
    hash: resolved,
    shortHash: shortHash || resolved.slice(0, 7),
    label: label || 'Checkpoint',
    createdAt: createdAt || '',
    files,
    patch: patch.trim(),
  };
}

async function restoreCheckpointByHashUnlocked(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  hash: string
): Promise<CheckpointRestoreResult> {
  if (!VALID_HASH_RE.test(hash)) {
    throw new Error('INVALID_CHECKPOINT_HASH');
  }
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const resolved = (await runShadowGit(gitDir, workTree, ['rev-parse', '--verify', `${hash}^{commit}`])).trim();
  const label = (await runShadowGit(gitDir, workTree, ['log', '-1', '--format=%s', resolved])).trim() || null;

  await backupWorkingTree(gitDir, workTree, 'Sao lưu tự động trước khi khôi phục');
  await runShadowGit(gitDir, workTree, ['read-tree', '--reset', '-u', resolved]);

  const status = await getCheckpointStatusUnlocked(workTree, guard);
  return {
    restored: true,
    restoredHash: resolved,
    restoredLabel: label,
    status,
  };
}

/** Saves the working tree before a Git command that discards changes. The copy appears in /timeline. */
async function backupBeforeOverwriteUnlocked(root: string, guard: WorkspaceGuard, label: string): Promise<void> {
  const { gitDir, workTree } = await ensureShadowRepo(root, guard);
  const { count } = await getCheckpointStatusUnlocked(workTree, guard);
  // The first backup of a project has no commit to build on, so it becomes the first checkpoint.
  if (count === 0) await createCheckpointUnlocked(workTree, guard, label);
  else await backupWorkingTree(gitDir, workTree, label);
}

export const backupBeforeOverwrite = serialized(backupBeforeOverwriteUnlocked);
export const getCheckpointStatus = serialized(getCheckpointStatusUnlocked);
export const createCheckpoint = serialized(createCheckpointUnlocked);
export const undoCheckpoint = serialized(undoCheckpointUnlocked);
export const listCheckpointTimeline = serialized(listCheckpointTimelineUnlocked);
export const getCheckpointCommitDiff = serialized(getCheckpointCommitDiffUnlocked);
export const restoreCheckpointByHash = serialized(restoreCheckpointByHashUnlocked);
