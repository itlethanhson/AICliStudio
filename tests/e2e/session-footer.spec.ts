import { expect, sendPrompt, startCodex, test } from './fixtures/test.js';

test('footer separates CLI connection and AI activity and groups technical details', async ({ app, studio }) => {
  await startCodex(app, studio);
  const footer = app.locator('footer.statusbar');
  const details = footer.getByRole('button', { name: /^Chi tiết phiên/ });
  await expect(footer.getByText('Đã kết nối', { exact: true })).toBeVisible();
  await expect(footer.getByText('AI đang xử lý', { exact: true })).toHaveCount(0);
  await expect(footer.getByText('ConPTY Binary', { exact: false })).toHaveCount(0);
  await details.click();
  await expect(footer.getByText('ConPTY Binary', { exact: false })).toBeVisible();
  await expect(footer.getByText('ID phiên', { exact: true })).toBeVisible();
  await expect(footer.getByRole('menuitemradio', { name: 'Thống kê', exact: true })).toBeVisible();
  await footer.getByRole('menuitemradio', { name: 'Nhật ký (Logs)', exact: true }).click();
  const logs = app.getByRole('dialog', { name: 'Nhật ký hoạt động & Hiệu năng' });
  await expect(logs).toBeVisible();
  await logs.getByRole('button', { name: 'Đóng', exact: true }).click();

  await sendPrompt(app, '/slow');
  await expect(footer.getByText('AI đang xử lý', { exact: true })).toBeVisible();
  await expect(footer.getByText('Đã kết nối', { exact: true })).toBeVisible();
});
