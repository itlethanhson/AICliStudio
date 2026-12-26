import fs from 'node:fs';
import path from 'node:path';
import { expect, startCli, test } from './fixtures/test.js';

test.describe('editor', () => {
  test('Monaco loads on demand, edits and saves a file, then shows the git diff', async ({ app, studio }) => {
    const errors: string[] = [];
    app.on('pageerror', (e) => errors.push(e.message));
    const monacoRequests: string[] = [];
    app.on('request', (r) => { if (/monaco|editor\.worker|MonacoCodeEditor/i.test(r.url())) monacoRequests.push(r.url()); });

    await startCli(app, studio);
    expect(monacoRequests).toEqual([]);

    await app.getByTitle('Mở File Explorer, Monaco Editor & Git Diff').click();
    const pane = app.getByRole('region', { name: 'Code Explorer & Monaco Diff' });
    await expect(pane).toBeVisible();
    await pane.locator('.dir-item', { hasText: /^src$/ }).click();
    await pane.locator('.dir-item', { hasText: 'hello.ts' }).click();

    const editor = pane.locator('.monaco-editor').first();
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await expect(editor.locator('.view-lines')).toContainText('export const greeting');
    expect(monacoRequests.length).toBeGreaterThan(0);

    // Edit at the end of the file and save with the toolbar button.
    await editor.locator('.view-lines').click();
    await app.keyboard.press('Control+End');
    await app.keyboard.type('export const farewell = "tạm biệt";');
    await pane.getByRole('button', { name: 'Lưu (Ctrl+S)' }).click();
    await expect(pane.getByText('Đã lưu file.')).toBeVisible();
    const file = path.join(studio.workspaces.a, 'src', 'hello.ts');
    expect(fs.readFileSync(file, 'utf8')).toContain('export const farewell = "tạm biệt";');
    expect(fs.readFileSync(file, 'utf8')).toContain('export const greeting = "xin chào";');

    // The Git tab lists the change and the diff editor shows both sides.
    await expect(pane.getByRole('button', { name: 'Git (1)' })).toBeVisible();
    await pane.getByRole('button', { name: 'Xem Diff' }).click();
    const diff = pane.locator('.monaco-diff-editor');
    await expect(diff).toBeVisible({ timeout: 15_000 });
    await expect(diff.locator('.editor.original .view-lines:not(.line-delete)')).toContainText('xin chào');
    await expect(diff.locator('.editor.modified .view-lines:not(.line-delete)')).toContainText('tạm biệt');

    await pane.getByRole('button', { name: 'Git (1)' }).click();
    await expect(pane.locator('.dir-item', { hasText: 'src/hello.ts' })).toBeVisible();

    await pane.getByRole('button', { name: 'Đóng Code Drawer' }).click();
    await expect(pane).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
