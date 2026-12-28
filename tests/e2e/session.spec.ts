import fs from 'node:fs';
import path from 'node:path';
import {
  activeSessionCount, chooseTunnel, chooseWorkspace, expect, newTab, sendPrompt, startCli, startCodex, starts, tabs, test,
} from './fixtures/test.js';
import type { Studio } from './fixtures/studio.js';

test.describe('sessions', () => {
  test('tabs keep their own workspace and tunnel, and more than four can run', async ({ app, studio }) => {
    await studio.api('POST', '/tunnels', { name: 'Proxy thử', kind: 'proxy', proxyUrl: 'http://127.0.0.1:9' });
    await app.reload();

    // Tab 1: ws-a through the per-tab proxy.
    await chooseTunnel(app, /Proxy thử/);
    await startCli(app, studio);
    // Tab 2: ws-b without tunnel.
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.b);
    await startCli(app, studio);
    // Tab 3 inherits ws-b from the active tab, switch it back to ws-a. Tab 4 keeps the inherited ws-b.
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.a);
    await startCli(app, studio);
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.b);
    await startCli(app, studio);
    expect(await activeSessionCount(studio)).toBe(4);

    const launched = starts(studio);
    expect(launched.map((e) => e.cwd)).toEqual([
      studio.workspaces.a, studio.workspaces.b, studio.workspaces.a, studio.workspaces.b,
    ]);
    expect(launched.map((e) => e.env?.HTTP_PROXY ?? '')).toEqual(['http://127.0.0.1:9', '', '', '']);

    // Past the old limits: more than 4 PTYs and more than 8 WebSockets.
    for (let count = 5; count <= 10; count++) {
      await newTab(app);
      await startCli(app, studio);
      expect(await activeSessionCount(studio)).toBe(count);
    }
    const live = await studio.api('GET', '/sessions') as { sessions: Array<{ state: string }> };
    expect(live.sessions.map((s) => s.state)).toEqual(Array(10).fill('running'));
    await expect(tabs(app).nth(9)).toBeInViewport();
    await sendPrompt(app, 'tab thứ mười');
    await expect.poll(() => studio.submits()).toEqual(['tab thứ mười']);

    // Every tab still points at its own workspace.
    await expect(tabs(app).nth(0)).toHaveAttribute('title', new RegExp(escape(studio.workspaces.a)));
    await expect(tabs(app).nth(1)).toHaveAttribute('title', new RegExp(escape(studio.workspaces.b)));
    await expect(tabs(app).nth(3)).toHaveAttribute('title', new RegExp(escape(studio.workspaces.b)));
  });

  test('choices made while the CLI check is still running are kept', async ({ app, studio }) => {
    let finishCheck = () => {};
    const checked = new Promise<void>((resolve) => { finishCheck = resolve; });
    await app.route('**/api/cli/status*', async (route) => {
      await checked;
      await route.continue();
    });
    await app.reload();
    await chooseWorkspace(app, studio.workspaces.b);
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.a);

    finishCheck();
    await expect(app.getByRole('button', { name: 'Start Fake CLI' }).last()).toBeEnabled();
    await expect(tabs(app)).toHaveCount(2);
    await expect(app.locator('.empty-head-text p:visible').last()).toHaveText(studio.workspaces.a);
    await tabs(app).first().click();
    await expect(app.locator('.empty-head-text p:visible').last()).toHaveText(studio.workspaces.b);
  });

  test('a Claude tab lists the saved chats of its workspace and resumes the chosen one', async ({ app, studio }) => {
    const id = '271140ee-8b19-4ed9-bb4a-35fce4d34e23';
    const dir = path.join(studio.home, '.claude', 'projects', studio.workspaces.a.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: 'ai-title', aiTitle: 'Phiên đã lưu' }));
    // The real Claude must never start here: only record what the page asks for.
    const requests: Array<{ cli: string; conversationId?: string }> = [];
    await app.route('**/api/sessions', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      requests.push(route.request().postDataJSON());
      await route.fulfill({ status: 500, json: { error: 'blocked by test' } });
    });
    await app.route('**/api/cli/status*', async (route) => {
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: { ...body, claude: { available: true, version: 'test' } } });
    });
    await app.reload();

    const picker = app.getByTitle('Chọn phiên Claude đã lưu của workspace này để mở lại').last();
    await app.getByRole('button', { name: /^CLI:/ }).last().click();
    await app.getByRole('menuitemradio', { name: /Claude/ }).first().click();
    await picker.click();
    await app.getByRole('menuitemradio', { name: /Phiên đã lưu/ }).click();
    await expect(picker).toContainText('Phiên đã lưu');
    await app.getByRole('button', { name: /^Start Claude/ }).last().click();
    await expect.poll(() => requests).toMatchObject([{ cli: 'claude', conversationId: id }]);

    // A chat belongs to its folder, so another workspace starts clean.
    await chooseWorkspace(app, studio.workspaces.b);
    await expect(picker).toContainText('Phiên mới');
  });

  test('split view shows two live terminals and routes input to the focused one', async ({ app, studio }) => {
    await startCli(app, studio);
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.b);
    await startCli(app, studio);

    await app.getByRole('button', { name: 'Split View' }).click();
    await expect(app.locator('.terminal-panes-grid.is-split')).toBeVisible();
    await expect(app.locator('.terminal-column:not(.terminal-pane-hidden)')).toHaveCount(2);

    await sendPrompt(app, 'gửi vào tab đang chọn');
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'submit').map((e) => [e.cwd, e.text]))
      .toEqual([[studio.workspaces.b, 'gửi vào tab đang chọn']]);

    await app.getByRole('button', { name: 'Đóng Split' }).click();
    await expect(app.locator('.terminal-column:not(.terminal-pane-hidden)')).toHaveCount(1);
  });

  test('F5 restores tabs and reattaches to the same processes', async ({ app, studio }) => {
    await startCli(app, studio);
    await newTab(app);
    await chooseWorkspace(app, studio.workspaces.b);
    await startCli(app, studio);
    const pids = starts(studio).map((e) => e.pid);
    await app.waitForTimeout(800);
    const sizeBefore = lastSize(studio, pids[1]);

    await app.reload();
    await expect(tabs(app)).toHaveCount(2);
    await expect(tabs(app).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(tabs(app).nth(1).locator('.tab-activity')).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
    expect(starts(studio).map((e) => e.pid)).toEqual(pids);
    // The visible tab ends up with the same PTY size as before the reload.
    await expect.poll(() => lastSize(studio, pids[1])).toEqual(sizeBefore);

    await sendPrompt(app, 'sau khi tải lại');
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'submit').map((e) => [e.pid, e.text]))
      .toEqual([[pids[1], 'sau khi tải lại']]);

    await tabs(app).nth(0).click();
    await expect(tabs(app).nth(0).locator('.tab-activity')).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
    await sendPrompt(app, 'tab đầu tiên');
    await expect.poll(() => studio.readLog().filter((e) => e.event === 'submit').map((e) => [e.pid, e.text]).at(-1))
      .toEqual([pids[0], 'tab đầu tiên']);
  });

  test('closing a tab stops its process and a new session can start', async ({ app, studio }) => {
    await startCli(app, studio);
    await newTab(app);
    await startCli(app, studio);
    expect(await activeSessionCount(studio)).toBe(2);

    await tabs(app).nth(1).getByRole('button', { name: 'Đóng tab' }).click();
    await expect(tabs(app)).toHaveCount(1);
    await expect.poll(() => activeSessionCount(studio)).toBe(1);
    const [first, second] = starts(studio).map((e) => e.pid);
    await expect.poll(() => isAlive(second)).toBe(false);
    expect(isAlive(first)).toBe(true);

    await newTab(app);
    await startCli(app, studio);
    expect(await activeSessionCount(studio)).toBe(2);
    await sendPrompt(app, 'phiên mới sau khi đóng');
    await expect.poll(() => studio.submits()).toEqual(['phiên mới sau khi đóng']);
  });
});

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAlive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function lastSize(studio: Studio, pid: number) {
  const e = studio.readLog().filter((x) => x.pid === pid && (x.event === 'start' || x.event === 'resize')).at(-1);
  return e ? { cols: e.cols, rows: e.rows } : null;
}

test('Codex opens the same chat again after a restart and after its terminal is gone', async ({ app, studio }) => {
  const start = app.getByRole('button', { name: 'Start Codex' }).last();
  const ready = () => expect(tabs(app).first().locator('.tab-activity')).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
  const launches = () => starts(studio).map((e) => (e.argv?.[0] === 'resume' ? e.argv.at(-1) : 'new'));
  const chats = () => {
    const dir = path.join(studio.home, '.codex', 'sessions');
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => name.slice('rollout-'.length, -'.jsonl'.length)) : [];
  };

  await startCodex(app, studio);
  await sendPrompt(app, 'nhớ giúp tôi việc này');
  await expect.poll(() => studio.submits()).toEqual(['nhớ giúp tôi việc này']);
  await expect.poll(chats).toHaveLength(1);
  const [chat] = chats();
  // At once, before the page had time to note the chat by itself.
  await app.getByTitle(/^Khởi động lại CLI/).click();
  await expect.poll(launches).toEqual(['new', chat]);
  await ready();

  // The terminal ends without the page knowing, as when the server stops.
  await app.goto('about:blank');
  const { sessions } = await studio.api<{ sessions: Array<{ sessionId: string }> }>('GET', '/sessions');
  for (const { sessionId } of sessions) await studio.api('DELETE', `/sessions/${sessionId}`);
  await expect.poll(() => activeSessionCount(studio)).toBe(0);
  await app.goto(studio.url);
  await start.click();
  await expect.poll(launches).toEqual(['new', chat, chat]);
  await ready();
  expect(chats()).toEqual([chat]);

  await app.getByTitle('Chọn phiên Codex đã lưu của workspace này để mở lại').first().click();
  await app.getByRole('menuitemradio', { name: 'Phiên mới' }).click();
  await expect.poll(launches).toEqual(['new', chat, chat, 'new']);
});

test('a chat is noted while it runs, without any restart', async ({ app, studio }) => {
  await startCodex(app, studio);
  await sendPrompt(app, 'việc đang làm dở');
  await expect.poll(() => app.evaluate(() => localStorage.getItem('aicli_workspace_tabs_v1')), { timeout: 30_000 })
    .toMatch(/"codexConversationId":"[0-9a-f-]{36}"/);
});
