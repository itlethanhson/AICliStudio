import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import {
  listWorkspaceTree,
  readWorkspaceFile,
  writeWorkspaceFile,
} from '../../server/src/services/ideService.js';

describe('ideService', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const dir of tempRoots.splice(0, tempRoots.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createWorkspace(): { root: string; guard: WorkspaceGuard } {
    const raw = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-ide-'));
    const root = fs.realpathSync.native(raw);
    tempRoots.push(root);
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(root, 'README.md'), '# Demo\n', 'utf8');
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), '// skip\n', 'utf8');
    const guard = new WorkspaceGuard([root]);
    return { root, guard };
  }

  it('lists workspace tree and ignores node_modules', () => {
    const { root, guard } = createWorkspace();
    const entries = listWorkspaceTree(root, guard);
    const names = entries.map((e) => e.name);
    expect(names).toContain('src');
    expect(names).toContain('README.md');
    expect(names).not.toContain('node_modules');
  });

  it('reads and writes workspace files with language detection', () => {
    const { root, guard } = createWorkspace();
    const initial = readWorkspaceFile(root, guard, 'src/app.ts');
    expect(initial.language).toBe('typescript');
    expect(initial.content).toContain('export const x = 1;');

    const writeRes = writeWorkspaceFile(root, guard, 'src/app.ts', 'export const x = 2;\n');
    expect(writeRes.ok).toBe(true);
    const updated = readWorkspaceFile(root, guard, 'src/app.ts');
    expect(updated.content).toBe('export const x = 2;\n');
  });

  it('rejects path traversal outside workspace root', () => {
    const { root, guard } = createWorkspace();
    expect(() => readWorkspaceFile(root, guard, '../outside.txt')).toThrow();
    expect(() => writeWorkspaceFile(root, guard, '../outside.txt', 'evil')).toThrow();
    expect(() => listWorkspaceTree(root, guard, '..')).toThrow();
  });
});
