import { test, expect, seed, sample, cls, screenshotPath } from './fixtures.js';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import type * as Raster from '../src/workers/raster.js';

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

test('scaled rendering does not sample sensitive source pixels outside a redaction', async ({ page, open }) => {
  await open('popup.html');
  const pixels = await page.evaluate(async () => {
    const { raster } = (await import(new URL('/workers/raster.js', location.href).href)) as typeof Raster;
    const tiles = [];
    for (const [start, end] of [
      [0, 4],
      [4, 15],
    ]) {
      const canvas = new OffscreenCanvas(10, end - start);
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, 10, end - start);
      if (start === 4) {
        context.fillStyle = '#f00';
        context.fillRect(0, 1, 10, 1);
      }
      tiles.push({ start, end, sx: 0, sy: 0, sw: 10, sh: end - start, blob: await canvas.convertToBlob() });
    }
    const canvas = await raster(tiles, 10, 0, 0, 10, 15, 0.6, {
      redactions: [{ x: 0, y: 5, w: 10, h: 1 }],
    });
    const context = canvas.getContext('2d')!;
    return [[...context.getImageData(2, 2, 1, 1).data], [...context.getImageData(2, 3, 1, 1).data]];
  });
  expect(pixels[0][0]).toBe(pixels[0][1]);
  expect(pixels[0][1]).toBe(pixels[0][2]);
  expect(pixels[1]).toEqual([0, 0, 0, 255]);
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
    await page.getByLabel('Height', { exact: true }).fill('900');
    await page.getByLabel('Height', { exact: true }).press('Tab');
    await expect(page.locator('#estimate')).toContainText('800 × 900 px');
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('long');
    await expect(page.locator('#estimate')).toHaveText('1 PDF page · 800 × 900 px');
  });

  test('restores the saved crop, page selections, layout, and quality after reopening', async ({ page }) => {
    await page.goto('editor.html?id=b');
    await page.getByRole('button', { name: 'Clear all' }).click();
    await page.getByText('Crop coordinates').click();
    await page.getByLabel('Height', { exact: true }).fill('900');
    await page.getByLabel('Height', { exact: true }).press('Tab');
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
    await page.evaluate(() => {
      window.Worker = class extends Worker {
        override postMessage(message: { type: string }) {
          if (message.type === 'pdf') throw new Error('Started an extra PDF export worker.');
          super.postMessage(message);
        }
      };
    });
    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('a4');
    await expect(page.locator('#sizeStatus')).toHaveText('Sizes ready.', { timeout: 20_000 });
    await expect(page.locator('[data-size="0.82"]')).toHaveText('—');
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
          if (message.type !== 'pdf' && message.type !== 'sizes') super.postMessage(message);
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

  test('copies the cropped PNG with its redaction applied', async ({ page }) => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          async write([item]: ClipboardItem[]) {
            const activated = navigator.userActivation.isActive;
            const image = await createImageBitmap(await item.getType('image/png'));
            const canvas = new OffscreenCanvas(image.width, image.height);
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const redacted = context.getImageData(25, 25, 1, 1).data;
            const reference = context.getImageData(90, 25, 1, 1).data;
            document.body.dataset.copied = [activated, image.width, image.height, ...redacted, ...reference].join(',');
            image.close();
            await new Promise<void>(resolve => {
              window.addEventListener('test-clipboard-committed', () => resolve(), { once: true });
            });
          },
        },
      });
    });
    await page.getByRole('button', { name: 'Redact', exact: true }).click();
    const preview = (await page.locator('#preview').boundingBox())!;
    const scale = preview.width / 800;
    await page.mouse.move(preview.x + 10 * scale, preview.y + 10 * scale);
    await page.mouse.down();
    await page.mouse.move(preview.x + 70 * scale, preview.y + 55 * scale);
    await page.mouse.up();
    await page.getByText('Crop coordinates').click();
    await page.getByLabel('Height', { exact: true }).fill('160');
    await page.getByLabel('Height', { exact: true }).press('Tab');
    const copy = page.getByRole('button', { name: 'Copy PNG' });
    await copy.click();
    await expect(page.locator('body')).toHaveAttribute('data-copied', 'true,800,160,0,0,0,255,255,255,255,255');
    const cancel = page.getByRole('button', { name: 'Cancel export' });
    await expect(cancel).toBeDisabled();
    await cancel.focus();
    await expect(cancel).toBeFocused();
    await cancel.press('Enter');
    await page.evaluate(() => window.dispatchEvent(new Event('test-clipboard-committed')));
    await expect(page.locator('#status')).toHaveText('PNG copied to clipboard.');
    await expect(copy).toBeFocused();
  });

  test('saves a redaction and burns it into PNG and lossless PDF pixels', async ({ page }) => {
    const staleEditor = await page.context().newPage();
    await staleEditor.goto(page.url());
    await expect(staleEditor.locator('#preview')).toBeVisible();
    const offlineEditor = await page.context().newPage();
    await offlineEditor.addInitScript(() => {
      window.BroadcastChannel = class extends BroadcastChannel {
        constructor(name: string) {
          super(name);
          this.close();
        }
      };
    });
    await offlineEditor.goto(page.url());
    await expect(offlineEditor.locator('#preview')).toBeVisible();
    await page.bringToFront();
    await page.getByRole('button', { name: 'Redact', exact: true }).click();
    const preview = page.locator('#preview');
    const box = (await preview.boundingBox())!;
    const scale = box.width / 800;
    await page.mouse.move(box.x + 10 * scale, box.y + 10 * scale);
    await page.mouse.down();
    await page.keyboard.press('Space');
    await page.mouse.move(box.x + 75 * scale, box.y + 55 * scale, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('#redactionBoxes > *')).toHaveCount(1);
    await expect(page.getByText('Edits saved.')).toBeVisible();
    await expect(staleEditor.locator('#redactionBoxes > *')).toHaveCount(1);
    await staleEditor.getByRole('combobox', { name: 'PDF pages' }).selectOption('letter');
    await expect(staleEditor.getByText('Edits saved.')).toBeVisible();
    await staleEditor.close();
    await page.reload();
    await expect(page.locator('#redactionBoxes > *')).toHaveCount(1);
    const png = offlineEditor.waitForEvent('download');
    await offlineEditor.getByRole('button', { name: 'Download PNG' }).click();
    const pngBytes = await readFile(await (await png).path());
    await offlineEditor.close();
    const pngPixels = await page.evaluate(
      async bytes => {
        const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        image.close();
        return [25, 90].map(x => Array.from(context.getImageData(x, 25, 1, 1).data));
      },
      [...pngBytes],
    );
    expect(pngPixels).toEqual([
      [0, 0, 0, 255],
      [255, 255, 255, 255],
    ]);

    await page.getByRole('combobox', { name: 'PDF pages' }).selectOption('a4');
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    const pdfBytes = await readFile(await (await pdf).path());
    const stream = pdfBytes.indexOf('stream\n') + 'stream\n'.length;
    const header = pdfBytes.subarray(0, stream).toString();
    expect(header).toMatch(/\/Filter \/FlateDecode/);
    const length = Number(header.match(/\/Length (\d+) >>\nstream\n$/)?.[1]);
    const rgb = inflateSync(pdfBytes.subarray(stream, stream + length));
    expect([25, 90].map(x => [...rgb.subarray((800 * 25 + x) * 3, (800 * 25 + x) * 3 + 3)])).toEqual([
      [0, 0, 0],
      [255, 255, 255],
    ]);

    await page.getByRole('button', { name: 'Undo redaction' }).click();
    await expect(page.locator('#redactionBoxes > *')).toHaveCount(0);
  });

  test('selects, resizes, and removes an earlier redaction without changing later boxes', async ({ page }) => {
    await page.getByRole('button', { name: 'Redact', exact: true }).click();
    const preview = (await page.locator('#preview').boundingBox())!;
    const scale = preview.width / 800;
    for (const x of [10, 110]) {
      await page.mouse.move(preview.x + x * scale, preview.y + 10 * scale);
      await page.mouse.down();
      await page.mouse.move(preview.x + (x + 60) * scale, preview.y + 55 * scale);
      await page.mouse.up();
    }
    const boxes = page.locator('#redactionBoxes > *');
    await expect(boxes).toHaveCount(2);
    const laterBox = await boxes.nth(1).getAttribute('style');
    await page.getByText('Edit redactions', { exact: true }).click();
    const picker = page.getByRole('combobox', { name: 'Redaction', exact: true });
    await picker.selectOption({ label: 'Redaction 1' });
    const width = page.getByRole('spinbutton', { name: 'Redaction width' });
    await width.fill('96');
    await width.press('Tab');
    await expect(boxes.first()).toHaveAttribute('style', /width: 12%/);
    await expect(boxes.nth(1)).toHaveAttribute('style', laterBox!);
    await expect(page.getByText('Edits saved.')).toBeVisible();
    await page.reload();
    await expect(boxes).toHaveCount(2);
    await page.getByText('Edit redactions', { exact: true }).click();
    await picker.selectOption({ label: 'Redaction 1' });
    await expect(width).toHaveValue('96');
    await page.getByRole('button', { name: 'Remove redaction' }).click();
    await expect(boxes).toHaveCount(1);
    await expect(boxes.first()).toHaveAttribute('style', laterBox!);
    await expect(page.getByText('Edits saved.')).toBeVisible();
    await page.reload();
    await expect(boxes).toHaveCount(1);
    await expect(boxes.first()).toHaveAttribute('style', laterBox!);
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

  test('keyboard reaches the library, delete, crop, redaction, and zoom controls in order', async ({ page }) => {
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
    await expect(page.getByRole('button', { name: 'Redact', exact: true })).toBeFocused();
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
