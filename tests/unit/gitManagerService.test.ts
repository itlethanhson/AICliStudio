import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import {
  createGitBranch,
  deleteGitBranch,
  getGitIdentityAndRemote,
  initGitRepoWithGitignore,
  listGitBranches,
  saveGitIdentity,
  switchGitBranch,
  validateBranchName,
  validateOwnerRepo,
  validateRemoteUrl,
  validateRepoName,
} from '../../server/src/services/gitManagerService.js';

describe('gitManagerService', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('validates branch names and remote URLs strictly', () => {
    expect(validateBranchName('feat/git-manager')).toBe('feat/git-manager');
    expect(() => validateBranchName('-rf')).toThrow(/INVALID_BRANCH_NAME/);
    expect(() => validateBranchName('a..b')).toThrow(/INVALID_BRANCH_NAME/);
    expect(validateRemoteUrl('https://github.com/user/repo.git')).toBe('https://github.com/user/repo.git');
    expect(validateRemoteUrl('git@github.com:user/repo.git')).toBe('git@github.com:user/repo.git');
    expect(() => validateRemoteUrl('file:///etc/passwd')).toThrow(/INVALID_REMOTE_URL/);
    expect(validateRepoName('my-app_v1')).toBe('my-app_v1');
    expect(() => validateRepoName('foo/bar')).toThrow(/INVALID_REPO_NAME/);
    expect(() => validateRepoName('..')).toThrow(/INVALID_REPO_NAME/);
    expect(validateOwnerRepo('itlethanhson/AICliStudio')).toBe('itlethanhson/AICliStudio');
    expect(() => validateOwnerRepo('invalid')).toThrow(/INVALID_OWNER_REPO/);
    expect(() => validateOwnerRepo('a/../b')).toThrow(/INVALID_OWNER_REPO/);
  });

  it('initializes git with .gitignore, saves local identity, and manages branches', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-git-mgr-'));
    tempDirs.push(tmpDir);
    const guard = new WorkspaceGuard([tmpDir]);

    const info = await initGitRepoWithGitignore(tmpDir, guard, 'node');
    expect(info.isGitRepo).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.gitignore'))).toBe(true);

    const afterId = await saveGitIdentity(tmpDir, guard, {
      scope: 'local',
      name: 'Test User',
      email: 'test@example.com',
    });
    expect(afterId.localIdentity).toEqual({ name: 'Test User', email: 'test@example.com' });

    fs.writeFileSync(path.join(tmpDir, 'README.md'), '# hello\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpDir });

    const created = await createGitBranch(tmpDir, guard, 'feat/demo', true);
    expect(created.branch).toBe('feat/demo');

    const listed = await listGitBranches(tmpDir, guard);
    expect(listed.current).toBe('feat/demo');
    expect(listed.branches.some((b) => b.name === 'feat/demo' && b.isCurrent)).toBe(true);

    const baseBranch = listed.branches.find((b) => b.name !== 'feat/demo' && !b.isRemote)!.name;
    await switchGitBranch(tmpDir, guard, baseBranch);
    await deleteGitBranch(tmpDir, guard, 'feat/demo');

    const afterDelete = await listGitBranches(tmpDir, guard);
    expect(afterDelete.branches.some((b) => b.name === 'feat/demo')).toBe(false);

    const finalInfo = await getGitIdentityAndRemote(tmpDir, guard);
    expect(finalInfo.currentBranch).toBe(baseBranch);
  }, 15_000);
});
