import { expect, seed, test } from './fixtures.js';
import type * as Storage from '../src/shared/storage.js';

test('loads nearby preview images as the capture scrolls', async ({ page, open }) => {
  await open('popup.html');
  await seed(page, [
    { id: 'long-preview', title: 'Long capture', url: 'https://example.com/long', created: 1, screens: 16 },
  ]);
  await page.goto('editor.html?id=long-preview');
  const images = page.locator('#tiles img');
  await expect(images).toHaveCount(16);
  await expect
    .poll(() => images.first().evaluate(image => (image as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expect(images.last()).not.toHaveAttribute('src');

  await page.locator('#workspace').evaluate(workspace => {
    workspace.scrollTop = workspace.scrollHeight;
  });
  await expect.poll(() => images.last().evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(images.first()).not.toHaveAttribute('src');
});

test('identifies a damaged tile when the browser cannot display it', async ({ page, open }) => {
  await open('popup.html');
  await seed(page, [
    { id: 'damaged-preview', title: 'Damaged capture', url: 'https://example.com/damaged', created: 1, screens: 4 },
  ]);
  await page.evaluate(async () => {
    const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
    const capture = (await storage.getCapture('damaged-preview'))!;
    const last = capture.frames.at(-1)!;
    last.blob = last.blob.slice(0, 24, 'image/png'); // Keep the header but omit the image data.
    await storage.saveCapture(capture);
  });
  await page.goto('editor.html?id=damaged-preview');
  await expect
    .poll(() =>
      page
        .locator('#tiles img')
        .first()
        .evaluate(image => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.locator('#workspace').evaluate(workspace => {
    workspace.scrollTop = workspace.scrollHeight;
  });
  await expect(page.getByText('Screen 4 could not be displayed.')).toBeVisible();
});
