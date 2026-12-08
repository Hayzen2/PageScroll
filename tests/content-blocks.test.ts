import test from 'node:test';
import assert from 'node:assert/strict';
import { detectContentBlocks, foregroundMask, findContentBlocks } from '../src/workers/content-blocks.js';
import { documentPlan, isRegionLayout } from '../src/shared/pagination.js';
import { documentPageState } from '../src/shared/document-pages.js';
import type { Rect } from '../src/types/capture.js';

function fixture(w: number, h: number, regions: Rect[]) {
  const mask = new Uint8Array(w * h);
  for (const r of regions) for (let y = r.y; y < r.y + r.h; y++) mask.fill(1, y * w + r.x, y * w + r.x + r.w);
  return mask;
}
test('separates two large images inside a single paper page and trims outer whitespace', () => {
  const w = 640,
    h = 720;
  const mask = fixture(w, h, [
    { x: 100, y: 80, w: 440, h: 300 },
    { x: 100, y: 386, w: 440, h: 300 },
    { x: 29, y: 0, w: 2, h },
    { x: 630, y: 0, w: 2, h },
  ]);
  // A one-row white stitching seam inside the first image must not split it.
  mask.fill(0, 220 * w + 100, 220 * w + 540);
  const blocks = detectContentBlocks(mask, w, h);
  assert.deepEqual(blocks, [
    { x: 98, y: 78, w: 444, h: 304 },
    { x: 98, y: 384, w: 444, h: 304 },
  ]);
  assert.equal(documentPlan(blocks, { x: 0, y: 0, w, h }).length, 2);
});
test('does not fabricate pages for a single continuous image or blank screenshot', () => {
  const w = 640,
    h = 1000;
  assert.equal(detectContentBlocks(fixture(w, h, [{ x: 100, y: 20, w: 440, h: 960 }]), w, h).length, 1);
  assert.deepEqual(detectContentBlocks(new Uint8Array(w * h), w, h), []);
});
test('joins a short caption with nearby image instead of silently deleting it', () => {
  const blocks = detectContentBlocks(
    fixture(640, 700, [
      { x: 110, y: 20, w: 200, h: 12 },
      { x: 100, y: 40, w: 440, h: 250 },
      { x: 100, y: 340, w: 440, h: 250 },
    ]),
    640,
    700,
  );
  assert.equal(blocks.length, 2);
  assert.ok(blocks[0].y <= 20 && blocks[0].y + blocks[0].h >= 290);
});
test('near-white viewer backgrounds are not classified as image content', () => {
  const mask = new Uint8Array(4);
  foregroundMask(
    new Uint8ClampedArray([255, 255, 255, 255, 249, 250, 254, 255, 130, 133, 140, 255, 255, 230, 250, 255]),
    mask,
  );
  assert.deepEqual([...mask], [0, 0, 1, 1]);
  assert.ok(isRegionLayout('content'));
  assert.match(
    documentPageState({ detecting: true, count: 0, overlap: 0, source: '', content: true }).message,
    /Finding content/,
  );
});
test('worker content scan uses cropped tile coordinates and reports progress', async () => {
  const drawn: number[][] = [];
  const rgba = new Uint8ClampedArray(200 * 300 * 4).fill(255);
  for (const y of [...Array.from({ length: 100 }, (_, i) => i + 20), ...Array.from({ length: 100 }, (_, i) => i + 130)])
    for (let x = 30; x < 170; x++) {
      const j = (y * 200 + x) * 4;
      rgba[j] = rgba[j + 1] = rgba[j + 2] = 100;
    }
  class FakeCanvas {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext() {
      return {
        drawImage: (_image: unknown, ...args: number[]) => drawn.push(args),
        getImageData: () => ({ data: rgba }),
      };
    }
  }
  globalThis.OffscreenCanvas = FakeCanvas as unknown as typeof OffscreenCanvas;
  globalThis.createImageBitmap = async () => ({ close() {} }) as ImageBitmap;
  const progress: number[][] = [];
  const blocks = await findContentBlocks(
    [{ start: 0, end: 400, sx: 0, sy: 0, sw: 300, sh: 400, blob: new Blob() }],
    300,
    { x: 50, y: 50, w: 200, h: 300 },
    (a, b) => progress.push([a, b]),
  );
  assert.deepEqual(drawn[0], [50, 50, 200, 300, 0, 0, 200, 300]);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].x, 78);
  assert.equal(blocks[0].y, 68);
  assert.deepEqual(progress.at(-1), [2, 2]);
});
