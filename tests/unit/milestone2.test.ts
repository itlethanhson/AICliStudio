import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgyAdapter } from '../../server/src/adapters/AgyAdapter.js';
import { ClaudeAdapter } from '../../server/src/adapters/ClaudeAdapter.js';
import { DEFAULT_CONFIG } from '../../server/src/config/config.js';
import { WorkspaceGuard } from '../../server/src/security/workspaceGuard.js';
import { saveFileAttachment, saveImageAttachment } from '../../server/src/services/attachmentService.js';
import { searchWorkspaceFiles } from '../../server/src/services/fileSearchService.js';

describe('Milestone 2: Multi-CLI & Composer Services', () => {
  let tmpDir: string;
  let guard: WorkspaceGuard;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-m2-'));
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'index.ts'), 'export {};', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'pkg', 'ignored.js'), '', 'utf8');
    guard = new WorkspaceGuard([tmpDir]);
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('detects Claude and Agy CLI availability on machine', async () => {
    const claude = new ClaudeAdapter(DEFAULT_CONFIG);
    const agy = new AgyAdapter(DEFAULT_CONFIG);
    const [cRes, aRes] = await Promise.all([claude.detectAvailability(), agy.detectAvailability()]);
    expect(cRes.available).toBe(true);
    expect(aRes.available).toBe(true);
  });

  it('searches workspace files while ignoring node_modules', async () => {
    const files = await searchWorkspaceFiles(tmpDir, 'index');
    expect(files).toContain('src/index.ts');
    expect(files.some((f) => f.includes('node_modules'))).toBe(false);
  });

  it('validates and saves PNG image attachment inside workspace', () => {
    const onePxPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const saved = saveImageAttachment(tmpDir, guard, {
      mimeType: 'image/png',
      base64Data: `data:image/png;base64,${onePxPngBase64}`,
    });
    expect(saved.relativePath).toMatch(/^\.aiclistudio\/attachments\/img-.*\.png$/);
    expect(fs.existsSync(path.join(tmpDir, saved.relativePath))).toBe(true);

    expect(() =>
      saveImageAttachment(tmpDir, guard, { mimeType: 'application/x-msdownload', base64Data: onePxPngBase64 })
    ).toThrow('UNSUPPORTED_IMAGE_TYPE');
  });

  it('saves arbitrary file attachments safely and sanitizes traversal names', () => {
    const content = Buffer.from('hello world from dropped file', 'utf8').toString('base64');
    const saved = saveFileAttachment(tmpDir, guard, {
      filename: '../../evil/my report (v1).txt',
      mimeType: 'text/plain',
      base64Data: `data:text/plain;base64,${content}`,
    });
    expect(saved.relativePath).toMatch(/^\.aiclistudio\/attachments\/my-report-v1-\d+-[0-9a-f]+\.txt$/);
    expect(fs.existsSync(path.join(tmpDir, saved.relativePath))).toBe(true);
    expect(fs.readFileSync(path.join(tmpDir, saved.relativePath), 'utf8')).toBe('hello world from dropped file');

    expect(() =>
      saveFileAttachment(tmpDir, guard, { filename: 'empty.txt', mimeType: 'text/plain', base64Data: '' })
    ).toThrow('EMPTY_FILE_DATA');
  });
});
