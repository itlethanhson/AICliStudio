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

export class CheckpointError extends Error {
  constructor(readonly code: 'CHECKPOINT_PENDING' | 'CHECKPOINT_TOO_LARGE', message: string) {
    super(message);
    this.name = 'CheckpointError';
  }
}

/** Limits are an object so tests can shorten them. */
export const checkpointLimits = {
  /** How long a prompt waits before the user is told. The scan goes on without it. */
  waitMs: 20_000,
  /** The same when Enter was already sent: a later scan could contain the AI's own edits. */
  sentWaitMs: 3_000,
  /** How long one command that writes the index may run. */
  indexMs: 5 * 60_000,
  /** After a long scan failed, do not start another one for this long. */
  retryAfterMs: 30 * 60_000,
};
/** Far longer than any index command may run, so no live process can own a lock this old. */
const STALE_LOCK_MS = 30 * 60_000;
const INDEX_COMMANDS = new Set(['add', 'reset', 'read-tree']);

let gitProgram: Promise<string> | null = null;

/**
 * On Windows `git` on PATH is a launcher. Killing it leaves the real Git running, still holding index.lock,
 * so start the real one directly.
 */
function resolveGit(): Promise<string> {
  gitProgram ??= (async () => {
    if (process.platform !== 'win32') return 'git';
    try {
      const { stdout } = await execFileAsync('git', ['--exec-path'], { timeout: 10_000, windowsHide: true });
      const real = path.join(stdout.trim(), 'git.exe');
      return fs.existsSync(real) ? real : 'git';
    } catch {
      return 'git';
    }
  })();
  return gitProgram;
}

/** Windows lets a lock be deleted while Git is using it, so only remove one that cannot have an owner. */
function removeLock(gitDir: string, isDead: (createdMs: number) => boolean): void {
  const lock = path.join(gitDir, 'index.lock');
  try {
    if (isDead(fs.statSync(lock).mtimeMs)) fs.unlinkSync(lock);
  } catch {
    // No lock, or it cannot be removed: Git reports that itself
  }
}

async function runShadowGit(gitDir: string, workTree: string, args: string[]): Promise<string> {
  const git = await resolveGit();
  const writesIndex = INDEX_COMMANDS.has(args[0]);
  if (writesIndex) removeLock(gitDir, (created) => Date.now() - created > STALE_LOCK_MS);
  const lockedBefore = writesIndex && fs.existsSync(path.join(gitDir, 'index.lock'));
  try {
    const { stdout } = await execFileAsync(git, ['--no-optional-locks', '--git-dir', gitDir, '--work-tree', workTree, ...args], {
      cwd: workTree,
      timeout: writesIndex ? checkpointLimits.indexMs : 15_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch (err) {
    // A killed Git cannot clean up. The lock is ours because it was not there before and the process is gone.
    if (writesIndex && !lockedBefore && git !== 'git' && (err as { killed?: boolean }).killed) removeLock(gitDir, () => true);
    throw err;
  }
}

const failedScans = new Map<string, { until: number; error: unknown }>();

/** Stages every change. A long scan that failed is remembered, so the reason is shown at once instead of scanning again. */
async function stageAll(gitDir: string, workTree: string): Promise<void> {
  const failed = failedScans.get(gitDir);
  if (failed && failed.until > Date.now()) throw failed.error;
  failedScans.delete(gitDir);
  const startedAt = Date.now();
  try {
    await runShadowGit(gitDir, workTree, ['add', '-A']);
  } catch (err) {
    const error = (err as { killed?: boolean }).killed
      ? new CheckpointError(
          'CHECKPOINT_TOO_LARGE',
          'Thư mục dự án quá lớn nên không lưu được checkpoint. Hãy mở thư mục con cần làm việc, hoặc thêm file nặng vào .gitignore rồi khởi động lại server.'
        )
      : err;
    // Nobody was waiting any more, or it would take as long again.
    if (error !== err || Date.now() - startedAt >= checkpointLimits.waitMs) {
      failedScans.set(gitDir, { until: Date.now() + checkpointLimits.retryAfterMs, error });
    }
    throw error;
  }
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

interface ShadowHead {
  hash: string;
  tree: string;
  count: number;
  latestLabel: string;
  latestAt: string;
}

/** The newest checkpoint, or null before the first one. Does not look at the working tree. */
async function readShadowHead(gitDir: string, workTree: string): Promise<ShadowHead | null> {
  // Unlike `log HEAD`, for-each-ref succeeds with no output on an unborn branch, so a failed command stays an error.
  const [refs, countText] = await Promise.all([
    runShadowGit(gitDir, workTree, [
      'for-each-ref',
      '--format=%(HEAD)%09%(objectname)%09%(tree)%09%(committerdate:iso-strict)%09%(contents:subject)',
      'refs/heads',
    ]),
    runShadowGit(gitDir, workTree, ['rev-list', '--count', '--branches']),
  ]);
  const line = refs.split(/\r?\n/).find((ref) => ref.startsWith('*'));
  if (!line) return null;
  const [, hash, tree, latestAt, ...label] = line.split('\t');
  return { hash, tree, count: Number.parseInt(countText, 10), latestLabel: label.join('\t'), latestAt };
}

function toStatus(head: ShadowHead | null, dirty: boolean): CheckpointStatus {
  return {
    count: head?.count ?? 0,
    dirty,
    latestLabel: head?.latestLabel ?? null,
    latestAt: head?.latestAt ?? null,
  };
}

async function getCheckpointStatusUnlocked(workspaceRoot: string, guard: WorkspaceGuard): Promise<CheckpointStatus> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const [changes, head] = await Promise.all([
    runShadowGit(gitDir, workTree, ['status', '--porcelain', '-z']),
    readShadowHead(gitDir, workTree),
  ]);
  return toStatus(head, changes.length > 0);
}

function pendingError(): CheckpointError {
  return new CheckpointError(
    'CHECKPOINT_PENDING',
    'Dự án có nhiều file nên đang quét ở nền. Các prompt sau vài phút nữa sẽ có mốc.'
  );
}

/** `git commit` used to do this; `commit-tree` does not. */
const GC_EVERY = 50;

/**
 * It must finish before the AI edits a file, so it scans the working tree once and starts as few processes as possible
 * (each one costs about 40 ms on Windows).
 */
async function createCheckpointUnlocked(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  label?: string,
  wait?: { over: boolean }
): Promise<CheckpointCreateResult> {
  // Nobody waits for this one any more; an earlier scan is already filling the index.
  if (wait?.over) throw pendingError();
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  // Staging does not move the branch, so the current checkpoint can be read meanwhile.
  const [head] = await Promise.all([
    readShadowHead(gitDir, workTree),
    stageAll(gitDir, workTree),
  ]);
  // The prompt may have been sent without a checkpoint by now, so these files may already hold the AI's edits.
  if (wait?.over) throw pendingError();
  const tree = (await runShadowGit(gitDir, workTree, ['write-tree'])).trim();
  if (head?.tree === tree) return { created: false, status: toStatus(head, false) };

  const safeLabel = (label?.trim() || 'Checkpoint').replace(/[\r\n]+/g, ' ').slice(0, 80);
  const parent = head ? ['-p', head.hash] : [];
  const hash = (await runShadowGit(gitDir, workTree, ['commit-tree', tree, ...parent, '-m', safeLabel])).trim();
  // The old value makes Git refuse if something else moved the branch; zeros mean it must not exist yet.
  await runShadowGit(gitDir, workTree, ['update-ref', '-m', 'checkpoint', 'HEAD', hash, head?.hash ?? '0'.repeat(hash.length)]);

  const count = (head?.count ?? 0) + 1;
  if (count % GC_EVERY === 0) {
    // Best effort, and not awaited: Git allows other commands on the repository while it packs.
    execFile('git', ['--git-dir', gitDir, 'gc', '--auto', '--quiet'], { windowsHide: true, timeout: 10 * 60_000 }, () => {});
  }
  const saved = { hash, tree, count, latestLabel: safeLabel, latestAt: new Date().toISOString() };
  return { created: true, status: toStatus(saved, false) };
}

/** Reads changed files into the index while the user is still typing, so the checkpoint before Enter is quick. */
async function prepareCheckpointUnlocked(workspaceRoot: string, guard: WorkspaceGuard): Promise<void> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  await stageAll(gitDir, workTree);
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
  await stageAll(gitDir, workTree);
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
const createCheckpointQueued = serialized(createCheckpointUnlocked);

/** Gives up waiting after `waitMs`. The scan continues, so a later attempt is quick, but saves no checkpoint. */
export async function createCheckpoint(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  label?: string,
  waitMs = checkpointLimits.waitMs
): Promise<CheckpointCreateResult> {
  const wait = { over: false };
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      wait.over = true;
      reject(pendingError());
    }, waitMs);
  });
  try {
    return await Promise.race([createCheckpointQueued(workspaceRoot, guard, label, wait), limit]);
  } finally {
    clearTimeout(timer);
  }
}
export const prepareCheckpoint = serialized(prepareCheckpointUnlocked);
export const undoCheckpoint = serialized(undoCheckpointUnlocked);
export const listCheckpointTimeline = serialized(listCheckpointTimelineUnlocked);
export const getCheckpointCommitDiff = serialized(getCheckpointCommitDiffUnlocked);
export const restoreCheckpointByHash = serialized(restoreCheckpointByHashUnlocked);
