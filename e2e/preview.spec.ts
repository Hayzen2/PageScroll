import { expect, seed, test } from './fixtures.js';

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
