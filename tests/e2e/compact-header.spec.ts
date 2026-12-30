import { expect, tabs, test } from './fixtures/test.js';

test('keeps overflow tabs reachable on narrow screens', async ({ app }) => {
  await app.setViewportSize({ width: 780, height: 900 });
  await expect(app.getByRole('button', { name: 'Bố cục', exact: true })).toBeEnabled();
  for (let i = 0; i < 6; i++) {
    await app.getByRole('button', { name: '+ Tab', exact: true }).click();
  }

  const overflow = app.getByRole('button', { name: /^\+\d+ tab/ });
  await expect(overflow).toBeVisible();
  await expect(tabs(app).filter({ has: app.locator('[aria-label="Đóng tab"]') })).not.toHaveCount(7);
  await overflow.click();
  await expect(app.getByRole('menuitemradio').first()).toBeVisible();
  await app.getByRole('menuitemradio').first().click();
  await expect(app.getByRole('tab', { selected: true })).toBeVisible();
  await expect(app.getByRole('button', { name: 'Bố cục', exact: true })).toBeVisible();
});
