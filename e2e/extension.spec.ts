import { test as base, expect, chromium, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { cp, readFile, writeFile } from 'node:fs/promises';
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

test('recovers and exports a real capture after restarting Chromium', async ({ baseURL }, info) => {
  const extension = info.outputPath('extension');
  const profile = info.outputPath('profile');
  await cp(dist, extension, { recursive: true });
  const manifestPath = path.join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  // The test opens the popup as a page, so it grants access only to the loopback fixture.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const launch = () =>
    chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      viewport: { width: 800, height: 600 },
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });

  let context = await launch();
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const url = new URL('restart-fixture.html', baseURL).href;
    const source = await context.newPage();
    await source.route(url, route =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Restart fixture</title><body style="margin:0;height:60000px;background:#287758">',
      }),
    );
    await source.goto(url);
    const popup = await context.newPage();
    await popup.goto(origin + '/popup.html');
    await source.bringToFront();
    const response = await popup.evaluate(async sourceURL => {
      const tab = (await chrome.tabs.query({})).find(item => item.url === sourceURL);
      if (tab?.id === undefined) throw new Error('Fixture tab is missing.');
      return chrome.runtime.sendMessage({ type: 'start', tabId: tab.id });
    }, url);
    expect(response).toMatchObject({ ok: true, running: true });
    await expect
      .poll(
        () =>
          popup.evaluate(
            () =>
              new Promise<number>((resolve, reject) => {
                const open = indexedDB.open('pagescroll-local-v1');
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                  const db = open.result;
                  const transaction = db.transaction('capture-checkpoints');
                  const request = transaction.objectStore('capture-checkpoints').count();
                  transaction.oncomplete = () => {
                    db.close();
                    resolve(request.result);
                  };
                  transaction.onabort = () => {
                    db.close();
                    reject(transaction.error);
                  };
                };
              }),
          ),
        { timeout: 12000 },
      )
      .toBe(1);
    expect(await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'status' }))).toMatchObject({
      ok: true,
      running: true,
      phase: 'capturing',
    });
    // Crash this test browser so a graceful debugger detach cannot finish the job.
    const inspector = await context.browser()!.newBrowserCDPSession();
    await Promise.all([
      context.waitForEvent('close'),
      inspector.send('Browser.crash').catch(error => {
        if (!/closed|disconnected/i.test(String(error))) throw error;
      }),
    ]);
    context = await launch();
    const library = await context.newPage();
    await library.goto(origin + '/library.html');
    await library.getByRole('link', { name: 'Restart fixture' }).click();
    await expect(library.locator('#warningText')).toContainText('Recovered a partial capture');
    await expect(library.locator('#preview img').first()).toBeVisible();
    const download = library.waitForEvent('download');
    await library.getByRole('button', { name: 'Download PNG' }).click();
    const png = await readFile(await (await download).path());
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.readUInt32BE(20)).toBeLessThan(60000);
    expect(png.readUInt32BE(20)).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});
