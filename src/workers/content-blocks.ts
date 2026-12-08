import type { Rect, Tile } from '../types/capture.js';

/** Find substantial vertically stacked content, rather than outer paper edges.
 * Input is a binary foreground mask at analysis resolution. Small gaps (including
 * single-pixel stitching seams) are bridged; short text bands join nearby content.
 * This is a visual heuristic, not a semantic document or question recognizer.
 */
export function detectContentBlocks(mask: Uint8Array, width: number, height: number): Rect[] {
  if (width < 32 || height < 1 || mask.length !== width * height) return [];
  const minInk = Math.max(2, Math.ceil(width * 0.012));
  const minGap = Math.max(3, Math.round(width * 0.004));
  const minBlock = Math.max(12, Math.round(width * 0.08));
  const active = new Uint8Array(height);
  const ink = new Uint16Array(height);
  // Ignore thin viewer/paper-edge strokes and compression speckles.
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) count += mask[y * width + x];
    ink[y] = count;
    active[y] = Number(count >= minInk);
  }
  const bands: { start: number; end: number }[] = [];
  for (let y = 0; y < height;) {
    if (!active[y]) {
      y++;
      continue;
    }
    const start = y;
    while (y < height && active[y]) y++;
    const last = bands.at(-1);
    if (last && start - last.end < minGap) last.end = y;
    else bands.push({ start, end: y });
  }
  // A lone, nearly full-width thin rule at the screenshot boundary can be a
  // viewer or preview outline. It is not a separate content block.
  for (let i = bands.length - 1; i >= 0; i--) {
    const b = bands[i];
    if (b.end - b.start > 8 || (b.start > height * 0.035 && b.end < height * 0.965)) continue;
    const rows = ink.subarray(b.start, b.end);
    if (rows.some(n => n > width * 0.9) && rows.filter(n => n > width * 0.2).length <= 2 && bands.length > 1)
      bands.splice(i, 1);
  }
  // A short text line, caption or tiny fragment should not become a PDF page by
  // itself. Join it to the closest neighbouring band instead of dropping it.
  while (bands.length > 1) {
    const i = bands.findIndex(b => b.end - b.start < minBlock);
    if (i === -1) break;
    const b = bands[i],
      before = bands[i - 1],
      after = bands[i + 1];
    if (before && (!after || b.start - before.end <= after.start - b.end)) {
      before.end = b.end;
      bands.splice(i, 1);
    } else if (after) {
      after.start = b.start;
      bands.splice(i, 1);
    }
  }
  if (!bands.length || bands.length > 500) return [];
  const result: Rect[] = [];
  for (let i = 0; i < bands.length; i++) {
    const { start, end } = bands[i];
    const cols = new Uint32Array(width);
    for (let y = start; y < end; y++) {
      for (let x = 0; x < width; x++) cols[x] += mask[y * width + x];
    }
    // Locate broad content rather than isolated vertical border strokes. Keep
    // sparse adjacent text/marks by taking the envelope of supported columns.
    const minColumn = Math.max(1, Math.floor((end - start) * 0.02));
    const runs: { left: number; right: number }[] = [];
    for (let x = 0; x < width;) {
      if (cols[x] < minColumn) {
        x++;
        continue;
      }
      const left = x;
      while (x < width && cols[x] >= minColumn) x++;
      runs.push({ left, right: x });
    }
    if (!runs.length) continue;
    // A one- or two-column line far away from a broad image is typically a
    // paper outline. Don't let it widen the rectangle to the viewer boundary.
    const substantial = runs.filter(r => r.right - r.left >= Math.max(4, Math.round(width * 0.025)));
    const keep = substantial.length
      ? runs.filter(r => substantial.some(s => r.right >= s.left - width * 0.025 && r.left <= s.right + width * 0.025))
      : runs;
    const left = Math.min(...keep.map(r => r.left)),
      right = Math.max(...keep.map(r => r.right));
    // Keep a tiny margin for resampling uncertainty, without crossing the next block.
    const pad = 2;
    const y = Math.max(i ? Math.ceil((bands[i - 1].end + start) / 2) : 0, start - pad);
    const bottom = Math.min(i + 1 < bands.length ? Math.ceil((end + bands[i + 1].start) / 2) : height, end + pad);
    const x = Math.max(0, left - pad);
    result.push({ x, y, w: Math.min(width, right + pad) - x, h: bottom - y });
  }
  return result;
}

export function foregroundMask(data: Uint8ClampedArray, target: Uint8Array, offset = 0): void {
  for (let i = 0; i < data.length; i += 4) {
    const lo = Math.min(data[i], data[i + 1], data[i + 2]);
    const hi = Math.max(data[i], data[i + 1], data[i + 2]);
    // Near-white and light grey viewer backgrounds are not foreground.
    target[offset + i / 4] = Number(data[i + 3] > 20 && (lo < 235 || hi - lo > 25));
  }
}

/** Analyze only the selected crop. Export still uses original-resolution tiles. */
export async function findContentBlocks(
  tiles: Tile[],
  W: number,
  area: Rect,
  onProgress: (done: number, total: number) => void,
): Promise<Rect[]> {
  const w = Math.min(640, area.w),
    h = Math.max(1, Math.round((area.h * w) / area.w));
  if (w < 32 || h > 100000 || w * h > 64000000) throw new Error('Choose a smaller crop to detect content.');
  const mask = new Uint8Array(w * h);
  const visible = tiles.filter(t => t.start < area.y + area.h && t.end > area.y);
  for (let i = 0; i < visible.length; i++) {
    const t = visible[i],
      a = Math.max(area.y, t.start),
      b = Math.min(area.y + area.h, t.end);
    const start = Math.round(((a - area.y) * h) / area.h),
      end = Math.round(((b - area.y) * h) / area.h);
    if (end > start) {
      const canvas = new OffscreenCanvas(w, end - start);
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) throw new Error('Canvas context unavailable.');
      const bmp = await createImageBitmap(t.blob);
      try {
        const rx = t.sw / W,
          ry = t.sh / (t.end - t.start);
        ctx.drawImage(
          bmp,
          t.sx + area.x * rx,
          t.sy + (a - t.start) * ry,
          area.w * rx,
          (b - a) * ry,
          0,
          0,
          w,
          end - start,
        );
        foregroundMask(ctx.getImageData(0, 0, w, end - start).data, mask, start * w);
      } finally {
        bmp.close();
        canvas.width = canvas.height = 1;
      }
    }
    onProgress(i + 1, visible.length + 1);
  }
  const blocks = detectContentBlocks(mask, w, h).map(r => {
    const x = Math.floor((r.x * area.w) / w),
      y = Math.round((r.y * area.h) / h);
    return {
      x: area.x + x,
      y: area.y + y,
      w: Math.ceil(((r.x + r.w) * area.w) / w) - x,
      h: Math.round(((r.y + r.h) * area.h) / h) - y,
    };
  });
  onProgress(visible.length + 1, visible.length + 1);
  return blocks.filter(r => r.w > 0 && r.h > 0);
}
