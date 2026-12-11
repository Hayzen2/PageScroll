import type { Tile } from '../types/capture.js';
import { maxCanvasHeight } from '../shared/canvas-limits.js';
export async function raster(
  tiles: Tile[],
  W: number,
  x: number,
  y: number,
  w: number,
  h: number,
  scale = 1,
  { readback = false } = {},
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
    const bmp = await createImageBitmap(t.blob);
    try {
      const ratioX = t.sw / W,
        ratioY = t.sh / (t.end - t.start);
      ctx.drawImage(
        bmp,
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
      bmp.close();
    }
  }
  return c;
}
