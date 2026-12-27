import fs from 'node:fs';
import path from 'node:path';
import { composer, expect, newTab, startCli, tabs, test } from './fixtures/test.js';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';

/** A made-up Claude chat: 60 calls, growing context, one compaction, one very long command output. */
function writeChat(home: string, workspace: string) {
  const dir = path.join(home, '.claude', 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  const rows: unknown[] = [{ type: 'ai-title', aiTitle: 'Sửa trang đăng nhập' }];
  let context = 40_000;
  for (let i = 0; i < 60; i += 1) {
    if (i % 20 === 0) rows.push({ type: 'user', timestamp: new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString(), message: { content: `Yêu cầu số ${i / 20 + 1}: sửa trang đăng nhập và chạy lại kiểm tra` } });
    if (i === 45) {
      rows.push({ type: 'system', subtype: 'compact_boundary' });
      context = 45_000;
    }
    rows.push({
      type: 'assistant', timestamp: new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString(),
      message: {
        id: `m${i}`, model: 'claude-test',
        usage: { input_tokens: 5, cache_read_input_tokens: context, cache_creation_input_tokens: 2_000, output_tokens: 400 },
        content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `npm test -- part-${i}` } }],
      },
    });
    rows.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x'.repeat(i === 5 ? 60_000 : 8_000) }] } });
    context += i === 5 ? 15_000 : 2_400;
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${SESSION_ID}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n'));
}

test('analyses a saved chat and hands the advice to the running CLI', async ({ app, studio }) => {
  writeChat(studio.home, studio.workspaces.a);
  await startCli(app, studio);
  await app.getByTitle('Thống kê phiên chat và cách tiết kiệm token').click();
  const dialog = app.getByRole('dialog', { name: 'Thống kê phiên chat' });
  await expect(dialog.getByRole('heading', { name: 'Vấn đề hay gặp' })).toBeVisible();
  if (process.env.E2E_SHOTS) await app.screenshot({ path: path.join(process.env.E2E_SHOTS, 'insights-overview.png') });

  await dialog.getByRole('button', { name: 'Claude · Sửa trang đăng nhập' }).click();
  const chart = dialog.getByRole('img', { name: /60 lượt gọi/ });
  await chart.hover({ position: { x: 200, y: 60 } });
  await expect(dialog.locator('.insight-tooltip')).toContainText('/60');
  await expect(dialog.getByText('Phiên kéo quá dài')).toBeVisible();
  await expect(dialog.getByRole('cell', { name: /part-5$/ })).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await app.setViewportSize({ width: 600, height: 900 });
    await app.screenshot({ path: path.join(process.env.E2E_SHOTS, 'insights-narrow.png') });
    await app.setViewportSize({ width: 1400, height: 900 });
  }

  await dialog.getByRole('button', { name: 'Chèn vào ô nhập' }).first().click();
  await expect(dialog).toHaveCount(0);
  await expect(composer(app)).toHaveValue(/^Quy tắc tiết kiệm token/);
  const inserted = await composer(app).inputValue();
  // Only the tab it was meant for gets the text, and only once.
  await newTab(app);
  await startCli(app, studio);
  await expect(composer(app)).toHaveValue('');
  await tabs(app).first().click();
  await expect(composer(app)).toHaveValue(inserted);
});

test('warns on the status bar when the running chat gets long', async ({ app, studio }) => {
  writeChat(studio.home, studio.workspaces.a);
  // The fake CLI writes no chat log, so only the answer about the running chat is replaced.
  const session = { cli: 'claude', id: SESSION_ID, title: 'Sửa trang đăng nhập', modified: new Date().toISOString(), sizeBytes: 1 };
  let context = 45_000;
  await app.route('**/api/sessions/*/context', (route) => route.fulfill({ json: { session, context } }));
  await startCli(app, studio);
  const pill = app.locator('.live-context-pill');
  await expect(pill).toHaveText(/^Ngữ cảnh 45\sN$/);
  await expect(pill).not.toHaveClass(/warn/);

  context = 132_000;
  await app.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(pill).toHaveText(/^Ngữ cảnh 132\sN · Tạo tóm tắt$/);
  await expect(pill).toHaveClass(/warn/);
  if (process.env.E2E_SHOTS) await app.screenshot({ path: path.join(process.env.E2E_SHOTS, 'live-context.png') });

  await pill.click();
  const dialog = app.getByRole('dialog', { name: 'Thống kê phiên chat' });
  await expect(dialog.getByRole('heading', { name: 'Tóm tắt để mở phiên mới' })).toBeInViewport();
  await expect(dialog.getByText('Tóm tắt phiên trước "Sửa trang đăng nhập"')).toBeInViewport();
  if (process.env.E2E_SHOTS) await app.screenshot({ path: path.join(process.env.E2E_SHOTS, 'live-context-summary.png') });

  // The usual button still opens the overview.
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await app.getByTitle('Thống kê phiên chat và cách tiết kiệm token').click();
  await expect(dialog.getByRole('heading', { name: 'Vấn đề hay gặp' })).toBeVisible();
});
