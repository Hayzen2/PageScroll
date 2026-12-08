import type { Rect, Tile } from '../types/capture.js';
// Suggest rectangles from visible white paper and contrasting horizontal gaps.
// This is deliberately conservative and does not claim to recover clipped edges.
export async function findEdges(
  tiles: Tile[],
  W: number,
  H: number,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<Rect[]> {
  const scale = Math.min(1, 220 / W),
    w = Math.max(1, Math.round(W * scale)),
    h = Math.round(H * scale);
  if (h > 100000 || w < 50) throw new Error('Capture is too large or narrow for edge detection. Mark pages manually.');
  const white = new Uint8Array(w * h),
    counts = new Uint16Array(h);
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i],
      start = Math.round(t.start * scale),
      end = Math.round(t.end * scale);
    if (end <= start) continue;
    const c = new OffscreenCanvas(w, end - start),
      ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas context unavailable.');
    const bmp = await createImageBitmap(t.blob);
    try {
      ctx.drawImage(bmp, t.sx, t.sy, t.sw, t.sh, 0, 0, w, end - start);
    } finally {
      bmp.close();
    }
    const data = ctx.getImageData(0, 0, w, end - start).data;
    for (let j = 0; j < (end - start) * w; j++) {
      const a = j * 4;
      if (data[a] >= 249 && data[a + 1] >= 249 && data[a + 2] >= 249) {
        white[start * w + j] = 1;
        counts[start + Math.floor(j / w)]++;
      }
    }
    c.width = c.height = 1;
    onProgress(i + 1, tiles.length + 1);
  }
  let max = 0;
  for (const n of counts) max = Math.max(max, n);
  if (max < w * 0.25) return [];
  const cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cols[x] += white[y * w + x];
  let l = 0,
    r = w;
  while (l < w && cols[l] < h * 0.25) l++;
  while (r > l && cols[r - 1] < h * 0.25) r--;
  if (r - l < w * 0.25 || l === 0 || r === w) return [];
  const band = Math.max(2, Math.round((r - l) * 0.055)),
    active = new Uint8Array(h),
    runs = [];
  for (let y = 0; y < h; y++) {
    let a = 0,
      b = 0;
    for (let j = 0; j < band; j++) {
      a += white[y * w + l + j];
      b += white[y * w + r - 1 - j];
    }
    active[y] = a + b >= band * 1.15 && a >= band * 0.35 && b >= band * 0.35 ? 1 : 0;
  }
  // Close short interruptions from text/images only, not page gaps.
  for (let y = 0; y < h;) {
    if (active[y]) {
      y++;
      continue;
    }
    const a = y;
    while (y < h && !active[y]) y++;
    if (a > 0 && y < h && y - a <= 1) active.fill(1, a, y);
  }
  for (let y = 0; y < h;) {
    if (!active[y]) {
      y++;
      continue;
    }
    const a = y;
    while (y < h && active[y]) y++;
    if (y - a >= w * 0.3) runs.push([a, y]);
  }
  const out: Rect[] = [];
  for (const [a, b] of runs) {
    const columns = new Uint32Array(w);
    for (let y = a; y < b; y++) for (let x = 0; x < w; x++) columns[x] += white[y * w + x];
    let left = 0,
      right = w;
    while (left < w && columns[left] < (b - a) * 0.35) left++;
    while (right > left && columns[right - 1] < (b - a) * 0.35) right--;
    const rw = right - left,
      rh = b - a;
    if (rw < w * 0.25 || rh / rw < 0.55 || rh / rw > 2.1 || left === 0 || right === w) continue;
    out.push({
      x: Math.round(left / scale),
      y: Math.round(a / scale),
      w: Math.min(W, Math.round(right / scale)) - Math.round(left / scale),
      h: Math.min(H, Math.round(b / scale)) - Math.round(a / scale),
    });
  }
  // Refuse suspicious partial sets rather than quietly dropping large regions.
  if (
    !out.length ||
    out.length !== runs.length ||
    out[0].y > Math.max(150, H * 0.05) ||
    H - (out.at(-1)!.y + out.at(-1)!.h) > Math.max(150, H * 0.05) ||
    out.some((p, i) => i && p.y - out[i - 1].y - out[i - 1].h > Math.max(150, p.w * 0.15))
  )
    return [];
  onProgress(tiles.length + 1, tiles.length + 1);
  return out;
}
