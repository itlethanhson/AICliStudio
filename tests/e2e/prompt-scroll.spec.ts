import { composer, expect, sendPrompt, startCodex, test } from './fixtures/test.js';

test('submitting a prompt preserves the terminal scrollback being read', async ({ app, studio }) => {
  await startCodex(app, studio);
  const viewport = app.locator('.xterm-viewport:visible');
  await sendPrompt(app, '/stream');
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(700);
  await app.getByRole('button', { name: 'Ctrl+C', exact: true }).click();
  await expect.poll(() => studio.readLog().some(entry => entry.event === 'ctrl-c')).toBe(true);

  const input = composer(app);
  await input.fill('Giữ vị trí đang đọc');
  await input.focus();
  await viewport.evaluate(el => { el.scrollTop = 300; });
  await expect.poll(() => viewport.evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(250);

  await input.press('Enter');
  await expect.poll(() => studio.submits()).toContain('Giữ vị trí đang đọc');
  await expect.poll(() => viewport.evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(250);
  await expect.poll(() => viewport.evaluate(el => Math.round(el.scrollTop))).toBeLessThan(350);
});
