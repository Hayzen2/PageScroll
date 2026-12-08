import { test as base, expect, chromium, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Smoke test against the real unpacked build in dist/, with the real service
 * worker and chrome.* APIs. Requires `npm run build` first.
 */
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const test = base.extend<{ context: BrowserContext; extensionId: string }>({
  // Playwright requires an object pattern here even when no fixtures are used.
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(new URL(worker.url()).host);
  },
});

test('the installed extension serves every view with its styles and background worker', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/library.html`);
  await expect(page.getByRole('heading', { name: 'No captures yet' })).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(230, 233, 240)');

  await page.setViewportSize({ width: 360, height: 420 });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  // Opened as a tab, the active tab is the extension page itself, which is protected.
  await expect(page.locator('#pageTitle')).toHaveText('This page can’t be captured');
  await expect(page.getByRole('button', { name: 'Open library' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Capture full page' })).toBeDisabled();

  await page.goto(`chrome-extension://${extensionId}/editor.html?id=missing`);
  await expect(page.getByRole('heading', { name: 'This capture couldn’t be opened' })).toBeVisible();
});
