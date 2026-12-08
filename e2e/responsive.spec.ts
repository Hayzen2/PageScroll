import { test, expect, seed, sample, expectNoHorizontalOverflow, cls, screenshotPath } from './fixtures.js';

const widths = [320, 375, 430, 768, 1024, 1280, 1440, 1920];
const shot = screenshotPath;

for (const width of widths) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: width < 768 ? 800 : 900 } });

    test('library: no overflow, stable load', async ({ page, open }) => {
      await open('library.html');
      await seed(page, sample);
      await page.reload();
      await expect(page.getByRole('heading', { level: 2, name: sample[0].title })).toBeVisible();
      await page.evaluate(() => Promise.all([...document.images].map(i => i.decode().catch(() => {}))));
      await expectNoHorizontalOverflow(page);
      const layout = await cls(page);
      expect(layout.score, JSON.stringify(layout.shifts)).toBeLessThanOrEqual(0.01);
      await page.screenshot({ path: shot(`library-${width}`), fullPage: true });
    });

    test('editor: no overflow, stable load', async ({ page, open }) => {
      await open('library.html');
      await seed(page, sample);
      await page.goto('editor.html?id=b');
      await expect(page.locator('#preview')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#sizeStatus')).toHaveText(/Sizes ready/, { timeout: 20_000 });
      await expectNoHorizontalOverflow(page);
      const layout = await cls(page);
      expect(layout.score, JSON.stringify(layout.shifts)).toBeLessThanOrEqual(0.01);
      await page.screenshot({ path: shot(`editor-${width}`), fullPage: width < 1024 });
    });
  });
}

test('popup at its fixed width: idle and capturing', async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await open('popup.html');
  await expect(page.locator('#pageTitle')).toHaveText('Example article');
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: shot('popup-idle') });
  await page.evaluate(() => {
    window.__pw.status = {
      running: true,
      phase: 'capturing',
      stopRequested: false,
      percent: 42,
      screens: 5,
      title: 'Example article',
    };
  });
  await expect(page.locator('#percent')).toHaveText('42%');
  await page.screenshot({ path: shot('popup-capturing') });
});
