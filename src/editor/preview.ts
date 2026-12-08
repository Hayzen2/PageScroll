import type { CaptureRecord, Tile } from '../types/capture.js';
import { recoverDocumentPages } from '../shared/document-pages.js';
import { clamp } from '../shared/format.js';
export async function buildPreview(
  record: CaptureRecord,
  container: HTMLElement,
  onProgress: (done: number, total: number) => void = () => {},
) {
  let scaleX = 0,
    scaleY = 0,
    lastEnd = 0,
    W = 0,
    H = 0;
  const tiles: Tile[] = [];
  // Convert frame coordinates to a single native-pixel coordinate system. Preview and exports use the same tile boundaries.
  for (const [index, frame] of record.frames.entries()) {
    onProgress(index + 1, record.frames.length);
    const bmp = await createImageBitmap(frame.blob);
    if (!scaleX) {
      scaleX = bmp.width / frame.innerW;
      scaleY = bmp.height / frame.innerH;
      W = Math.max(1, Math.round(record.width * scaleX));
      H = Math.max(1, Math.round(record.height * scaleY));
    }
    const start = Math.max(lastEnd, Math.round(frame.y * scaleY));
    const end = Math.min(H, Math.round((frame.y + frame.h) * scaleY));
    if (end > start) {
      const sx = Math.round((frame.left || 0) * scaleX),
        sy = Math.round((frame.top || 0) * scaleY) + Math.max(0, start - Math.round(frame.y * scaleY)),
        sw = Math.min(bmp.width - sx, Math.round(frame.w * scaleX)),
        sh = Math.min(bmp.height - sy, end - start);
      if (sh <= 0) {
        bmp.close();
        continue;
      }
      const t = { start, end, sx, sy, sw, sh, blob: frame.blob };
      tiles.push(t);
      lastEnd = end;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = end - start;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('Canvas context unavailable.');
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const previewBlob = await new Promise<Blob>((resolve, reject) =>
        c.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Preview image encoding failed.'))), 'image/png'),
      );
      const img = document.createElement('img');
      img.alt = '';
      img.style.top = (100 * start) / H + '%';
      img.style.height = (100 * (end - start)) / H + '%';
      const url = URL.createObjectURL(previewBlob);
      img.onload = img.onerror = () => URL.revokeObjectURL(url);
      img.src = url;
      container.append(img);
      c.width = c.height = 1;
    }
    bmp.close();
  }
  if (!tiles.length) throw new Error('No usable screenshot tiles.');
  const recovered = recoverDocumentPages(record);
  const docRects = recovered.pages
    .map(p => {
      const x = clamp(Math.round(p.x * scaleX), 0, W),
        y = clamp(Math.round(p.y * scaleY), 0, H);
      return {
        x,
        y,
        w: clamp(Math.round((p.x + p.w) * scaleX), x, W) - x,
        h: clamp(Math.round((p.y + p.h) * scaleY), y, H) - y,
      };
    })
    .filter(p => p.w > 0 && p.h > 0);
  return { tiles, W, H, docRects, partialPages: recovered.partial };
}
