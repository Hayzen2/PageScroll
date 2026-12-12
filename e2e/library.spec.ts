import type { Page } from '@playwright/test';
import type * as Storage from '../src/shared/storage.js';
import { test, expect, seed, sample, cls, expectNoHorizontalOverflow } from './fixtures.js';

const cards = (page: Page) => page.locator('#items > article');

for (const version of [1, 2, 4] as const) {
  test(`migrates capture summaries from IndexedDB version ${version}`, async ({ page, open }) => {
    await open('popup.html');
    await seed(page, [sample[0]], version);
    await page.goto('library.html');
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page).locator('h2')).toHaveText(sample[0].title);
    await expect(cards(page).locator('img')).toHaveJSProperty('naturalWidth', 480);
    await expect(cards(page).locator('img')).toHaveJSProperty('naturalHeight', 300);

    const metadata = await page.evaluate(async () => {
      const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
      const [summary] = await storage.listCaptures();
      const capture = (await storage.getCapture(summary.id))!;
      const originalDecode = createImageBitmap;
      let decodedAgain = false;
      globalThis.createImageBitmap = () => {
        decodedAgain = true;
        throw new Error('The thumbnail should already be stored.');
      };
      const thumbnail = await storage.getCaptureThumbnail(summary.id, summary.thumbnailKey!);
      globalThis.createImageBitmap = originalDecode;
      return {
        screens: summary.screenCount,
        fullScreens: capture.frames.length,
        bytes: summary.bytes,
        fullBytes: capture.frames.reduce((total, frame) => total + frame.blob.size, 0),
        containsLegacyPreview: 'preview' in summary,
        decodedAgain,
        thumbnailBytes: thumbnail?.size,
        firstFrameBytes: capture.frames[0].blob.size,
        recovered: await storage.recoverCaptureCheckpoints(),
      };
    });
    expect(metadata.screens).toBe(sample[0].screens);
    expect(metadata.fullScreens).toBe(metadata.screens);
    expect(metadata.bytes).toBe(metadata.fullBytes);
    expect(metadata.containsLegacyPreview).toBe(false);
    expect(metadata.decodedAgain).toBe(false);
    expect(metadata.thumbnailBytes).toBeGreaterThan(0);
    expect(metadata.thumbnailBytes).toBeLessThan(metadata.firstFrameBytes);
    expect(metadata.recovered).toBe(version === 2 ? 1 : 0);
    await page.reload();
    await expect(cards(page)).toHaveCount(version === 2 ? 2 : 1);
  });
}

test('recovers a checkpoint once and keeps the existing library', async ({ page, open }) => {
  await open('popup.html');
  await seed(page, [sample[0]]);
  const counts = await page.evaluate(async () => {
    const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
    const source = (await storage.getCapture('a'))!;
    const checkpoint = {
      ...source,
      id: 'checkpoint',
      title: 'Recovered screenshot',
    };
    await storage.saveCaptureCheckpoint(
      { ...checkpoint, height: source.frames[0].h, frames: source.frames.slice(0, 1) },
      0,
    );
    await storage.saveCaptureCheckpoint(
      { ...checkpoint, height: source.frames[1].y + source.frames[1].h, frames: source.frames.slice(1, 2) },
      1,
    );
    const before = (await storage.listCaptures()).length;
    const first = await storage.recoverCaptureCheckpoints();
    const second = await storage.recoverCaptureCheckpoints();
    const recovered = (await storage.getCapture(checkpoint.id))!;
    return { counts: [before, first, second], offsets: recovered.frames.map(frame => frame.y) };
  });
  expect(counts).toEqual({ counts: [1, 1, 0], offsets: [0, 600] });
  await page.goto('library.html');
  await expect(cards(page)).toHaveCount(2);
  await page.getByRole('link', { name: 'Recovered screenshot' }).click();
  await expect(page.locator('#warningText')).toContainText('Recovered');
  await expect(page.locator('#dimensions')).toContainText('2 screens');
});

test.describe('slow storage', () => {
  test.use({ harness: { dbDelay: 1200 } });
  test('shows skeletons, never the empty state, while loading; then content without shifting', async ({
    page,
    open,
  }) => {
    await open('library.html');
    await seed(page, sample);
    await page.reload();
    await expect(page.locator('#items')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#items .skeleton').first()).toBeVisible();
    await expect(page.locator('#empty')).toBeHidden();
    const toolbar = await page.locator('#search').boundingBox();
    await expect(cards(page)).toHaveCount(3);
    await expect(page.locator('#items')).toHaveAttribute('aria-busy', 'false');
    expect(await page.locator('#search').boundingBox()).toEqual(toolbar);
    const layout = await cls(page);
    expect(layout.score, JSON.stringify(layout.shifts)).toBeLessThanOrEqual(0.01);
  });

  test('empty library shows guidance only after loading finishes', async ({ page, open }) => {
    await open('library.html');
    await expect(page.locator('#empty')).toBeHidden();
    await expect(page.getByRole('heading', { name: 'No captures yet' })).toBeVisible();
    await expect(page.locator('#summary')).toHaveText('No captures');
    await expect(page.getByRole('button', { name: 'Delete all' })).toBeDisabled();
    await expect(page.locator('#search')).toBeDisabled();
  });
});

test.describe('storage failure', () => {
  test.use({ harness: { dbFailures: 1 } });
  test('shows an error with a working retry', async ({ page, open }) => {
    await open('library.html');
    await expect(page.getByRole('heading', { name: 'The library couldn’t be opened' })).toBeVisible();
    await expect(page.locator('#errorText')).toHaveText('Simulated storage failure.');
    await expect(page.locator('#empty')).toBeHidden();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'No captures yet' })).toBeVisible();
    await expect(page.locator('#error')).toBeHidden();
  });
});

test.describe('with captures', () => {
  test.beforeEach(async ({ page, open }) => {
    await open('library.html');
    await seed(page, sample);
    await page.reload();
    await expect(cards(page)).toHaveCount(3);
  });

  test('lists captures newest first with titles, addresses and warnings', async ({ page }) => {
    await expect(page.locator('#summary')).toHaveText(/^3 captures, /);
    await expect(cards(page).locator('h2')).toHaveText([
      'Release notes',
      'Đề MoMo 2026 - Google Tài liệu',
      sample[0].title,
    ]);
    await expect(cards(page).first()).toContainText('example.org');
    await expect(cards(page).first()).toContainText('Partial capture saved.');
    await expect(cards(page).first().locator('img')).toHaveJSProperty('complete', true);
  });

  test('search matches accents and addresses; no-match state clears', async ({ page }) => {
    await page.getByRole('searchbox', { name: 'Search captures' }).fill('TÀI LIỆU');
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole('searchbox', { name: 'Search captures' }).fill('example.org');
    await expect(cards(page).locator('h2')).toHaveText(['Release notes']);
    await page.getByRole('searchbox', { name: 'Search captures' }).fill('nothing like this');
    await expect(page.getByRole('heading', { name: 'No matching captures' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(cards(page)).toHaveCount(3);
    await expect(page.getByRole('searchbox')).toBeFocused();
  });

  test('sorting reorders without reloading thumbnails', async ({ page }) => {
    const firstImage = cards(page).first().locator('img');
    await expect(firstImage).toHaveAttribute('src', /^blob:/);
    const src = await firstImage.getAttribute('src');
    await page.getByRole('combobox', { name: 'Sort captures' }).selectOption('old');
    await expect(cards(page).locator('h2').first()).toHaveText(sample[0].title);
    await page.getByRole('combobox', { name: 'Sort captures' }).selectOption('title');
    await expect(cards(page).locator('h2').last()).toHaveText('Release notes');
    await page.getByRole('combobox', { name: 'Sort captures' }).selectOption('new');
    expect(await cards(page).first().locator('img').getAttribute('src')).toBe(src);
  });

  test('delete asks in a modal dialog; cancel and Escape keep the capture', async ({ page }) => {
    const del = page.getByRole('button', { name: 'Delete Release notes' });
    await del.click();
    const dialog = page.getByRole('dialog', { name: 'Delete this capture?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(cards(page)).toHaveCount(3);
    await expect(del).toBeFocused();
    await del.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(cards(page)).toHaveCount(3);
    await del.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete capture' }).click();
    await expect(cards(page)).toHaveCount(2);
    await expect(page.getByRole('status').first()).toHaveText('Capture deleted.');
    await page.reload();
    await expect(cards(page)).toHaveCount(2);
  });

  test('delete all clears the library after confirmation', async ({ page }) => {
    await page.getByRole('button', { name: 'Delete all' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete all captures?' });
    await expect(dialog).toContainText('All 3 saved captures');
    await dialog.getByRole('button', { name: 'Delete all' }).click();
    await expect(page.getByRole('heading', { name: 'No captures yet' })).toBeVisible();
    await expect(page.getByRole('status').first()).toHaveText('All captures deleted.');
  });

  test('refreshes from summaries only when a capture is saved elsewhere', async ({ page }) => {
    await seed(page, [
      { id: 'd', title: 'Freshly saved', url: 'https://example.net/', created: Date.UTC(2026, 11, 8), screens: 1 },
    ]);
    await page.evaluate(() => {
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args) {
        if ([args[0]].flat().includes('captures')) throw new Error('Library refresh opened full capture records');
        return transaction.apply(this, args);
      };
      const c = new BroadcastChannel('pagescroll-capture-events');
      c.postMessage('saved');
      c.close();
    });
    await expect(cards(page).locator('h2').first()).toHaveText('Freshly saved');
    await expect(cards(page)).toHaveCount(4);
  });

  test('keyboard: skip link, search, sort, then capture links in order', async ({ page }) => {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to captures' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'PageScroll' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('searchbox')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('combobox', { name: 'Sort captures' })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Release notes' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Delete Release notes' })).toBeFocused();
  });

  test('skip link moves focus to the captures', async ({ page }) => {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('#items')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Release notes' })).toBeFocused();
  });
});

test('paginates large libraries and searches across all pages', async ({ page, open }) => {
  await open('popup.html');
  await seed(
    page,
    Array.from({ length: 27 }, (_, i) => ({
      id: `capture-${i}`,
      title: `Capture ${i + 1}`,
      url: 'https://example.net/',
      created: i + 1,
      width: 160,
      screens: 1,
    })),
  );
  await page.goto('library.html');
  const pagination = page.getByRole('navigation', { name: 'Capture pages' });
  await expect(cards(page)).toHaveCount(24);
  await expect(pagination).toContainText('Page 1 of 2');
  await expect(pagination.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await pagination.getByRole('button', { name: 'Next' }).click();
  await expect(cards(page).locator('h2')).toHaveText(['Capture 3', 'Capture 2', 'Capture 1']);
  await expect(pagination.getByRole('button', { name: 'Next' })).toBeDisabled();
  await expect(page.locator('#items')).toBeFocused();
  await pagination.getByRole('button', { name: 'Previous' }).click();
  await expect(cards(page)).toHaveCount(24);
  await page.getByRole('searchbox').fill('Capture 1');
  await expect(cards(page).locator('h2').last()).toHaveText('Capture 1');
  await expect(pagination).toBeHidden();
});

test('delete all spares a capture saved while the dialog was open', async ({ page, open }) => {
  await open('library.html');
  await seed(page, sample);
  await page.reload();
  await expect(cards(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Delete all' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete all captures?' });
  await expect(dialog).toContainText('All 3 saved captures');
  // A background capture finishes while the person is reading the dialog.
  await seed(page, [
    { id: 'late', title: 'Saved meanwhile', url: 'https://example.net/', created: Date.now(), screens: 1 },
  ]);
  await page.evaluate(() => {
    const c = new BroadcastChannel('pagescroll-capture-events');
    c.postMessage('saved');
    c.close();
  });
  await dialog.getByRole('button', { name: 'Delete all' }).click();
  await expect(cards(page).locator('h2')).toHaveText(['Saved meanwhile']);
});

test('deleting the last capture moves focus to the empty state', async ({ page, open }) => {
  await open('library.html');
  await seed(page, [sample[2]]);
  await page.reload();
  await page.getByRole('button', { name: 'Delete Release notes' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete capture' }).click();
  await expect(page.getByRole('heading', { name: 'No captures yet' })).toBeFocused();
});

test('very long titles and addresses stay inside their cards', async ({ page, open }) => {
  const long = 'A'.repeat(30) + ' ' + 'Ultra-long-unbroken-title-segment-'.repeat(8);
  await open('library.html');
  await seed(page, [
    {
      id: 'long',
      title: long,
      url: 'https://sub.' + 'very-long-domain-name-'.repeat(6) + 'example.com/' + 'path/'.repeat(30),
      created: Date.now(),
      screens: 1,
    },
  ]);
  await page.reload();
  await expect(cards(page)).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
  const card = await cards(page).boundingBox();
  const title = await cards(page).locator('h2 a').boundingBox();
  expect(title!.x + title!.width).toBeLessThanOrEqual(card!.x + card!.width + 1);
  const lines = await cards(page)
    .locator('h2 a')
    .evaluate(el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  expect(lines).toBeLessThanOrEqual(2);
});
