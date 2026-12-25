import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exportConversationBundle,
  exportPinnedConversationsBatch,
  importConversationBundle,
  readImportedConversationMeta,
} from '../../server/src/services/conversationPortabilityService.js';

// The bundle fixtures belong to a temporary Agy profile.
vi.mock('../../server/src/adapters/AgyAdapter.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/src/adapters/AgyAdapter.js')>(),
  resolveAgyEntry: () => null,
}));

describe('conversationPortabilityService', () => {
  const tempDirs: string[] = [];
  const origBase = process.env.AICLI_AGY_BASE_DIR;
  const origMeta = process.env.AICLI_IMPORTED_CONVS_FILE;

  afterEach(() => {
    if (origBase === undefined) delete process.env.AICLI_AGY_BASE_DIR;
    else process.env.AICLI_AGY_BASE_DIR = origBase;
    if (origMeta === undefined) delete process.env.AICLI_IMPORTED_CONVS_FILE;
    else process.env.AICLI_IMPORTED_CONVS_FILE = origMeta;

    for (const d of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('exports and imports a conversation bundle (.pb + brain files) across machines', async () => {
    const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-port-src-'));
    const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-port-dst-'));
    tempDirs.push(srcRoot, dstRoot);

    const convId = '11111111-2222-3333-4444-555555555555';
    fs.mkdirSync(path.join(srcRoot, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'brain', convId, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'conversations', `${convId}.pb`), Buffer.from('proto-binary-data'));
    fs.writeFileSync(path.join(srcRoot, 'brain', convId, 'task.md'), '# Portable Task\n', 'utf8');
    fs.writeFileSync(path.join(srcRoot, 'brain', convId, 'scratch', 'note.txt'), 'hello', 'utf8');

    process.env.AICLI_AGY_BASE_DIR = srcRoot;
    process.env.AICLI_IMPORTED_CONVS_FILE = path.join(srcRoot, 'imported.json');

    const exported = await exportConversationBundle(convId);
    expect(exported.fileName).toMatch(/\.aicli-conv\.gz$/);
    expect(exported.sizeBytes).toBeGreaterThan(0);

    // Switch to clean target machine dirs
    process.env.AICLI_AGY_BASE_DIR = dstRoot;
    process.env.AICLI_IMPORTED_CONVS_FILE = path.join(dstRoot, 'imported.json');

    const imported = importConversationBundle(exported.dataBase64);
    expect(imported.ok).toBe(true);
    expect(imported.id).toBe(convId);
    expect(imported.restoredFiles).toBe(3);

    expect(fs.readFileSync(path.join(dstRoot, 'conversations', `${convId}.pb`)).toString()).toBe('proto-binary-data');
    expect(fs.readFileSync(path.join(dstRoot, 'brain', convId, 'task.md'), 'utf8')).toBe('# Portable Task\n');
    expect(fs.readFileSync(path.join(dstRoot, 'brain', convId, 'scratch', 'note.txt'), 'utf8')).toBe('hello');

    const meta = readImportedConversationMeta();
    expect(meta[convId]).toBeDefined();
  });

  it('rejects path traversal entries inside imported brainFiles', () => {
    const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-port-sec-'));
    tempDirs.push(dstRoot);
    process.env.AICLI_AGY_BASE_DIR = dstRoot;
    process.env.AICLI_IMPORTED_CONVS_FILE = path.join(dstRoot, 'imported.json');

    const evilBundle = {
      version: 1,
      exportedAt: new Date().toISOString(),
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      title: 'Evil',
      brainFiles: [{ relPath: '../escape.txt', contentBase64: Buffer.from('x').toString('base64') }],
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(evilBundle), 'utf8')).toString('base64');
    expect(() => importConversationBundle(gz)).toThrow('PATH_TRAVERSAL_REJECTED');
  });

  it('batch-exports and batch-imports multiple pinned conversations', async () => {
    const srcRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-batch-src-'));
    const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-batch-dst-'));
    tempDirs.push(srcRoot, dstRoot);

    const id1 = 'aaaaaaaa-1111-1111-1111-111111111111';
    const id2 = 'bbbbbbbb-2222-2222-2222-222222222222';
    fs.mkdirSync(path.join(srcRoot, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'brain', id1), { recursive: true });
    fs.mkdirSync(path.join(srcRoot, 'brain', id2), { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'conversations', `${id1}.pb`), Buffer.from('pb-1'));
    fs.writeFileSync(path.join(srcRoot, 'conversations', `${id2}.pb`), Buffer.from('pb-2'));
    fs.writeFileSync(path.join(srcRoot, 'brain', id1, 'task.md'), '# Pin 1\n', 'utf8');
    fs.writeFileSync(path.join(srcRoot, 'brain', id2, 'task.md'), '# Pin 2\n', 'utf8');

    // Write imported meta marking both as pinned so exportPinnedConversationsBatch sees them without real proto
    const srcMetaFile = path.join(srcRoot, 'imported.json');
    fs.writeFileSync(
      srcMetaFile,
      JSON.stringify({
        [id1]: { id: id1, size: '1 KB', modified: '2026-12-03 10:00', status: 'ide', title: 'Pin 1', pinned: true },
        [id2]: { id: id2, size: '1 KB', modified: '2026-12-03 11:00', status: 'ide', title: 'Pin 2', pinned: true },
      }),
      'utf8'
    );

    process.env.AICLI_AGY_BASE_DIR = srcRoot;
    process.env.AICLI_IMPORTED_CONVS_FILE = srcMetaFile;

    const batch = await exportPinnedConversationsBatch({ baseDir: srcRoot, skipCli: true });
    expect(batch.count).toBe(2);
    expect(batch.fileName).toMatch(/^pinned-conversations-.*\.aicli-conv\.gz$/);

    process.env.AICLI_AGY_BASE_DIR = dstRoot;
    process.env.AICLI_IMPORTED_CONVS_FILE = path.join(dstRoot, 'imported.json');
    const restored = importConversationBundle(batch.dataBase64);
    expect(restored.importedCount).toBe(2);
    expect(restored.restoredFiles).toBe(4);
    expect(fs.readFileSync(path.join(dstRoot, 'brain', id1, 'task.md'), 'utf8')).toBe('# Pin 1\n');
    expect(fs.readFileSync(path.join(dstRoot, 'brain', id2, 'task.md'), 'utf8')).toBe('# Pin 2\n');
  });
});
