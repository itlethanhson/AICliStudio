import { defineConfig } from '@playwright/test';

// E2E tests start their own isolated server per test (temp home, temp workspaces,
// free port, fake CLI). They never touch ~/.aiclistudio or a real AI account.
// By default they use the locally installed Chrome; set E2E_BROWSER_CHANNEL=chromium
// after `npx playwright install chromium` to use the bundled browser instead.
const channel = process.env.E2E_BROWSER_CHANNEL || 'chrome';

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: 'test-results/e2e',
  use: {
    ...(channel === 'chromium' ? {} : { channel }),
    viewport: { width: 1400, height: 900 },
    locale: 'vi-VN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
