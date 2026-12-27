import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_DATA_DIR } from '../../server/src/config/config.js';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import { discardsChanges, execSafeShellInWorkspace, parseSafeShellCommandChain } from '../../server/src/services/gitExecService.js';
import { runGitSyncAction } from '../../server/src/services/gitManagerService.js';
import { listCheckpointTimeline, restoreCheckpointByHash } from '../../server/src/services/shadowGitService.js';

const EDITOR_VARS = ['GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'EDITOR', 'VISUAL'];

describe('preset Git commands on real repositories', { timeout: 30_000 }, () => {
  let root: string;
  let mine: string;
  let other: string;
  let guard: WorkspaceGuard;
  const savedEnv = new Map<string, string | undefined>();

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (dir: string, file: string, text: string) => fs.writeFileSync(path.join(dir, file), text, 'utf8');
  const read = (file: string) => fs.readFileSync(path.join(mine, file), 'utf8').replace(/\r/g, '');
  const commit = (dir: string, file: string, text: string) => {
    write(dir, file, text);
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', `${file} ${text.trim()}`);
  };
  const run = (command: string) => execSafeShellInWorkspace(mine, guard, command);

  beforeEach(() => {
    for (const name of EDITOR_VARS) {
      savedEnv.set(name, process.env[name]);
      delete process.env[name];
    }
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-git-presets-')));
    mine = path.join(root, 'mine');
    other = path.join(root, 'other');
    git(root, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
    for (const dir of [mine, other]) {
      git(root, 'clone', '-q', 'remote.git', dir);
      git(dir, 'config', 'user.name', 'Test');
      git(dir, 'config', 'user.email', 'test@example.com');
      git(dir, 'config', 'core.autocrlf', 'false');
      // An editor that always fails: a command that opens it cannot pass.
      git(dir, 'config', 'core.editor', 'false');
    }
    git(mine, 'switch', '-qc', 'main');
    commit(mine, 'app.txt', 'one\n');
    git(mine, 'push', '-qu', 'origin', 'main');
    git(other, 'pull', '-q', 'origin', 'main');
    guard = new WorkspaceGuard([mine]);
  });

  afterEach(() => {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const hash = crypto.createHash('sha256').update(mine.toLowerCase()).digest('hex').slice(0, 16);
    fs.rmSync(path.join(APP_DATA_DIR, 'checkpoints', hash), { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const remoteChange = (text: string) => {
    commit(other, 'app.txt', text);
    git(other, 'push', '-q', 'origin', 'HEAD:main');
  };

  it('finishes a conflicted pull with rebase --continue without opening an editor', async () => {
    remoteChange('remote\n');
    commit(mine, 'app.txt', 'local\n');

    const pull = await run('git pull --rebase --autostash');
    expect(pull.ok).toBe(false);
    expect(pull.hint).toContain('app.txt');
    expect(pull.hint).toContain('git rebase --continue');

    write(mine, 'app.txt', 'both\n');
    expect(await run('git add . && git rebase --continue')).toMatchObject({ ok: true });
    expect((await run('git push')).ok).toBe(true);
    expect(git(mine, 'status', '-sb')).toBe('## main...origin/main');
  });

  it('reports a conflict from autostash even though Git exits 0', async () => {
    remoteChange('remote\n');
    write(mine, 'app.txt', 'unsaved\n');
    const pull = await run('git pull --rebase --autostash && git push');
    expect(pull.ok).toBe(false);
    expect(pull.hint).toContain('git stash list');
    expect(git(mine, 'stash', 'list')).toContain('autostash');
  });

  it('reports the same conflict for the status bar pull', async () => {
    remoteChange('remote\n');
    write(mine, 'app.txt', 'unsaved\n');
    await expect(runGitSyncAction(mine, guard, 'pull')).rejects.toThrow(/conflict.*app\.txt/);
  });

  it('merges a branch into main, then finishes a conflicted merge', async () => {
    git(mine, 'switch', '-qc', 'feat/a');
    commit(mine, 'a.txt', 'a\n');
    for (const command of ['git switch main', 'git pull --rebase --autostash', 'git merge feat/a', 'git push']) {
      expect(await run(command), command).toMatchObject({ ok: true });
    }

    git(mine, 'switch', '-qc', 'feat/b');
    commit(mine, 'app.txt', 'branch\n');
    git(mine, 'switch', '-q', 'main');
    commit(mine, 'app.txt', 'main\n');
    const merge = await run('git merge feat/b');
    expect(merge.ok).toBe(false);
    expect(merge.hint).toContain('git commit --no-edit');
    const check = await run('git diff --check');
    expect(check.ok).toBe(false);
    expect(check.stdout).toContain('leftover conflict marker');

    write(mine, 'app.txt', 'both\n');
    expect((await run('git diff --check')).ok).toBe(true);
    expect((await run('git add . && git commit --no-edit')).ok).toBe(true);
    expect(git(mine, 'branch', '--merged')).toContain('feat/b');
  });

  it('backs up unsaved changes before git restore, on the first and later runs', async () => {
    const seen = new Set<string>();
    for (const text of ['draft 1\n', 'draft 2\n']) {
      write(mine, 'app.txt', text);
      expect((await run('git restore .')).ok).toBe(true);
      expect(read('app.txt')).toBe('one\n');
      const { entries } = await listCheckpointTimeline(mine, guard);
      const saved = entries.find((entry) => entry.label.includes('git restore .') && !seen.has(entry.hash));
      expect(saved).toBeDefined();
      seen.add(saved!.hash);
      await restoreCheckpointByHash(mine, guard, saved!.hash);
      expect(read('app.txt')).toBe(text);
    }
  });

  it('explains rejected pushes, missing upstream and empty commits', async () => {
    remoteChange('remote\n');
    commit(mine, 'mine.txt', 'x\n');
    expect((await run('git push')).hint).toContain('git pull --rebase --autostash');
    git(mine, 'switch', '-qc', 'feat/new');
    expect((await run('git push')).hint).toContain('git push -u origin HEAD');
    const pull = await run('git pull --rebase --autostash');
    expect(pull.ok).toBe(false);
    expect(pull.hint).toContain('git push -u origin HEAD');
    await expect(runGitSyncAction(mine, guard, 'pull')).rejects.toThrow(/git push -u origin HEAD/);
    // The suggested command works, and pull works after it.
    expect((await run('git push -u origin HEAD')).ok).toBe(true);
    expect((await run('git pull --rebase --autostash')).ok).toBe(true);
    expect((await run('git add . && git commit -m "x"')).hint).toContain('Không có thay đổi');
  });

  it('names the value still to fill in, but allows angle brackets inside quotes', () => {
    expect(() => parseSafeShellCommandChain('git merge <ten-nhanh>')).toThrow(/thay <ten-nhanh>/);
    expect(() => parseSafeShellCommandChain('git log < file')).toThrow(/UNSAFE_SHELL_OPERATOR/);
    expect(parseSafeShellCommandChain('git commit -m "use <b>"')[0].args[2]).toBe('use <b>');
  });

  it('knows which commands discard changes', () => {
    for (const command of ['restore .', 'restore --staged --worktree .', 'reset --hard', 'checkout -- a', 'checkout a', 'switch -f x', 'merge --abort']) {
      expect(discardsChanges(command.split(' ')), command).toBe(true);
    }
    for (const command of ['restore --staged .', 'reset HEAD~1', 'checkout -b x', 'switch x', 'merge x', 'status']) {
      expect(discardsChanges(command.split(' ')), command).toBe(false);
    }
  });
});
