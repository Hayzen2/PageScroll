import type { Page } from '@playwright/test';
import { test, expect, seed, sample, screenshotPath } from './fixtures.js';

const shot = screenshotPath;
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test.describe('dark system theme', () => {
  test.use({ colorScheme: 'dark' });

  test('every view follows the system theme from first paint', async ({ page, open }) => {
    // The theme is CSS-only, so the very first style resolution is already dark.
    await open('library.html');
    expect(await background(page)).toBe('rgb(17, 19, 27)');
    await seed(page, sample);
    await page.reload();
    await expect(page.locator('#items > article')).toHaveCount(3);
    await page.screenshot({ path: shot('library-dark') });
    await page.goto('editor.html?id=b');
    await expect(page.locator('#sizeStatus')).toHaveText('Sizes ready.', { timeout: 20_000 });
    expect(await background(page)).toBe('rgb(17, 19, 27)');
    await page.screenshot({ path: shot('editor-dark') });
    await page.setViewportSize({ width: 360, height: 420 });
    await page.goto('popup.html');
    await expect(page.locator('#pageTitle')).toHaveText('Example article');
    await page.screenshot({ path: shot('popup-dark') });
  });

  test('the delete dialog is readable in dark mode', async ({ page, open }) => {
    await open('library.html');
    await seed(page, sample);
    await page.reload();
    await page.getByRole('button', { name: 'Delete Release notes' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot({ path: shot('dialog-dark') });
  });
});

test('light theme is the default', async ({ page, open }) => {
  await open('library.html');
  expect(await background(page)).toBe('rgb(230, 233, 240)');
});
