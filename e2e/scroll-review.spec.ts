import { test, expect, seed, sample, screenshotPath } from './fixtures.js';

// Real-viewport screenshots of the mobile editor while scrolling (full-page captures
// stitch sticky elements in the wrong place, so they can't show this).
test('mobile editor: download bar while scrolling the settings', async ({ page, open }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await open('library.html');
  await seed(page, sample);
  await page.goto('editor.html?id=b');
  await expect(page.locator('#sizeStatus')).toHaveText('Sizes ready.', { timeout: 20_000 });
  await page.screenshot({ path: screenshotPath('mobile-editor-top') });
  await page.mouse.wheel(0, 420);
  await page.waitForTimeout(200);
  await page.screenshot({ path: screenshotPath('mobile-editor-mid') });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(200);
  await page.screenshot({ path: screenshotPath('mobile-editor-end') });
  // At the end of the page every setting sits above the sticky download bar.
  const bar = (await page.locator('#pdfAction').locator('../..').boundingBox())!;
  const crop = (await page.getByText('Crop coordinates').boundingBox())!;
  expect(crop.y + crop.height).toBeLessThanOrEqual(bar.y);
});
