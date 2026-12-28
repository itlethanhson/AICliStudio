import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_DATA_DIR } from '../../server/src/config/config.js';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import {
  checkpointLimits,
  createCheckpoint,
  getCheckpointCommitDiff,
  getCheckpointStatus,
  listCheckpointTimeline,
  prepareCheckpoint,
  restoreCheckpointByHash,
  undoCheckpoint,
} from '../../server/src/services/shadowGitService.js';

describe('ShadowGitService (/undo)', () => {
  let tmpDir: string;
  let realWs: string;
  let guard: WorkspaceGuard;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-shadow-'));
    realWs = fs.realpathSync.native(tmpDir);
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 1;\n', 'utf8');
    guard = new WorkspaceGuard([realWs]);
  });

  afterAll(() => {
    const hash = crypto.createHash('sha256').update(realWs.toLowerCase()).digest('hex').slice(0, 16);
    fs.rmSync(path.join(APP_DATA_DIR, 'checkpoints', hash), { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates shadow checkpoints outside workspace and restores working tree on undo', async () => {
    const c1 = await createCheckpoint(realWs, guard, 'Before turn 1');
    expect(c1.created).toBe(true);
    expect(c1.status.count).toBe(1);
    expect(fs.existsSync(path.join(realWs, '.git'))).toBe(false);

    // Simulate AI editing app.ts and creating temp.ts
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(realWs, 'temp.ts'), 'export const x = 1;\n', 'utf8');

    const stDirty = await getCheckpointStatus(realWs, guard);
    expect(stDirty.dirty).toBe(true);

    const undo1 = await undoCheckpoint(realWs, guard);
    expect(undo1.restored).toBe(true);
    expect(undo1.mode).toBe('working-tree');
    expect(fs.readFileSync(path.join(realWs, 'app.ts'), 'utf8')).toBe('const v = 1;\n');
    expect(fs.existsSync(path.join(realWs, 'temp.ts'))).toBe(false);
  });

  it('steps back to previous commit when working tree is clean and >= 2 checkpoints exist', async () => {
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 3;\n', 'utf8');
    const c2 = await createCheckpoint(realWs, guard, 'Turn 2');
    expect(c2.created).toBe(true);
    expect(c2.status.count).toBe(2);

    const undo2 = await undoCheckpoint(realWs, guard);
    expect(undo2.restored).toBe(true);
    expect(undo2.mode).toBe('previous-commit');
    expect(fs.readFileSync(path.join(realWs, 'app.ts'), 'utf8')).toBe('const v = 1;\n');
  });

  it('lists timeline, returns commit diff, and restores a specific checkpoint by hash', async () => {
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 10;\n', 'utf8');
    await createCheckpoint(realWs, guard, 'Milestone A');

    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 20;\n', 'utf8');
    fs.writeFileSync(path.join(realWs, 'extra.ts'), 'export const y = 2;\n', 'utf8');
    await createCheckpoint(realWs, guard, 'Milestone B');

    const tl = await listCheckpointTimeline(realWs, guard);
    expect(tl.entries.length).toBeGreaterThanOrEqual(2);
    expect(tl.entries[0].label).toBe('Milestone B');
    expect(tl.entries[0].isHead).toBe(true);

    const diffB = await getCheckpointCommitDiff(realWs, guard, tl.entries[0].hash);
    expect(diffB.files.some((f) => f.path === 'extra.ts')).toBe(true);
    expect(diffB.patch).toContain('const v = 20;');

    const milestoneA = tl.entries.find((e) => e.label === 'Milestone A')!;
    const restored = await restoreCheckpointByHash(realWs, guard, milestoneA.hash);
    expect(restored.restored).toBe(true);
    expect(fs.readFileSync(path.join(realWs, 'app.ts'), 'utf8')).toBe('const v = 10;\n');
    expect(fs.existsSync(path.join(realWs, 'extra.ts'))).toBe(false);
  });

  it('backs up unsaved work before undo and restore so it can be recovered', async () => {
    await createCheckpoint(realWs, guard, 'Backup base');
    fs.writeFileSync(path.join(realWs, 'app.ts'), 'const v = 99;\n', 'utf8');
    fs.writeFileSync(path.join(realWs, 'unsaved.ts'), 'export const z = 3;\n', 'utf8');

    const undo = await undoCheckpoint(realWs, guard);
    expect(undo.mode).toBe('working-tree');
    expect(undo.status.dirty).toBe(false);
    expect(fs.existsSync(path.join(realWs, 'unsaved.ts'))).toBe(false);

    const tl = await listCheckpointTimeline(realWs, guard);
    const backup = tl.entries.find((e) => e.label === 'Sao lưu tự động trước khi Undo')!;
    expect(backup).toBeTruthy();
    expect(backup.isHead).toBe(false);

    await restoreCheckpointByHash(realWs, guard, backup.hash);
    expect(fs.readFileSync(path.join(realWs, 'app.ts'), 'utf8')).toBe('const v = 99;\n');
    expect(fs.readFileSync(path.join(realWs, 'unsaved.ts'), 'utf8')).toBe('export const z = 3;\n');
  });

  it('keeps the undone commit reachable in the timeline', async () => {
    await createCheckpoint(realWs, guard, 'Will be undone');
    const undo = await undoCheckpoint(realWs, guard);
    expect(undo.mode).toBe('previous-commit');
    const tl = await listCheckpointTimeline(realWs, guard);
    expect(tl.entries.some((e) => e.label === 'Will be undone' && !e.isHead)).toBe(true);
  });

  it('never deletes a file that was only ignored by the newer .gitignore', async () => {
    await createCheckpoint(realWs, guard, 'Before gitignore');
    fs.writeFileSync(path.join(realWs, '.gitignore'), '.env\n', 'utf8');
    fs.writeFileSync(path.join(realWs, '.env'), 'SECRET=1\n', 'utf8');

    const undo = await undoCheckpoint(realWs, guard);
    expect(undo.restored).toBe(true);
    expect(fs.existsSync(path.join(realWs, '.gitignore'))).toBe(false);
    expect(fs.readFileSync(path.join(realWs, '.env'), 'utf8')).toBe('SECRET=1\n');
  });
});

it('prepares ahead of time without saving a checkpoint or missing later edits', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-prepare-')));
  const guard = new WorkspaceGuard([root]);
  const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
  try {
    fs.writeFileSync(path.join(root, 'a.txt'), 'one');
    await prepareCheckpoint(root, guard);
    expect(await getCheckpointStatus(root, guard)).toEqual({ count: 0, dirty: true, latestLabel: null, latestAt: null });

    const label = 'Sửa\tgiỏ hàng';
    expect((await createCheckpoint(root, guard, label)).status).toMatchObject({ count: 1, dirty: false, latestLabel: label });
    const saved = await getCheckpointStatus(root, guard);
    expect(saved).toMatchObject({ count: 1, dirty: false, latestLabel: label });
    expect(Number.isNaN(Date.parse(saved.latestAt!))).toBe(false);
    expect((await createCheckpoint(root, guard, 'nothing new')).created).toBe(false);

    // Edited, prepared, then edited again before Enter: the checkpoint holds the last version.
    fs.writeFileSync(path.join(root, 'a.txt'), 'two');
    fs.writeFileSync(path.join(root, 'new.txt'), 'new');
    await prepareCheckpoint(root, guard);
    fs.writeFileSync(path.join(root, 'a.txt'), 'three');
    expect((await createCheckpoint(root, guard, 'second')).status.count).toBe(2);

    // Undo works the same when files were only prepared.
    fs.writeFileSync(path.join(root, 'a.txt'), 'four');
    fs.writeFileSync(path.join(root, 'extra.txt'), 'extra');
    fs.rmSync(path.join(root, 'new.txt'));
    await prepareCheckpoint(root, guard);
    expect((await undoCheckpoint(root, guard)).mode).toBe('working-tree');
    expect([read('a.txt'), read('new.txt'), fs.existsSync(path.join(root, 'extra.txt'))]).toEqual(['three', 'new', false]);
  } finally {
    const hash = crypto.createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
    fs.rmSync(path.join(APP_DATA_DIR, 'checkpoints', hash), { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('slow scans and leftover locks', () => {
  const limits = { ...checkpointLimits };
  let root: string;
  let guard: WorkspaceGuard;
  let shadow: string;
  let lock: string;

  beforeEach(async () => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-lock-')));
    guard = new WorkspaceGuard([root]);
    const hash = crypto.createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
    shadow = path.join(APP_DATA_DIR, 'checkpoints', hash);
    lock = path.join(shadow, '.git', 'index.lock');
    fs.writeFileSync(path.join(root, 'a.txt'), 'one');
    await createCheckpoint(root, guard, 'first');
  });

  afterEach(() => {
    Object.assign(checkpointLimits, limits);
    fs.rmSync(shadow, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Random data, so Git needs clearly longer than the limits below.
  const writeBig = () => fs.writeFileSync(path.join(root, 'big.bin'), crypto.randomBytes(96 * 1024 * 1024));

  it('removes a lock left by a crash long ago but respects a recent one', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'two');
    fs.writeFileSync(lock, '');
    await expect(createCheckpoint(root, guard, 'locked')).rejects.toThrow('index.lock');
    expect(fs.existsSync(lock)).toBe(true);

    const old = new Date(Date.now() - 60 * 60_000);
    fs.utimesSync(lock, old, old);
    expect((await createCheckpoint(root, guard, 'second')).status.count).toBe(2);
  });

  it('stops Git for real when a scan runs out of time, and does not scan again on the next prompt', async () => {
    writeBig();
    checkpointLimits.indexMs = 300;
    await expect(createCheckpoint(root, guard, 'slow')).rejects.toMatchObject({ code: 'CHECKPOINT_TOO_LARGE' });
    expect(fs.existsSync(lock)).toBe(false);
    const index = fs.statSync(path.join(shadow, '.git', 'index')).mtimeMs;

    checkpointLimits.indexMs = limits.indexMs;
    await expect(createCheckpoint(root, guard, 'again')).rejects.toMatchObject({ code: 'CHECKPOINT_TOO_LARGE' });
    // A Git that survived the kill would finish by now and replace the index.
    await new Promise((resolve) => setTimeout(resolve, 4000));
    expect(fs.statSync(path.join(shadow, '.git', 'index')).mtimeMs).toBe(index);
    expect((await getCheckpointStatus(root, guard)).count).toBe(1);
  }, 30_000);

  it('stops waiting without saving a late checkpoint, then succeeds once the scan is done', async () => {
    writeBig();
    await expect(createCheckpoint(root, guard, 'late', 300)).rejects.toMatchObject({ code: 'CHECKPOINT_PENDING' });
    // Queued behind the scan, so this also waits for it.
    expect((await getCheckpointStatus(root, guard)).count).toBe(1);

    expect((await createCheckpoint(root, guard, 'retry')).status).toMatchObject({ count: 2, latestLabel: 'retry' });
  }, 30_000);
});

it('serializes simultaneous checkpoints from two tabs in a new workspace', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tabs-')));
  const guard = new WorkspaceGuard([root]);
  try {
    fs.writeFileSync(path.join(root, 'file.txt'), 'before');
    const results = await Promise.all([createCheckpoint(root, guard, 'first'), createCheckpoint(root, guard, 'second')]);
    expect(results.map(result => result.created)).toEqual([true, false]);
    expect(results[1].status.latestLabel).toBe('first');
  } finally {
    const hash = crypto.createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
    fs.rmSync(path.join(APP_DATA_DIR, 'checkpoints', hash), { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
