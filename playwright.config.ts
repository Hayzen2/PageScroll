import { defineConfig, devices } from '@playwright/test';

const port = 4317;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  // Editor tests decode screenshots and start their own export workers; more parallel
  // browsers than this starve each other of CPU and make timing assertions unreliable.
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: /extension\.spec/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile',
      testIgnore: /extension\.spec|responsive\.spec/,
      use: { ...devices['Pixel 7'], viewport: { width: 375, height: 740 } },
    },
    // Loads the real unpacked build from dist/ in Chromium with extension support.
    { name: 'extension', testMatch: /extension\.spec/ },
  ],
  webServer: {
    command: `node e2e/server.mjs`,
    env: { PORT: String(port) },
    url: `http://127.0.0.1:${port}/library.html`,
    reuseExistingServer: !process.env.CI,
  },
});
