import type { EncodedImage, PagePlan, Quality } from '../types/export.js';
function toBlob(canvas: OffscreenCanvas, type: string, quality: number) {
  return canvas.convertToBlob({ type, quality });
}
// PDF FlateDecode expects packed RGB, without PNG headers or alpha.
async function compressRGB(canvas: OffscreenCanvas) {
  const ctx = canvas.getContext('2d'),
    w = canvas.width,
    h = canvas.height;
  if (!ctx) throw new Error('Canvas context unavailable.');
  let y = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (y >= h) {
        controller.close();
        return;
      }
      const rows = Math.min(64, h - y),
        rgba = ctx.getImageData(0, y, w, rows).data,
        rgb = new Uint8Array(w * rows * 3);
      for (let a = 0, b = 0; a < rgba.length; a += 4) {
        rgb[b++] = rgba[a];
        rgb[b++] = rgba[a + 1];
        rgb[b++] = rgba[a + 2];
      }
      y += rows;
      controller.enqueue(rgb);
    },
  });
  return new Uint8Array(await new Response(source.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}
export function pageScale(p: PagePlan) {
  return Math.min(1, 30000 / p.w, 30000 / p.height, Math.sqrt(50000000 / (p.w * p.height)));
}
export async function encodeImage(c: OffscreenCanvas, q: Quality): Promise<EncodedImage> {
  if (q === 'lossless') return { rgb: await compressRGB(c) };
  const blob = await toBlob(c, 'image/jpeg', Number(q));
  return { jpeg: new Uint8Array(await blob.arrayBuffer()) };
}
