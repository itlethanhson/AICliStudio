import { expect, newTab, tabs, test } from './fixtures/test.js';

test('named layouts restore the active tab and split without closing unrelated tabs', async ({ app }) => {
  await newTab(app);
  await app.getByRole('button', { name: 'Split View', exact: true }).click();
  await app.getByRole('button', { name: 'Bố cục', exact: true }).click();
  const dialog = app.getByRole('dialog', { name: 'Bố cục làm việc' });
  await dialog.getByRole('textbox', { name: 'Tên bố cục' }).fill('Sửa web');
  await dialog.getByRole('button', { name: 'Lưu bố cục' }).click();
  await expect(dialog.getByRole('button', { name: 'Mở bố cục Sửa web' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();

  await app.getByRole('button', { name: 'Đóng Split', exact: true }).click();
  await newTab(app);
  await app.reload();
  await expect(tabs(app)).toHaveCount(3);
  await app.getByRole('button', { name: 'Bố cục', exact: true }).click();
  await dialog.getByRole('button', { name: 'Mở bố cục Sửa web' }).click();
  await expect(tabs(app)).toHaveCount(3);
  await expect(tabs(app).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(app.getByRole('button', { name: 'Đóng Split', exact: true })).toBeVisible();

  await app.getByRole('button', { name: 'Bố cục', exact: true }).click();
  await dialog.getByRole('button', { name: 'Xóa bố cục Sửa web' }).click();
  await dialog.getByRole('button', { name: 'Xác nhận xóa' }).click();
  await expect(dialog.getByText('Chưa có bố cục đã lưu.')).toBeVisible();
});
