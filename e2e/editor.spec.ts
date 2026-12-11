import { test, expect, seed, sample, cls, screenshotPath } from './fixtures.js';
import type { Page } from '@playwright/test';

async function openEditor(page: Page, open: (path: string) => Promise<Page>, id = 'a') {
  await open('library.html');
  await seed(page, sample);
  await page.goto(`editor.html?id=${id}`);
}

test.describe('slow storage', () => {
  // Long enough that the skeleton is still up when a busy machine finishes loading the page.
  test.use({ harness: { dbDelay: 2500 } });
  test('shows a page skeleton and disabled controls, then the capture without shifting', async ({ page, open }) => {
    await openEditor(page, open);
    await expect(page.locator('#loading')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Opening capture…');
    await expect(page.getByRole('button', { name: 'Download PDF' })).toBeDisabled();
    await expect(page.locator('#message')).toBeHidden();
    const toolbar = await page.getByRole('toolbar').boundingBox();
    const footer = await page.getByRole('button', { name: 'Download PNG' }).boundingBox();
    await expect(page.locator('#preview')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(sample[0].title);
    expect(await page.getByRole('toolbar').boundingBox()).toEqual(toolbar);
    expect(await page.getByRole('button', { name: 'Download PNG' }).boundingBox()).toEqual(footer);
    const layout = await cls(page);
    expect(layout.score, JSON.stringify(layout.shifts)).toBeLessThanOrEqual(0.01);
  });
});

test('a missing capture shows an error with ways forward', async ({ page, open }) => {
  await open('editor.html?id=missing');
  await expect(page.getByRole('heading', { name: 'This capture couldn’t be opened' })).toBeVisible();
  await expect(page.locator('#messageText')).toContainText('Capture not found');
  await expect(page.locator('#loading')).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Capture unavailable');
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeDisabled();
  await expect(page.locator('#message').getByRole('link', { name: 'Back to library' })).toHaveAttribute(
    'href',
    'library.html',
  );
  // Reloading can't bring back a deleted capture, so retry isn't offered.
  await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();
});

test.describe('loaded capture', () => {
  test.beforeEach(async ({ page, open }) => {
    await openEditor(page, open);
    await expect(page.locator('#preview')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#status')).toHaveText(/Ready|Review|No page edges|No distinct/);
  });

  test('crop by dragging shows a live size and updates coordinates; reset restores the full page', async ({ page }) => {
    const crop = page.getByRole('button', { name: 'Crop', exact: true });
    const before = await crop.boundingBox();
    await crop.click();
    await expect(page.getByRole('button', { name: 'Done' }).first()).toHaveAttribute('aria-pressed', 'true');
    expect(await page.locator('#cropMode').boundingBox()).toEqual(before);
    const box = (await page.locator('#preview').boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.1, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + 200, { steps: 6 });
    await expect(page.locator('#selectionSize')).toHaveText(/^\d[\d,]* × \d[\d,]*$/);
    await page.mouse.up();
    await page.screenshot({ path: screenshotPath('editor-crop') });
    const width = Number(await page.locator('#w').inputValue());
    expect(width).toBeGreaterThan(300);
    expect(width).toBeLessThan(500);
    await expect(page.locator('#selection')).toBeVisible();
    await page.locator('#cropMode').click();
    await expect(page.locator('#cropMode')).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: 'Reset crop' }).click();
    await expect(page.locator('#w')).toHaveValue('800');
    await expect(page.locator('#selection')).toBeHidden();
  });

  test('exact coordinates update the estimate', async ({ page }) => {
    await page.getByText('Crop coordinates').click();
    await page.getByLabel('Height').fill('900');
    await page.getByLabel('Height').press('Tab');
    await expect(page.locator('#estimate')).toContainText('800 × 900 px');
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('long');
    await expect(page.locator('#estimate')).toHaveText('1 PDF page · 800 × 900 px');
  });

  test('restores the saved crop, page selections, layout, and quality after reopening', async ({ page }) => {
    await page.goto('editor.html?id=b');
    await page.getByRole('button', { name: 'Clear all' }).click();
    await page.getByText('Crop coordinates').click();
    await page.getByLabel('Height').fill('900');
    await page.getByLabel('Height').press('Tab');
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('letter');
    await page.getByRole('radio', { name: /Balanced/ }).check();
    await expect(page.getByText('Edits saved.')).toBeVisible();
    await page.reload();
    await expect(page.locator('#h')).toHaveValue('900');
    await expect(page.getByRole('combobox', { name: 'PDF pages' })).toHaveValue('letter');
    await expect(page.getByRole('radio', { name: /Balanced/ })).toBeChecked();
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('document');
    await expect(page.locator('#pageOutlines > *')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Use A4 instead' })).toBeVisible();
  });

  test('downloads a PDF with the chosen quality and a PNG', async ({ page }) => {
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('a4');
    await expect(page.locator('#sizeStatus')).toHaveText('Sizes ready.', { timeout: 20_000 });
    await page.getByRole('radio', { name: /Balanced/ }).check();
    await expect(page.locator('#selectedSize')).toHaveText(/KB|MB/);
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    expect((await pdf).suggestedFilename()).toMatch(/^Designing data-intensive.*\.pdf$/);
    await expect(page.locator('#status')).toHaveText('PDF download requested.');
    const png = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PNG' }).click();
    expect((await png).suggestedFilename()).toMatch(/\.png$/);
  });

  test('cancels a pending export and allows another download', async ({ page }) => {
    await page.evaluate(() => {
      window.Worker = class extends Worker {
        override postMessage(message: { type: string }) {
          if (message.type !== 'pdf') super.postMessage(message);
        }
      };
    });
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('a4');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    await page.getByRole('button', { name: 'Cancel export' }).click();
    await expect(page.locator('#status')).toHaveText('Export canceled.');
    const png = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PNG' }).click();
    expect((await png).suggestedFilename()).toMatch(/\.png$/);
  });

  test('page tools keep their size; clearing pages offers A4 in the same place', async ({ page }) => {
    await expect(page.getByRole('combobox', { name: 'PDF pages' })).toHaveValue('document');
    const add = page.locator('#markPage');
    // Document coordinates: clicking may scroll the page on small screens.
    const place = () =>
      add.evaluate(el => {
        const r = el.getBoundingClientRect();
        return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height };
      });
    const before = await place();
    await add.click();
    await expect(add).toHaveAttribute('aria-pressed', 'true');
    await expect(add).toHaveAccessibleName('Done');
    expect(await place()).toEqual(before);
    await add.click();
    await expect(add).toHaveAccessibleName('Add page');
    // Measured against its neighbour: the footer is sticky, so viewport position follows scrolling.
    const geometry = () =>
      page.evaluate(() => {
        const a = document.getElementById('pdfAction')!.getBoundingClientRect(),
          b = document.getElementById('png')!.getBoundingClientRect();
        return { w: a.width, h: a.height, dx: a.x - b.x, dy: a.y - b.y };
      });
    const slot = await geometry();
    if (await page.getByRole('button', { name: 'Clear all' }).isEnabled())
      await page.getByRole('button', { name: 'Clear all' }).click();
    const useA4 = page.getByRole('button', { name: 'Use A4 instead' });
    await expect(useA4).toBeVisible();
    expect(await geometry()).toEqual(slot);
    await useA4.click();
    await expect(page.getByRole('combobox', { name: 'PDF pages' })).toHaveValue('a4');
    await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible();
  });

  test('delete confirms, then returns to the library', async ({ page }) => {
    await page.locator('#delete').click();
    const dialog = page.getByRole('dialog', { name: 'Delete this capture?' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Delete capture' }).click();
    await expect(page).toHaveURL(/library\.html$/);
    await expect(page.getByRole('status').first()).toHaveText('Capture deleted.');
    await expect(page.locator('#items > article')).toHaveCount(2);
  });

  test('focused controls are never hidden behind the sticky download bar', async ({ page }) => {
    const bar = page.locator('#pdfAction').locator('..').locator('..');
    for (const id of ['layout', 'findPages', 'markPage', 'undoPage', 'clearPages']) {
      await page.locator('#' + id).focus();
      // Focus scrolling can settle a frame later under load, so poll the geometry.
      await expect
        .poll(
          async () => {
            const control = (await page.locator('#' + id).boundingBox())!,
              footer = (await bar.boundingBox())!;
            return control.y + control.height - footer.y;
          },
          { message: id },
        )
        .toBeLessThanOrEqual(1);
    }
  });

  test('keyboard order: back, delete, crop tools, zoom, then export settings', async ({ page }) => {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Library' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#delete')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#cropMode')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#cropMode')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Tab');
    await expect(page.locator('#reset')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('combobox', { name: 'Zoom' })).toBeFocused();
  });
});

test.describe('Google Docs capture', () => {
  test('detected pages are outlined and numbered', async ({ page, open }) => {
    await openEditor(page, open, 'b');
    await expect(page.locator('#pageOutlines > div')).toHaveCount(3);
    await expect(page.locator('#pageInfo')).toHaveText('3 pages · paper boundaries');
    await expect(page.locator('#estimate')).toHaveText(/^3 PDF pages/);
  });
});

test.describe('partial capture', () => {
  test('shows the capture notice', async ({ page, open }) => {
    await openEditor(page, open, 'c');
    await expect(page.getByRole('note')).toHaveText('Partial capture saved.');
  });
});
