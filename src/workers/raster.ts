import type { Rect, Tile } from '../types/capture.js';
import { maxCanvasHeight } from '../shared/canvas-limits.js';

/** Adjacent export pages often share the preceding page's final screenshot. */
export class ExportBitmapCache {
  private last?: { blob: Blob; bitmap: ImageBitmap };

  async decode(blob: Blob): Promise<ImageBitmap> {
    if (this.last?.blob === blob) return this.last.bitmap;
    this.close();
    const bitmap = await createImageBitmap(blob);
    if (bitmap.width * bitmap.height * 4 <= 32 * 1024 * 1024) this.last = { blob, bitmap };
    return bitmap;
  }

  release(bitmap: ImageBitmap) {
    if (this.last?.bitmap !== bitmap) bitmap.close();
  }

  close() {
    this.last?.bitmap.close();
    this.last = undefined;
  }
}

function maskSource(
  bitmap: ImageBitmap,
  tile: Tile,
  ratioX: number,
  ratioY: number,
  redactions: readonly Rect[],
): OffscreenCanvas | undefined {
  let canvas: OffscreenCanvas | undefined;
  let context: OffscreenCanvasRenderingContext2D | undefined;
  // Use the whole bitmap's coordinates so filtering at a crop or tile edge
  // cannot sample an unmasked source pixel just outside the painted segment.
  for (const box of redactions) {
    const left = Math.max(0, Math.floor(tile.sx + box.x * ratioX)),
      top = Math.max(0, Math.floor(tile.sy + (box.y - tile.start) * ratioY)),
      right = Math.min(bitmap.width, Math.ceil(tile.sx + (box.x + box.w) * ratioX)),
      bottom = Math.min(bitmap.height, Math.ceil(tile.sy + (box.y + box.h - tile.start) * ratioY));
    if (right <= left || bottom <= top) continue;
    if (!context) {
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      context = canvas.getContext('2d') ?? undefined;
      if (!context) throw new Error('Redaction canvas context unavailable.');
      context.drawImage(bitmap, 0, 0);
      context.fillStyle = '#000';
    }
    context.fillRect(left, top, right - left, bottom - top);
  }
  return canvas;
}

export async function raster(
  tiles: Tile[],
  W: number,
  x: number,
  y: number,
  w: number,
  h: number,
  scale = 1,
  {
    readback = false,
    redactions = [],
    bitmaps,
  }: { readback?: boolean; redactions?: readonly Rect[]; bitmaps?: ExportBitmapCache } = {},
) {
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  if (height > maxCanvasHeight(width))
    throw new Error('This image is too large for one canvas. Choose a smaller crop or multipage PDF.');
  const c = new OffscreenCanvas(width, height);
  // Lossless PDF reads 64-row bands; opt in before the context is created.
  const ctx = c.getContext('2d', { alpha: false, willReadFrequently: readback });
  if (!ctx) throw new Error('Canvas context unavailable.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  const dy = c.height / h;
  for (const t of tiles) {
    const a = Math.max(y, t.start),
      b = Math.min(y + h, t.end);
    if (b <= a) continue;
    const bmp = await (bitmaps?.decode(t.blob) ?? createImageBitmap(t.blob));
    let masked: OffscreenCanvas | undefined;
    try {
      const ratioX = t.sw / W,
        ratioY = t.sh / (t.end - t.start);
      if (redactions.length) masked = maskSource(bmp, t, ratioX, ratioY, redactions);
      ctx.drawImage(
        masked ?? bmp,
        t.sx + x * ratioX,
        t.sy + (a - t.start) * ratioY,
        w * ratioX,
        (b - a) * ratioY,
        0,
        Math.round((a - y) * dy),
        c.width,
        Math.round((b - y) * dy) - Math.round((a - y) * dy),
      );
    } finally {
      if (masked) masked.width = masked.height = 1;
      if (bitmaps) bitmaps.release(bmp);
      else bmp.close();
    }
  }
  const dx = c.width / w;
  ctx.fillStyle = '#000';
  for (const box of redactions) {
    const left = Math.max(x, box.x),
      top = Math.max(y, box.y),
      right = Math.min(x + w, box.x + box.w),
      bottom = Math.min(y + h, box.y + box.h);
    if (right <= left || bottom <= top) continue;
    // Round outward so a scaled export cannot reveal pixels at an edge.
    const l = Math.floor((left - x) * dx),
      t = Math.floor((top - y) * dy);
    ctx.fillRect(l, t, Math.ceil((right - x) * dx) - l, Math.ceil((bottom - y) * dy) - t);
  }
  return c;
}
