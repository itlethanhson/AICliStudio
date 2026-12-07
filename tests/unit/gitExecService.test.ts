import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import { execGitCommandInWorkspace, parseGitCommandChain } from '../../server/src/services/gitExecService.js';

describe('gitExecService', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('parses single and &&-chained git commands with quoted commit messages', () => {
    expect(parseGitCommandChain('git add . && git commit -m "chore: update && fix"')).toEqual([
      ['add', '.'],
      ['commit', '-m', 'chore: update && fix'],
    ]);
  });

  it('rejects non-git commands, placeholder <URL_REPO>, and unsafe shell operators', () => {
    expect(() => parseGitCommandChain('rm -rf /')).toThrow(/INVALID_GIT_COMMAND/);
    expect(() => parseGitCommandChain('git remote add origin <URL_REPO>')).toThrow(/<URL_REPO>/);
    expect(() => parseGitCommandChain('git status; calc.exe')).toThrow(/UNSAFE_SHELL_OPERATOR/);
    expect(() => parseGitCommandChain('git status | cat')).toThrow(/UNSAFE_SHELL_OPERATOR/);
    expect(() => parseGitCommandChain('git log $(whoami)')).toThrow(/UNSAFE_SHELL_OPERATOR/);
  });

  it('executes git init and git status -s inside validated workspace', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-git-exec-'));
    tempDirs.push(tmpDir);
    const guard = new WorkspaceGuard([tmpDir]);

    const initRes = await execGitCommandInWorkspace(tmpDir, guard, 'git init');
    expect(initRes.ok).toBe(true);
    expect(initRes.exitCode).toBe(0);

    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'world', 'utf8');
    const statusRes = await execGitCommandInWorkspace(tmpDir, guard, 'git status -s');
    expect(statusRes.ok).toBe(true);
    expect(statusRes.stdout).toContain('hello.txt');
  });
});
