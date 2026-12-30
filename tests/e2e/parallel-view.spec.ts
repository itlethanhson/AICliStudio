import { expect, sendPrompt, startCodex, test } from './fixtures/test.js';

test('shows Chat and Terminal for one CLI without opening another connection', async ({ app, studio }) => {
  await startCodex(app, studio);
  const terminal = app.locator('.terminal-box:visible');
  const chat = app.locator('.structured-panel:visible');
  const mode = app.getByRole('button', { name: /^Hiển thị:/ });
  const switchMode = async (label: string) => {
    await mode.click();
    await app.getByRole('menuitemradio', { name: label, exact: true }).click();
  };
  const socketCount = () => app.evaluate(() =>
    (window as unknown as { __e2eSockets: WebSocket[] }).__e2eSockets.length);

  await expect(terminal).toBeVisible();
  const connections = await socketCount();
  await switchMode('Song song');
  await expect(mode).toHaveText(/Song song/);
  await expect(terminal).toBeVisible();
  await expect(chat).toBeVisible();
  const wideTerminal = (await terminal.boundingBox())!;
  const wideChat = (await chat.boundingBox())!;
  expect(wideChat.x + wideChat.width).toBeLessThanOrEqual(wideTerminal.x);

  const prompt = 'Kiểm tra một phiên song song';
  await sendPrompt(app, prompt);
  await expect.poll(() => studio.submits()).toEqual([prompt]);
  await expect(chat.getByText(prompt, { exact: true }).first()).toBeVisible();

  await app.setViewportSize({ width: 780, height: 900 });
  await expect.poll(async () => {
    const top = (await chat.boundingBox())!;
    const bottom = (await terminal.boundingBox())!;
    return top.y + top.height <= bottom.y;
  }).toBe(true);
  await switchMode('Terminal');
  await expect(chat).toHaveCount(0);
  await expect(terminal).toBeVisible();
  await switchMode('Song song');
  await expect(chat).toBeVisible();
  expect(await socketCount()).toBe(connections);
});
