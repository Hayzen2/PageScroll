import { test, expect, chromium } from '@playwright/test';
import path from 'node:path';
import { cp, readFile, writeFile } from 'node:fs/promises';
import type { CaptureRecord } from '../src/types/capture.js';

test('region capture stores just the selected source pixels at device resolution', async ({ baseURL }, info) => {
  const extension = info.outputPath('extension');
  await cp(path.resolve('dist'), extension, { recursive: true });
  const manifestPath = path.join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  // The popup runs as an extension tab during the test, so grant access to this fixture.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(info.outputPath('profile'), {
    channel: 'chromium',
    viewport: null,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--window-size=800,700',
      '--force-device-scale-factor=2',
    ],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const source = await context.newPage();
    const url = new URL('region-fixture.html', baseURL).href;
    await source.route(url, route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Region fixture</title>
          <body style="margin:0;height:2000px;background:#e05050">
            <div style="position:fixed;left:40px;top:60px;width:120px;height:90px;background:#247450"></div>
          </body>`,
      }),
    );
    await source.goto(url);
    expect(await source.evaluate(() => devicePixelRatio)).toBe(2);
    await source.evaluate(() => window.scrollTo(0, 400));
    const popup = await context.newPage();
    await popup.goto(origin + '/popup.html');
    await source.bringToFront();
    const start = () =>
      popup.evaluate(async sourceURL => {
        const tab = (await chrome.tabs.query({})).find(item => item.url === sourceURL);
        if (tab?.id === undefined) throw new Error('Fixture tab is missing.');
        return chrome.runtime.sendMessage({ type: 'region', tabId: tab.id });
      }, url);
    const status = () => popup.evaluate(() => chrome.runtime.sendMessage({ type: 'status' }));
    const stored = () =>
      popup.evaluate(async () => {
        const { DB_NAME } = await import(chrome.runtime.getURL('shared/storage.js'));
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(DB_NAME);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const transaction = db.transaction(['captures', 'capture-checkpoints']);
        const captures = transaction.objectStore('captures').getAll() as IDBRequest<CaptureRecord[]>;
        const checkpoints = transaction.objectStore('capture-checkpoints').count();
        try {
          await new Promise<void>((resolve, reject) => {
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(transaction.error);
          });
          const images = await Promise.all(
            captures.result.flatMap(capture =>
              capture.frames.map(async frame => {
                const bitmap = await createImageBitmap(frame.blob);
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const ctx = canvas.getContext('2d')!;
                ctx.drawImage(bitmap, 0, 0);
                const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
                const green = [36, 116, 80, 255];
                const result = {
                  title: capture.title,
                  width: bitmap.width,
                  height: bitmap.height,
                  allGreen: pixels.every((value, i) => value === green[i % 4]),
                };
                bitmap.close();
                return result;
              }),
            ),
          );
          return { images, captures: captures.result.length, checkpoints: checkpoints.result };
        } finally {
          db.close();
        }
      });
    const selector = source.getByRole('dialog', { name: 'Select capture region' });

    expect(await start()).toMatchObject({ ok: true, running: true, phase: 'selecting' });
    await expect(selector).toBeVisible();
    await source.keyboard.press('Escape');
    await expect(selector).toHaveCount(0);
    await expect.poll(status).toMatchObject({ ok: true, running: false });
    expect(await stored()).toEqual({ images: [], captures: 0, checkpoints: 0 });

    await source.evaluate(() => {
      window.addEventListener(
        'keydown',
        event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        { capture: true },
      );
    });
    expect(await start()).toMatchObject({ ok: true, running: true });
    await expect(selector).toBeVisible();
    await source.keyboard.press('Escape');
    await expect(selector).toBeVisible();
    await selector.getByRole('button', { name: 'Cancel selection' }).click();
    await expect(selector).toHaveCount(0);
    await expect.poll(status).toMatchObject({ ok: true, running: false });
    expect(await stored()).toEqual({ images: [], captures: 0, checkpoints: 0 });

    expect(await start()).toMatchObject({ ok: true, running: true });
    await expect(selector).toBeVisible();
    await source.mouse.move(160, 150);
    await source.mouse.down();
    await source.mouse.move(40, 60, { steps: 4 });
    await source.mouse.up();
    await expect(selector).toHaveCount(0);
    await expect.poll(status).toMatchObject({ ok: true, running: false });
    expect(await stored()).toEqual({
      images: [{ title: 'Region fixture', width: 240, height: 180, allGreen: true }],
      captures: 1,
      checkpoints: 0,
    });
  } finally {
    await context.close();
  }
});
