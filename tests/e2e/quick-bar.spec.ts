import { test, expect } from '@playwright/test';

test('quick replies and permission menus keep the terminal height stable', async ({ page }) => {
  await page.setContent(`
    <div class="composer-dock">
      <div class="composer-quick-bar">
        <div class="composer-quick-group">
          <span id="menu">Chưa rõ lựa chọn. Hãy kiểm tra trong TUI.</span>
          <button class="composer-chip" style="width:530px">Prompt</button>
        </div>
        <div class="composer-quick-status" style="width:115px">Chờ chọn</div>
      </div>
    </div>`);
  await page.addStyleTag({ path: 'client/src/index.css' });
  for (const width of [320, 640, 819, 820, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    const bar = page.locator('.composer-quick-bar');
    const group = bar.locator('.composer-quick-group');
    const menu = page.locator('#menu');
    await menu.evaluate(el => { el.setAttribute('hidden', ''); });
    const height = await bar.evaluate(el => el.clientHeight);
    await menu.evaluate(el => { el.removeAttribute('hidden'); });
    expect(await bar.evaluate(el => el.clientHeight)).toBe(height);
    expect(await group.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    await group.getByRole('button').focus();
    await expect(group.getByRole('button')).toBeInViewport();
  }
});
