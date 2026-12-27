import { expect, test } from './fixtures/test.js';

test('settings panel logs a CLI in and out', async ({ app }) => {
  // The real CLIs must never log in or out here: every account request is answered by the test.
  let account: string | null = 'old@example.invalid';
  let login = { status: 'idle', url: null as string | null, acceptsCode: true, error: null as string | null };
  const codes: string[] = [];
  const reset = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  let accounts = [{
    id: 'id/1', email: 'earlier@example.invalid', subscriptionType: 'max', lastSeenAt: reset(-3),
    quota: [
      { key: 'five_hour', usedPercentage: null, resetsAt: reset(-1), capturedAt: reset(-3) },
      { key: 'seven_day', usedPercentage: 92, resetsAt: reset(50.5), capturedAt: reset(-3) },
    ],
  }];
  await app.route('**/api/cli/claude/{usage,quota,login,login/code,logout,accounts/*}*', async (route) => {
    const request = route.request();
    const action = `${request.method()} ${new URL(request.url()).pathname.split('/claude/')[1]}`;
    const plan = { loggedIn: !!account, authMethod: 'claude.ai', email: account, subscriptionType: 'pro' };
    if (action === 'GET usage') return route.fulfill({ json: { plan, quota: [], accounts, today: [], last7Days: [] } });
    if (action === 'GET quota') return route.fulfill({ json: { quota: [] } });
    if (action === 'DELETE accounts/id%2F1') {
      accounts = [];
      return route.fulfill({ json: { ok: true } });
    }
    if (action === 'POST logout') {
      account = null;
      return route.fulfill({ json: { plan: { ...plan, loggedIn: false, email: null } } });
    }
    if (action === 'POST login') login = { ...login, status: 'pending', url: 'https://claude.example/oauth' };
    if (action === 'DELETE login') login = { ...login, status: 'idle', url: null };
    if (action === 'POST login/code') {
      codes.push(request.postDataJSON().code);
      account = 'new@example.invalid';
      login = { ...login, status: 'success', url: null };
    }
    return route.fulfill({ json: login });
  });

  await app.getByTitle(/Setting API/).first().click();
  const dialog = app.getByRole('dialog', { name: 'Cấu hình API & Tài khoản CLI' });
  await dialog.getByRole('button', { name: 'Claude CLI' }).click();
  await expect(dialog.getByText('old@example.invalid')).toBeVisible();

  const earlier = dialog.getByRole('group', { name: 'Tài khoản Claude đã dùng' });
  await expect(earlier.getByText('earlier@example.invalid · MAX')).toBeVisible();
  await expect(earlier.getByText(/^Đã hồi lúc/)).toBeVisible();
  await expect(earlier.getByText(/Còn 8% · Đặt lại sau 2 ngày 2 giờ/)).toBeVisible();
  if (process.env.E2E_SHOT) {
    await earlier.scrollIntoViewIfNeeded();
    await app.screenshot({ path: `${process.env.E2E_SHOT}/accounts.png` });
  }
  app.once('dialog', (d) => void d.accept());
  await earlier.getByRole('button', { name: /^Xóa earlier/ }).click();
  await expect(earlier).toHaveCount(0);

  app.once('dialog', (d) => void d.dismiss());
  await dialog.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(dialog.getByText('old@example.invalid')).toBeVisible();
  app.once('dialog', (d) => void d.accept());
  await dialog.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(dialog.getByText('Đã đăng xuất Claude.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Đăng xuất' })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Đăng nhập Claude' }).click();
  await dialog.getByRole('button', { name: 'Hủy đăng nhập' }).click();
  await dialog.getByRole('button', { name: 'Đăng nhập Claude' }).click();
  await expect(dialog.getByRole('link', { name: /Mở trang đăng nhập/ })).toHaveAttribute('href', 'https://claude.example/oauth');
  if (process.env.E2E_SHOT) await app.screenshot({ path: `${process.env.E2E_SHOT}/pending.png` });

  // The login goes on while the panel is closed.
  await dialog.getByRole('button', { name: 'Codex CLI' }).click();
  await dialog.getByRole('button', { name: 'Claude CLI' }).click();
  await dialog.getByLabel('Mã đăng nhập').fill('abc#123');
  await dialog.getByRole('button', { name: 'Gửi mã' }).click();
  await expect(dialog.getByText('new@example.invalid')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Đổi tài khoản' })).toBeVisible();
  expect(codes).toEqual(['abc#123']);
  if (process.env.E2E_SHOT) await app.screenshot({ path: `${process.env.E2E_SHOT}/done.png` });
});
