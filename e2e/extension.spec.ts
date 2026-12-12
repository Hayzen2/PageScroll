import { test as base, expect, chromium, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type * as Storage from '../src/shared/storage.js';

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
      headless: true,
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

test('pastes a cropped and redacted PNG copied by the installed extension', async ({
  context,
  extensionId,
  baseURL,
}) => {
  const origin = `chrome-extension://${extensionId}`;
  const editor = await context.newPage();
  await editor.goto(origin + '/library.html');
  await editor.evaluate(async () => {
    const storage = (await import(chrome.runtime.getURL('shared/storage.js'))) as typeof Storage;
    const canvas = new OffscreenCanvas(200, 160);
    const drawing = canvas.getContext('2d')!;
    drawing.fillStyle = '#ff0000';
    drawing.fillRect(0, 0, 200, 160);
    drawing.fillStyle = '#008000';
    drawing.fillRect(80, 50, 100, 80);
    await storage.saveCapture({
      id: 'clipboard-fixture',
      title: 'Clipboard fixture',
      url: 'https://example.com/',
      created: 1,
      width: 200,
      height: 160,
      frames: [
        {
          blob: await canvas.convertToBlob(),
          left: 0,
          top: 0,
          y: 0,
          w: 200,
          h: 160,
          innerW: 200,
          innerH: 160,
          total: 160,
          totalW: 200,
          kind: 'Visible area',
        },
      ],
      edits: {
        crop: { x: 80, y: 50, w: 100, h: 80 },
        layout: 'a4',
        quality: 'lossless',
        regions: { document: { rects: [], source: '' }, content: { rects: [], source: '' } },
        redactions: [{ id: 'mask', x: 100, y: 70, w: 25, h: 25 }],
      },
    });
  });
  await editor.goto(origin + '/editor.html?id=clipboard-fixture');
  await editor.getByRole('button', { name: 'Copy PNG' }).click();
  await expect(editor.locator('#status')).toHaveText('PNG copied to clipboard.');

  const receiver = await context.newPage();
  const receiverURL = new URL('clipboard-fixture.html', baseURL).href;
  await receiver.route(receiverURL, route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div contenteditable aria-label="Paste target"></div>',
    }),
  );
  await receiver.goto(receiverURL);
  await receiver.evaluate(() => {
    document.addEventListener('paste', async event => {
      event.preventDefault();
      const png = Array.from(event.clipboardData?.files ?? []).find(file => file.type === 'image/png');
      if (!png) return;
      const bitmap = await createImageBitmap(png);
      try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const drawing = canvas.getContext('2d')!;
        drawing.drawImage(bitmap, 0, 0);
        const redacted = drawing.getImageData(25, 25, 1, 1).data;
        const visible = drawing.getImageData(60, 25, 1, 1).data;
        document.body.dataset.pasted = [bitmap.width, bitmap.height, ...redacted, ...visible].join(',');
      } finally {
        bitmap.close();
      }
    });
  });
  await receiver.getByLabel('Paste target').press('ControlOrMeta+v');
  await expect(receiver.locator('body')).toHaveAttribute('data-pasted', '100,80,0,0,0,255,0,128,0,255');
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
