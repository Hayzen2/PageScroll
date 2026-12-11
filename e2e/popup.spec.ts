import { test, expect, cls } from './fixtures.js';

test.use({ viewport: { width: 360, height: 420 } });

test('shows the page that will be captured and starts a capture for that tab', async ({ page, open }) => {
  await open('popup.html');
  await expect(page.locator('#pageTitle')).toHaveText('Example article');
  await expect(page.locator('#pageHost')).toHaveText('example.com');
  const start = page.getByRole('button', { name: 'Capture full page' });
  await expect(start).toBeEnabled();
  await start.click();
  expect(await page.evaluate(() => window.__pw.sent)).toContainEqual({ type: 'start', tabId: 7 });
});

test('starts a visible area capture for the active tab', async ({ page, open }) => {
  await open('popup.html');
  await page.getByRole('button', { name: 'Capture visible area' }).click();
  expect(await page.evaluate(() => window.__pw.sent)).toContainEqual({ type: 'visible', tabId: 7 });
});

test('starts a region selection for the active tab', async ({ page, open }) => {
  await open('popup.html');
  await page.getByRole('button', { name: 'Capture region' }).click();
  expect(await page.evaluate(() => window.__pw.sent)).toContainEqual({ type: 'region', tabId: 7 });
});

test.describe('protected page', () => {
  test.use({ harness: { tab: { id: 3, title: 'Extensions', url: 'chrome://extensions/' } } });
  test('capture is disabled with an explanation', async ({ page, open }) => {
    await open('popup.html');
    await expect(page.locator('#pageTitle')).toHaveText('This page can’t be captured');
    await expect(page.getByRole('button', { name: 'Capture full page' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Capture visible area' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Capture region' })).toBeDisabled();
    await expect(page.getByRole('status')).toHaveText(/Open a regular website/);
    await expect(page.getByRole('button', { name: 'Open library' })).toBeEnabled();
  });
});

test('capture progress replaces the target without moving the actions', async ({ page, open }) => {
  await open('popup.html');
  await expect(page.locator('#pageTitle')).toHaveText('Example article');
  const library = page.getByRole('button', { name: 'Open library' });
  const before = await library.boundingBox();
  await page.evaluate(() => {
    window.__pw.status = {
      running: true,
      phase: 'capturing',
      stopRequested: false,
      percent: 8,
      screens: 1,
      title: 'Example article',
    };
  });
  const bar = page.getByRole('progressbar');
  await expect(bar).toHaveAttribute('aria-valuenow', '8');
  await page.evaluate(() => {
    window.__pw.status = {
      running: true,
      phase: 'capturing',
      stopRequested: false,
      percent: 64,
      screens: 12,
      title: 'Example article',
    };
  });
  await expect(bar).toHaveAttribute('aria-valuenow', '64');
  // The visible fill must match: compare the bar's rendered width with its track.
  // Polled because the fill animates for 200ms.
  await expect
    .poll(() =>
      page.locator('#bar').evaluate(el => {
        const track = el.parentElement!.getBoundingClientRect().width;
        return Math.round((100 * el.getBoundingClientRect().width) / track);
      }),
    )
    .toBe(64);
  await expect(page.locator('#screens')).toHaveText('12 screens');
  expect(await library.boundingBox()).toEqual(before);
  // Stop is the only capture action while running.
  await expect(page.getByRole('button', { name: 'Capture full page' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Capture visible area' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Capture region' })).toBeHidden();
  await page.getByRole('button', { name: 'Stop and save' }).click();
  expect(await page.evaluate(() => window.__pw.sent)).toContainEqual({ type: 'stop' });
  await page.evaluate(() => {
    window.__pw.status = {
      running: true,
      phase: 'finishing',
      stopRequested: true,
      percent: 64,
      screens: 12,
      title: 'Example article',
    };
  });
  await expect(page.locator('#phase')).toHaveText('Saving capture…');
  await expect(page.getByRole('button', { name: 'Stop and save' })).toBeDisabled();
  await page.evaluate(() => {
    window.__pw.status = { running: false, notice: 'Capture saved to library.' };
  });
  await expect(page.getByRole('status')).toHaveText('Capture saved to library.');
  expect(await library.boundingBox()).toEqual(before);
  expect((await cls(page)).score).toBeLessThanOrEqual(0.01);
});

test('keyboard reaches every action in order', async ({ page, open }) => {
  await open('popup.html');
  await expect(page.getByRole('button', { name: 'Capture full page' })).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Capture full page' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Capture visible area' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Capture region' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Open library' })).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.__pw.sent)).toContainEqual({ type: 'library' });
});
