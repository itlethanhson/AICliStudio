import fs from 'node:fs';
import path from 'node:path';
import { expect, newTab, tabs, test } from './fixtures/test.js';

test('system workspace is separate and restores the project when switching back', async ({ app, studio }) => {
  await newTab(app);
  const output = await studio.api<{ workspacePath: string }>('POST', '/workspaces/system');
  expect(path.basename(output.workspacePath)).toBe('AICliStudio-System');
  expect(fs.statSync(output.workspacePath).isDirectory()).toBe(true);
  expect(output.workspacePath.toLowerCase()).not.toBe(studio.workspaces.a.toLowerCase());

  const picker = app.getByRole('button', { name: /^Workspace:/ });
  await picker.click();
  await app.getByRole('menuitemradio', { name: /Hệ thống/ }).click();
  await expect(picker).toHaveText(/Hệ thống/);
  await expect(tabs(app).last()).toHaveText(/Hệ thống/);
  if (process.platform === 'win32') await expect(app.getByRole('button', { name: 'Start Windows PowerShell' })).toBeEnabled();

  await app.reload();
  await expect(picker).toHaveText(/Hệ thống/);
  await picker.click();
  await app.getByRole('menuitemradio', { name: /Dự án/ }).click();
  await expect(picker).toHaveText(/Dự án/);
  await expect(tabs(app).last()).toHaveText(/ws-a/);
  await expect(app.getByRole('button', { name: 'Start Fake CLI' })).toBeEnabled();
  if (process.platform === 'win32') {
    await picker.click();
    await app.getByRole('menuitemradio', { name: /Hệ thống/ }).click();
    await app.getByRole('button', { name: 'Start Windows PowerShell' }).click();
    await expect.poll(async () => {
      const { sessions } = await studio.api<{ sessions: { cli: string; workspaceRoot: string; state: string }[] }>('GET', '/sessions');
      return sessions.some(session => session.cli === 'shell-powershell' &&
        session.workspaceRoot.toLowerCase() === output.workspacePath.toLowerCase() && session.state === 'running');
    }).toBe(true);
    const { recentWorkspaces } = await studio.api<{ recentWorkspaces: string[] }>('GET', '/config');
    expect(recentWorkspaces).not.toContain(output.workspacePath);

    const terminal = app.locator('.xterm-helper-textarea:visible');
    await terminal.focus();
    await terminal.pressSequentially('exit');
    await terminal.press('Enter');
    await expect(tabs(app).last()).toHaveText(/Đã thoát/);
  }

});
