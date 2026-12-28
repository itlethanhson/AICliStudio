import { writeFileSync } from 'node:fs';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { FAKE_CLI_NAME, startStudio, type Studio } from './studio.js';

export { expect };

export const test = base.extend<{ studio: Studio; app: Page }>({
  // A fresh isolated server for every test keeps PTY limits and tab state independent.
  studio: async ({}, use, testInfo) => {
    const studio = await startStudio();
    try {
      await use(studio);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) {
        const file = testInfo.outputPath('fake-cli-log.json');
        writeFileSync(file, JSON.stringify(studio.readLog(), null, 1));
        await testInfo.attach('fake-cli-log', { path: file, contentType: 'application/json' });
      }
      await studio.stop();
    }
  },
  app: async ({ page, studio, context }, use) => {
    // Record WebSockets so a test can drop the terminal connection on purpose.
    await context.addInitScript(() => {
      const sockets: WebSocket[] = [];
      (window as unknown as { __e2eSockets: WebSocket[] }).__e2eSockets = sockets;
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          sockets.push(this);
        }
      };
    });
    await page.goto(studio.url);
    await expect(page.locator('.topbar')).toBeVisible();
    await use(page);
  },
});

/** The panel of the tab that is currently shown (works in single and split view). */
export function visiblePanel(page: Page): Locator {
  return page.locator('.terminal-box:visible').last();
}

export async function startCli(page: Page, studio: Studio, expectedStarts?: number): Promise<void> {
  const before = studio.readLog().filter((e) => e.event === 'start').length;
  await page.getByRole('button', { name: `Start ${FAKE_CLI_NAME}` }).last().click();
  await expect.poll(() => studio.readLog().filter((e) => e.event === 'start').length, { timeout: 20_000 })
    .toBe(expectedStarts ?? before + 1);
  await expect(page.locator('.tab-activity, .workspace-tab').filter({ hasText: 'Sẵn sàng' }).first()).toBeVisible({ timeout: 15_000 });
}

/** Starts the stand-in for Codex, which the app treats as an AI CLI; the default fake CLI counts as a plain shell. */
export async function startCodex(page: Page, studio: Studio): Promise<void> {
  await studio.api('PUT', '/config/preferences', { cli: 'codex' });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole('button', { name: 'Start Codex' }).last().click();
  await expect(tabs(page).first().locator('.tab-activity')).toHaveText(/Sẵn sàng/, { timeout: 15_000 });
}

export function composer(page: Page): Locator {
  return page.locator('textarea.composer-textarea:visible').last();
}

/** Types into the Smart Prompt Composer and presses Enter, like a user. */
export async function sendPrompt(page: Page, text: string): Promise<void> {
  const box = composer(page);
  await box.click();
  await box.fill(text);
  await box.press('Enter');
}

export function tabs(page: Page): Locator {
  return page.getByRole('tab');
}

export async function newTab(page: Page): Promise<void> {
  const count = await tabs(page).count();
  await page.getByRole('button', { name: '+ Tab' }).click();
  await expect(tabs(page)).toHaveCount(count + 1);
}

/** Picks a workspace for the active tab through the "Đổi Workspace" dialog. */
export async function chooseWorkspace(page: Page, workspace: string): Promise<void> {
  await page.getByRole('button', { name: 'Đổi Workspace' }).last().click();
  await page.getByRole('button', { name: workspace, exact: true }).last().click();
  await page.getByRole('button', { name: 'Chọn Workspace này' }).click();
  await expect(page.getByRole('heading', { name: /Sẵn sàng khởi chạy/ }).last()).toBeVisible();
  await expect(page.locator('.empty-head-text p:visible').last()).toHaveText(workspace);
}

export async function chooseTunnel(page: Page, label: RegExp): Promise<void> {
  const select = page.getByTitle('Chọn đường hầm riêng (SSH/Proxy) chỉ áp dụng cho Tab này').last();
  const option = page.getByRole('menuitemradio', { name: label });
  // The tunnel list loads after the page and can re-render the menu; retry until the choice sticks.
  await expect(async () => {
    if (!(await option.isVisible())) await select.click();
    await option.click({ timeout: 1000 });
    await expect(select).toContainText(label, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
}

export async function activeSessionCount(studio: Studio): Promise<number> {
  const { sessions } = await studio.api<{ sessions: { state: string }[] }>('GET', '/sessions');
  return sessions.filter((s) => ['starting', 'running', 'detached'].includes(s.state)).length;
}

export function starts(studio: Studio) {
  return studio.readLog().filter((e) => e.event === 'start');
}
