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
    await execFileAsync('git', ['init', baseDir], { timeout: 10_000 });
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

export async function getCheckpointStatus(workspaceRoot: string, guard: WorkspaceGuard): Promise<CheckpointStatus> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);

  let count = 0;
  let latestLabel: string | null = null;
  let latestAt: string | null = null;

  try {
    const countStr = await runShadowGit(gitDir, workTree, ['rev-list', '--count', 'HEAD']);
    count = Number.parseInt(countStr.trim(), 10) || 0;
    if (count > 0) {
      const logLine = await runShadowGit(gitDir, workTree, ['log', '-1', '--format=%s%x09%cI']);
      const [msg, iso] = logLine.trim().split('\t');
      latestLabel = msg || null;
      latestAt = iso || null;
    }
  } catch {
    count = 0;
  }

  let dirty = false;
  try {
    const statusOut = await runShadowGit(gitDir, workTree, ['status', '--porcelain']);
    dirty = statusOut.trim().length > 0;
  } catch {
    dirty = false;
  }

  return { count, dirty, latestLabel, latestAt };
}

export async function createCheckpoint(
  workspaceRoot: string,
  guard: WorkspaceGuard,
  label?: string
): Promise<CheckpointCreateResult> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const current = await getCheckpointStatus(workTree, guard);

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

  const nextStatus = await getCheckpointStatus(workTree, guard);
  return { created: true, status: nextStatus };
}

export async function undoCheckpoint(workspaceRoot: string, guard: WorkspaceGuard): Promise<CheckpointUndoResult> {
  const { gitDir, workTree } = await ensureShadowRepo(workspaceRoot, guard);
  const before = await getCheckpointStatus(workTree, guard);

  if (before.count === 0) {
    return { restored: false, mode: 'none', restoredLabel: null, status: before };
  }

  if (before.dirty) {
    await runShadowGit(gitDir, workTree, ['checkout', 'HEAD', '--', '.']);
    await runShadowGit(gitDir, workTree, ['clean', '-fd']);
    const after = await getCheckpointStatus(workTree, guard);
    return {
      restored: true,
      mode: 'working-tree',
      restoredLabel: before.latestLabel,
      status: after,
    };
  }

  if (before.count >= 2) {
    await runShadowGit(gitDir, workTree, ['reset', '--hard', 'HEAD~1']);
    await runShadowGit(gitDir, workTree, ['clean', '-fd']);
    const after = await getCheckpointStatus(workTree, guard);
    return {
      restored: true,
      mode: 'previous-commit',
      restoredLabel: after.latestLabel,
      status: after,
    };
  }

  return { restored: false, mode: 'none', restoredLabel: before.latestLabel, status: before };
}
