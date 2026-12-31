import { chooseWorkspace, composer, expect, newTab, sendPrompt, startCli, startCodex, starts, tabs, test } from './fixtures/test.js';

test.describe('composer', () => {
  test('long multi-line Vietnamese prompt arrives intact', async ({ app, studio }) => {
    await startCli(app, studio);
    const line = 'Hãy rà soát toàn bộ mô-đun đăng nhập, kiểm tra lỗi phân quyền và viết thêm kiểm thử tiếng Việt có dấu. ';
    const text = [line.repeat(8).trim(), 'Dòng thứ hai: ưu tiên ổn định, tránh đổi API.', 'Kết thúc ✓'].join('\n');
    await sendPrompt(app, text);
    await expect.poll(() => studio.submits()).toEqual([text]);
    await expect(composer(app)).toHaveValue('');
  });

  test('a failed checkpoint does not hold Enter and can be turned off', async ({ app, studio }) => {
    await startCodex(app, studio);
    let saves = 0;
    await app.route(/\/api\/sessions\/[^/]+\/checkpoints$/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      saves++;
      return route.fulfill({ status: 503, json: { error: 'CHECKPOINT_TOO_LARGE', message: 'Thư mục dự án quá lớn' } });
    });
    await sendPrompt(app, 'dự án rất lớn');
    await expect.poll(() => studio.submits()).toEqual(['dự án rất lớn']);
    const feedback = app.locator('.composer-send-feedback:visible');
    await expect(feedback.getByRole('status')).toHaveText('Đã gửi prompt · Chưa có mốc hoàn tác');
    await expect(feedback.getByRole('status')).toHaveAttribute('title', 'Thư mục dự án quá lớn');
    await expect(composer(app)).toHaveValue('');

    await app.getByRole('button', { name: 'Tắt lưu mốc' }).click();
    await sendPrompt(app, 'tiếp');
    await expect.poll(() => studio.submits()).toEqual(['dự án rất lớn', 'tiếp']);
    await expect(app.getByRole('button', { name: /Bật lại/ })).toBeVisible();
    expect(saves).toBe(1);
  });

  test('Enter reaches the CLI while a slow checkpoint is still running', async ({ app, studio }) => {
    await startCodex(app, studio);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await app.route(/\/api\/sessions\/[^/]+\/checkpoints$/, async (route) => {
      if (route.request().method() === 'POST') await held;
      return route.continue();
    });
    await sendPrompt(app, 'gửi ngay');
    await expect.poll(() => studio.submits()).toEqual(['gửi ngay']);
    await expect(composer(app)).toHaveValue('');
    release();
  });

  test('queued prompt waits for the running turn and is sent once', async ({ app, studio }) => {
    await startCli(app, studio);
    await sendPrompt(app, '/slow');
    await expect.poll(() => studio.submits()).toEqual(['/slow']);
    await expect(tabs(app).first().locator('.tab-activity')).not.toHaveText(/Sẵn sàng/);

    await composer(app).fill('việc tiếp theo trong hàng đợi');
    await app.getByRole('button', { name: '+ Hàng đợi' }).click();
    await expect(app.getByText('Hàng đợi (1)')).toBeVisible();
    // Still running: nothing may be typed into the CLI yet.
    await app.waitForTimeout(1000);
    expect(studio.submits()).toEqual(['/slow']);

    await expect.poll(() => studio.submits(), { timeout: 15_000 }).toEqual(['/slow', 'việc tiếp theo trong hàng đợi']);
    await expect(app.getByText(/Hàng đợi \(\d+\)/)).toHaveCount(0);
    await app.waitForTimeout(1500);
    expect(studio.submits()).toHaveLength(2);
  });

  test('permission menu buttons send the numbered choice', async ({ app, studio }) => {
    await startCli(app, studio);
    await sendPrompt(app, '/menu');
    const approve = app.getByRole('button', { name: /^1\. Yes, proceed/ });
    await expect(approve).toBeVisible();
    await expect(app.getByRole('button', { name: /^2\. No/ })).toBeVisible();
    await approve.click();
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'menu').map((e) => e.choice)).toEqual(['approve']);
    // The composer only unlocks once the redrawn screen shows the empty prompt again.
    await expect(tabs(app).first().locator('.tab-activity')).toHaveText(/Sẵn sàng/);

    await sendPrompt(app, '/menu');
    const deny = app.getByRole('button', { name: /^2\. No/ });
    await expect(deny).toBeVisible();
    // quickReply ignores a second menu answer within 300 ms of the last one (double-click guard).
    await app.waitForTimeout(400);
    await deny.click();
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'menu').map((e) => e.choice)).toEqual(['approve', 'deny']);
    expect(studio.submits()).toEqual(['/menu', '/menu']);
  });

  test('menu buttons keep working once the terminal is full', async ({ app, studio }) => {
    await startCli(app, studio);
    // Fill the screen, so the buttons that appear with a menu push its first line out of view.
    await sendPrompt(app, Array.from({ length: 45 }, (_, i) => `dòng ${i + 1}`).join('\n'));
    await expect.poll(() => studio.submits()).toHaveLength(1);
    const choices = () => studio.readLog().filter((e) => e.event === 'menu').map((e) => e.choice);
    const expected: string[] = [];
    // "No" sends a lone Esc, right before the terminal reports that it has the focus again.
    for (const choice of ['deny', 'approve', 'deny', 'deny', 'deny', 'deny']) {
      await expect(tabs(app).first().locator('.tab-activity')).toHaveText(/Sẵn sàng|Đã xong/);
      await sendPrompt(app, '/menu');
      const button = app.getByRole('button', { name: choice === 'deny' ? /^2\. No/ : /^1\. Yes, proceed/ });
      await expect(button).toBeVisible();
      await app.waitForTimeout(500);
      await button.click();
      expected.push(choice);
      await expect.poll(choices).toEqual(expected);
    }
  });

  test('attached file is referenced in the prompt', async ({ app, studio }) => {
    await startCli(app, studio);
    await app.locator('input[type="file"][multiple]').last().setInputFiles({
      name: 'ghi-chu.txt', mimeType: 'text/plain', buffer: Buffer.from('nội dung đính kèm'),
    });
    await expect(app.getByText('ghi-chu.txt').last()).toBeVisible();
    await sendPrompt(app, 'đọc file đính kèm');
    await expect.poll(() => studio.submits()).toHaveLength(1);
    expect(studio.submits()[0]).toMatch(/^@\S+ đọc file đính kèm$/);
  });

  test('draft survives F5 and goes to the right session', async ({ app, studio }) => {
    await startCli(app, studio);
    await composer(app).fill('bản nháp chưa gửi');
    await app.waitForTimeout(800);
    await app.reload();
    await expect(tabs(app).first().locator('.tab-activity')).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
    await expect(composer(app)).toHaveValue('bản nháp chưa gửi');
    // Edit the restored draft before sending it.
    await composer(app).click();
    await composer(app).press('End');
    await composer(app).pressSequentially(' — đã sửa');
    await composer(app).press('Enter');
    await expect.poll(() => studio.submits()).toEqual(['bản nháp chưa gửi — đã sửa']);
  });

  test('switching tabs right after sending does not reroute the prompt', async ({ app, studio }) => {
    await startCli(app, studio);
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.b);
    await startCli(app, studio);
    const [, second] = starts(studio).map((e) => e.pid);

    await sendPrompt(app, 'chỉ dành cho tab hai');
    await tabs(app).nth(0).click();
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'submit').map((e) => [e.pid, e.text]))
      .toEqual([[second, 'chỉ dành cho tab hai']]);
    await app.waitForTimeout(1000);
    expect(studio.submits()).toHaveLength(1);
  });

  test('second window takes over, first window can reclaim control', async ({ app, studio, context }) => {
    await startCli(app, studio);
    const other = await context.newPage();
    await other.goto(studio.url);
    await expect(other.locator('.tab-activity').first()).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
    await expect(app.getByText('Cửa sổ khác đang điều khiển phiên này.')).toBeVisible();
    await expect(app.locator('.tab-activity').first()).toHaveText(/Chỉ xem/);

    await sendPrompt(other, 'từ cửa sổ thứ hai');
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'done').map((e) => e.text)).toEqual(['từ cửa sổ thứ hai']);

    await app.getByRole('button', { name: 'Chiếm lại quyền' }).click();
    await expect(app.locator('.tab-activity').first()).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
    await sendPrompt(app, 'cửa sổ đầu đã lấy lại');
    await expect.poll(() => studio.submits()).toEqual(['từ cửa sổ thứ hai', 'cửa sổ đầu đã lấy lại']);
    expect(starts(studio)).toHaveLength(1);
    await other.close();
  });

  test('dropped connection never duplicates or loses a prompt', async ({ app, studio }) => {
    await startCli(app, studio);
    await composer(app).fill('gửi lúc mất kết nối');
    await app.evaluate(() => {
      for (const ws of (window as unknown as { __e2eSockets: WebSocket[] }).__e2eSockets) ws.close();
    });
    await composer(app).press('Enter');
    await app.waitForTimeout(1500);
    const afterDrop = studio.submits();
    expect(afterDrop.length).toBeLessThanOrEqual(1);
    if (afterDrop.length === 0) await expect(composer(app)).toHaveValue('gửi lúc mất kết nối');
    else await expect(composer(app)).toHaveValue('');

    // The terminal reconnects by itself and the prompt can be sent exactly once.
    await expect(tabs(app).first().locator('.tab-activity')).toHaveText(/Sẵn sàng/, { timeout: 20_000 });
    if (afterDrop.length === 0) await composer(app).press('Enter');
    await expect.poll(() => studio.submits()).toEqual(['gửi lúc mất kết nối']);
    await app.waitForTimeout(1000);
    expect(studio.submits()).toHaveLength(1);
    expect(starts(studio)).toHaveLength(1);
  });
});
