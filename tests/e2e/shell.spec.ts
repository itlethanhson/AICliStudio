import type { Page } from '@playwright/test';
import { expect, newTab, test } from './fixtures/test.js';

function shellOutput(page: Page) {
  let output = '';
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      if (Buffer.isBuffer(payload)) output += payload.toString('utf8');
    });
  });
  return () => output;
}

test('opens PowerShell and Command Prompt in a workspace as plain terminals', async ({ app, studio }) => {
  test.skip(process.platform !== 'win32', 'Windows shells require Windows');
  const output = shellOutput(app);
  for (const shell of [
    { label: 'Windows PowerShell', id: 'shell-powershell', command: "Write-Output ('AICLI_' + 'PS_OK')", marker: 'AICLI_PS_OK' },
    { label: 'Command Prompt', id: 'shell-cmd', command: 'echo AICLI_^CMD_OK', marker: 'AICLI_CMD_OK' },
  ]) {
    await newTab(app);
    await app.getByRole('button', { name: /^CLI:/ }).click();
    await app.getByRole('menuitemradio', { name: new RegExp(shell.label) }).click();
    await expect(app.getByRole('button', { name: /^Model:/ })).toHaveCount(0);
    await app.getByRole('button', { name: 'Start ' + shell.label }).click();
    await expect.poll(async () => {
      const res = await studio.api<{ sessions: { cli: string; workspaceRoot: string; state: string }[] }>('GET', '/sessions');
      return res.sessions.some(session => session.cli === shell.id &&
        session.workspaceRoot.toLowerCase() === studio.workspaces.a.toLowerCase() && session.state === 'running');
    }).toBe(true);
    const input = app.locator('.xterm-helper-textarea:visible').last();
    await input.focus();
    await input.pressSequentially(shell.command);
    await input.press('Enter');
    await expect.poll(output).toContain(shell.marker);
    await input.press('Alt+m');
    await expect(input).toBeVisible();
    await expect(app.locator('.structured-panel:visible')).toHaveCount(0);
    await expect(app.locator('.composer-dock:visible')).toHaveCount(0);
    await input.pressSequentially('exit');
    await input.press('Enter');
    await expect.poll(async () => {
      const res = await studio.api<{ sessions: { cli: string; state: string }[] }>('GET', '/sessions');
      return res.sessions.some(session => session.cli === shell.id && session.state === 'running');
    }).toBe(false);
  }
});
