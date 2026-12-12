import type { ExportRequest, ExportResponse } from '../src/types/export.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { raster } from '../src/workers/raster.js';
import { encodeImage } from '../src/workers/image-encoding.js';
import { documentPlan } from '../src/shared/pagination.js';

// Minimal Canvas API double. Enforces the same first-context option rule as
// Chromium, with deterministic RGBA rows and fake compressed JPEG payloads.
// Real browser codecs and rendering are intentionally outside this unit test.
const firstContexts: CanvasRenderingContext2DSettings[] = [];
interface TestContext {
  fillRect(): void;
  drawImage(): void;
  getContextAttributes(): CanvasRenderingContext2DSettings;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
}
class TestCanvas {
  ctx?: TestContext;
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext(_type: string, options?: CanvasRenderingContext2DSettings) {
    if (!this.ctx) {
      const attributes = { ...options };
      firstContexts.push(attributes);
      this.ctx = {
        fillRect() {},
        drawImage() {},
        getContextAttributes: () => attributes,
        getImageData(_x: number, y: number, w: number, h: number) {
          assert.equal(attributes.willReadFrequently, true, 'readback must be opted in on the first context request');
          const data = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 11;
            data[i + 1] = (y + Math.floor(i / 4 / w)) % 256;
            data[i + 2] = 79;
            data[i + 3] = 255;
          }
          return { data };
        },
      };
    }
    return this.ctx;
  }
  async convertToBlob({ type, quality }: ImageEncodeOptions) {
    return new Blob([new Uint8Array(type === 'image/png' ? 121 : Math.round(1000 * (quality || 1)))], { type });
  }
}
globalThis.OffscreenCanvas = TestCanvas as unknown as typeof OffscreenCanvas;
let decodes = 0,
  closes = 0;
globalThis.createImageBitmap = async () => {
  decodes++;
  return { width: 100, height: 280, close: () => closes++ } as unknown as ImageBitmap;
};
const tiles = [{ start: 0, end: 280, sx: 0, sy: 0, sw: 100, sh: 280, blob: new Blob() }];

test('lossless repeated readback uses first-context hint and preserves RGB bytes', async () => {
  const canvas = await raster(tiles, 100, 0, 0, 100, 140, 1, { readback: true });
  const { rgb } = await encodeImage(canvas, 'lossless');
  assert.ok(rgb);
  const raw = inflateSync(rgb);
  assert.equal(raw.length, 100 * 140 * 3);
  assert.deepEqual([...raw.subarray(100 * 64 * 3, 100 * 64 * 3 + 3)], [11, 64, 79]);
  assert.deepEqual([...raw.subarray(-3)], [11, 139, 79]);
  assert.equal((canvas as unknown as TestCanvas).getContext('2d').getContextAttributes().willReadFrequently, true);
});

test('JPEG raster does not request software readback and canvas guard rejects oversized pages', async () => {
  const canvas = await raster(tiles, 100, 0, 0, 100, 100);
  assert.equal((canvas as unknown as TestCanvas).getContext('2d').getContextAttributes().willReadFrequently, false);
  await assert.rejects(raster([], 100, 0, 0, 40000, 1), /too large/);
});

test('worker returns exact PDF lengths for every quality and a PNG blob', async () => {
  const messages: ExportResponse[] = [];
  const scope: {
    postMessage(message: ExportResponse): void;
    onmessage?: (event: { data: ExportRequest }) => Promise<void>;
  } = {
    postMessage: message => {
      messages.push(message);
    },
  };
  globalThis.self = scope as unknown as typeof self;
  await import('../src/workers/export.js');
  const plan = documentPlan(
    [
      { x: 0, y: 0, w: 100, h: 140 },
      { x: 0, y: 140, w: 100, h: 140 },
    ],
    { x: 0, y: 0, w: 100, h: 280 },
  );
  const send = async (request: ExportRequest) => {
    messages.length = 0;
    assert.ok(scope.onmessage);
    await scope.onmessage({ data: request });
    assert.equal(messages.filter(m => m.type === 'error').length, 0, JSON.stringify(messages));
    return [...messages];
  };
  for (const quality of ['lossless', '0.98', '0.82', '0.65'] as const) {
    const before = decodes;
    const sizes = await send({ type: 'sizes', tiles, W: 100, plan, quality });
    assert.equal(decodes - before, 1, 'both pages share one decode');
    assert.equal(closes, decodes, 'the estimate releases its cached bitmap');
    assert.equal(sizes.filter(m => m.type === 'progress').length, 2);
    const measured = sizes.filter(m => m.type === 'size');
    assert.equal(measured.length, 1);
    const [item] = measured;
    assert.equal(item.quality, quality);
    const file = (await send({ type: 'pdf', tiles, W: 100, plan, quality })).find(m => m.type === 'file');
    assert.equal(decodes - before, 2, 'exports start with an empty cache and decode once');
    assert.equal(closes, decodes, 'the export releases its cached bitmap');
    assert.ok(file);
    assert.equal(file.blob.size, item.bytes);
    assert.ok(item.file);
    assert.deepEqual(await item.file.arrayBuffer(), await file.blob.arrayBuffer());
    assert.match(await file.blob.text(), /\/Type \/Pages \/Count 2/);
  }
  const png = (await send({ type: 'png', tiles, W: 100, area: { x: 0, y: 0, w: 100, h: 100 } })).find(
    m => m.type === 'file',
  );
  assert.ok(png);
  assert.equal(png.blob.type, 'image/png');
  const split = (await send({ type: 'png', tiles, W: 100, area: { x: 0, y: 0, w: 100, h: 40000 } })).find(
    m => m.type === 'file',
  );
  assert.ok(split);
  assert.equal(split.blob.type, 'application/zip');
  const archive = Buffer.from(await split.blob.arrayBuffer());
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  assert.equal(archive.readUInt32LE(archive.length - 22), 0x06054b50);
  assert.equal(archive.readUInt16LE(archive.length - 12), 2);
  assert.ok(archive.includes('part-001.png'));
  assert.ok(archive.includes('part-002.png'));
});
