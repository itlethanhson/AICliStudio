import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearWorkspaceSearchCache,
  searchWorkspaceEntries,
  searchWorkspaceFiles,
} from '../../server/src/services/fileSearchService.js';

describe('fileSearchService', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    clearWorkspaceSearchCache();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('shares scans and discards an invalidated scan even when it finishes last', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-search-'));
    tempDirs.push(root);
    const read = vi.spyOn(fs.promises, 'readdir');
    try {
      let finish!: () => void;
      const pending = new Promise<never[]>(resolve => { finish = () => resolve([]); });
      read.mockImplementationOnce(() => pending);
      const first = searchWorkspaceEntries(root, '');
      const second = searchWorkspaceEntries(root, 'a');
      expect(read).toHaveBeenCalledTimes(1);
      clearWorkspaceSearchCache(root);
      fs.writeFileSync(path.join(root, 'dấu.txt'), '');
      expect(await searchWorkspaceFiles(root, 'dấu')).toEqual(['dấu.txt']);
      finish();
      await Promise.all([first, second]);
      expect(await searchWorkspaceFiles(root, '')).toEqual(['dấu.txt']);
      expect(await searchWorkspaceEntries(path.join(root, 'missing'), '')).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });

  it('indexes both directories and files including dot-folders while ignoring heavy/git dirs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-filesearch-'));
    tempDirs.push(root);

    fs.mkdirSync(path.join(root, 'src', 'components'), { recursive: true });
    fs.mkdirSync(path.join(root, '.agents'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(root, '.git', 'objects'), { recursive: true });

    fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'src', 'components', 'Button.tsx'), 'export {};\n');
    fs.writeFileSync(path.join(root, '.agents', 'rules.md'), '# rules\n');
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports={};\n');
    fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    const all = await searchWorkspaceEntries(root, '');
    const paths = all.map((e) => e.path);

    expect(paths).toContain('src/');
    expect(paths).toContain('src/components/');
    expect(paths).toContain('.agents/');
    expect(paths).toContain('.agents/rules.md');
    expect(paths).toContain('src/components/Button.tsx');
    expect(paths.some((p) => p.includes('node_modules'))).toBe(false);
    expect(paths.some((p) => p.includes('.git'))).toBe(false);

    const dirsOnly = await searchWorkspaceEntries(root, 'comp', { kind: 'dir' });
    expect(dirsOnly).toEqual([{ path: 'src/components/', kind: 'dir' }]);

    const filesOnly = await searchWorkspaceEntries(root, 'button', { kind: 'file' });
    expect(filesOnly).toEqual([{ path: 'src/components/Button.tsx', kind: 'file' }]);

    expect(await searchWorkspaceFiles(root, 'rules')).toContain('.agents/rules.md');
  });
});
