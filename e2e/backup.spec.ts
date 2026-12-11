import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import type * as Storage from '../src/shared/storage.js';
import type { CaptureEdits } from '../src/types/capture.js';
import { test, expect, seed, sample } from './fixtures.js';

async function downloadBackup(page: Page) {
  const button = page.getByRole('button', { name: 'Back up library' });
  await expect(button).toBeEnabled({ timeout: 3000 });
  const pending = page.waitForEvent('download');
  await button.click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.pagescroll$/);
  return readFile((await download.path())!);
}

test('restores original frames and edits alongside a capture with the same ID', async ({ page, open }) => {
  await open('popup.html');
  await seed(page, [sample[1]]);
  const edits: Omit<CaptureEdits, 'redactions'> = {
    crop: { x: 7, y: 8, w: 780, h: 1750 },
    layout: 'content',
    quality: 'lossless',
    regions: {
      document: { source: 'Detected', rects: [{ x: 80, y: 20, w: 640, h: 560 }] },
      content: { source: 'Manual', rects: [{ x: 15, y: 36, w: 720, h: 450 }] },
    },
  };
  await page.evaluate(async edits => {
    const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
    await storage.saveCaptureEdits('b', edits, { add: { id: 'redaction', x: 25, y: 60, w: 70, h: 30 } });
  }, edits);
  await page.goto('library.html');
  const backup = await downloadBackup(page);
  const expected = await snapshot(page, 'b');

  // Replace the source with different content under the same ID, as on another browser.
  await seed(page, [{ ...sample[2], id: 'b' }]);
  await page.reload();
  await expect(page.getByRole('link', { name: sample[2].title })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Restore backup' }).click();
  await (await chooser).setFiles({ name: 'library.pagescroll', mimeType: 'application/octet-stream', buffer: backup });

  await expect(page.locator('#backupStatus')).toContainText('Restored 1 capture');
  await expect(page.getByRole('link', { name: sample[2].title })).toHaveAttribute('href', 'editor.html?id=b');
  const restoredLink = page.getByRole('link', { name: sample[1].title });
  const restoredId = new URL((await restoredLink.getAttribute('href'))!, page.url()).searchParams.get('id')!;
  expect(restoredId).not.toBe('b');
  expect(await snapshot(page, restoredId)).toEqual(expected);

  await restoredLink.click();
  await expect(page.locator('#layout')).toHaveValue('content');
  await expect(page.locator('#redactionBoxes > *')).toHaveCount(1);
});

test('rejects a truncated backup without adding any captures', async ({ page, open }) => {
  await open('popup.html');
  await seed(page, sample.slice(0, 2));
  await page.goto('library.html');
  const backup = await downloadBackup(page);
  await page.evaluate(async () => {
    const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
    await storage.deleteCaptures(['a', 'b']);
  });
  await seed(page, [sample[2]]);
  await page.reload();
  await page.locator('input[type=file]').setInputFiles({
    name: 'truncated.pagescroll',
    mimeType: 'application/octet-stream',
    buffer: backup.subarray(0, -1),
  });
  await expect(page.locator('#backupStatus')).toContainText('Couldn’t restore backup');
  await page.reload();
  await expect(page.locator('#items article h2')).toHaveText([sample[2].title]);
});

function snapshot(page: Page, id: string) {
  return page.evaluate(async id => {
    const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
    const record = (await storage.getCapture(id))!;
    return {
      ...record,
      id: undefined,
      frames: await Promise.all(
        record.frames.map(async frame => ({
          ...frame,
          blob: {
            type: frame.blob.type,
            hash: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await frame.blob.arrayBuffer()))),
          },
        })),
      ),
    };
  }, id);
}
