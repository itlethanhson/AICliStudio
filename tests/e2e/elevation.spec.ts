import { expect, newTab, test } from './fixtures/test.js';

test('elevation rejects unsupported requests and shows ADMIN only after confirmation', async ({ app, studio }) => {
  test.skip(process.platform !== 'win32', 'Windows shells require Windows');
  const url = new URL(studio.url);
  const token = new URLSearchParams(url.hash.slice(1)).get('token') || '';
  const endpoint = url.origin + '/api/shells/elevated';
  const headers = { 'X-AICli-Token': token };
  const data = { cli: 'shell-cmd', workspacePath: studio.workspaces.a };
  const missingOrigin = await app.request.post(endpoint, { headers, data });
  expect(missingOrigin.status()).toBe(403);
  const aiCli = await app.request.post(endpoint, {
    headers: { ...headers, Origin: url.origin }, data: { ...data, cli: 'codex' },
  });
  expect(aiCli.status()).toBe(400);
  const invalidWorkspace = await app.request.post(endpoint, {
    headers: { ...headers, Origin: url.origin }, data: { ...data, workspacePath: 'C:\\Windows' },
  });
  expect(invalidWorkspace.status()).toBe(403);

  // The real UAC desktop requires the operator. Intercept only the successful launch path here.
  let launches = 0;
  await app.route('**/api/shells/elevated', async route => {
    expect(route.request().postDataJSON()).toEqual(data);
    launches++;
    await route.fulfill({ json: launches === 1
      ? { status: 'cancelled', elevated: false }
      : { status: 'opened', elevated: true } });
  });
  await newTab(app);
  await app.getByRole('button', { name: /^CLI:/ }).click();
  await app.getByRole('menuitemradio', { name: /Command Prompt/ }).click();
  const rights = app.getByRole('button', { name: /^Quyền Windows:/ });
  const selectAdmin = async () => {
    await rights.click();
    await app.getByRole('menuitemradio', { name: /Administrator/ }).click();
    await app.getByRole('button', { name: 'Mở Administrator' }).click();
  };
  await selectAdmin();
  await expect(app.getByText('Yêu cầu UAC đã hủy.')).toBeVisible();
  await expect(app.getByText('ADMIN', { exact: true })).toHaveCount(0);
  await selectAdmin();
  await expect(app.getByText('ADMIN', { exact: true })).toBeVisible();
  await expect(rights).toHaveText(/Quyền hiện tại/);
  const { sessions } = await studio.api<{ sessions: unknown[] }>('GET', '/sessions');
  expect(sessions).toHaveLength(0);
});
