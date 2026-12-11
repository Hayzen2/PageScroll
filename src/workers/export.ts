import type { Rect } from '../types/capture.js';
import type { ExportRequest, ExportResponse, PagePlan, PDFPage, Quality, TileSource } from '../types/export.js';
import { errorMessage } from '../shared/dom.js';
const scope = self as unknown as {
  postMessage(message: ExportResponse): void;
  onmessage: ((event: MessageEvent<ExportRequest>) => Promise<void>) | null;
};
import { buildImagePDF } from '../shared/pdf-writer.js';
import { QUALITY_VALUES } from '../shared/format.js';
import { raster } from './raster.js';
import { pageScale, encodeImage } from './image-encoding.js';
import { findContentBlocks } from './content-blocks.js';
import { findEdges } from './page-edges.js';
import { maxCanvasHeight } from '../shared/canvas-limits.js';
import { PngArchive } from './png-archive.js';
async function sizes({ tiles, W, redactions }: TileSource, plan: PagePlan[], preferred: Quality) {
  const first = QUALITY_VALUES.includes(preferred) ? preferred : 'lossless';
  const order = [first, ...QUALITY_VALUES.filter(q => q !== first)],
    descriptors: Record<Quality, PDFPage<{ byteLength: number }>[] | null> = {
      lossless: [],
      '0.98': [],
      '0.82': [],
      '0.65': [],
    };
  const total = plan.length * order.length;
  let done = 0;
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i],
      scale = pageScale(p),
      c = await raster(tiles, W, p.x, p.y, p.w, p.height, scale, { readback: scale === 1, redactions });
    try {
      for (const q of order) {
        if (q === 'lossless' && scale < 1) descriptors[q] = null;
        if (descriptors[q] !== null) {
          const img = await encodeImage(c, q);
          const image = img.rgb
            ? { rgb: { byteLength: img.rgb.byteLength } }
            : { jpeg: { byteLength: img.jpeg.byteLength } };
          descriptors[q]!.push({ ...p, pixelW: c.width, pixelH: c.height, ...image });
        }
        done++;
        scope.postMessage({ type: 'progress', done, total, page: i + 1, pages: plan.length, quality: q });
        if (i === plan.length - 1)
          scope.postMessage({
            type: 'size',
            quality: q,
            bytes: descriptors[q] === null ? null : buildImagePDF(descriptors[q]!, true),
          });
      }
    } finally {
      c.width = c.height = 1;
    }
  }
  scope.postMessage({ type: 'done' });
}
async function exportPDF({ tiles, W, redactions }: TileSource, plan: PagePlan[], quality: Quality) {
  const pages: PDFPage[] = [];
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i],
      scale = pageScale(p);
    if (scale < 1 && quality === 'lossless')
      throw new Error('This page is too large for lossless export. Choose a smaller page or crop.');
    scope.postMessage({ type: 'exportProgress', page: i + 1, pages: plan.length });
    const c = await raster(tiles, W, p.x, p.y, p.w, p.height, scale, { readback: quality === 'lossless', redactions });
    try {
      pages.push({ ...p, pixelW: c.width, pixelH: c.height, ...(await encodeImage(c, quality)) });
    } finally {
      c.width = c.height = 1;
    }
  }
  scope.postMessage({ type: 'file', blob: buildImagePDF(pages) });
}
async function exportPNG({ tiles, W, redactions }: TileSource, area: Rect): Promise<Blob> {
  const partHeight = maxCanvasHeight(area.w);
  if (!partHeight) throw new Error('This image is too wide for PNG. Choose a narrower crop or export as PDF.');
  const parts = Math.ceil(area.h / partHeight);
  const archive = parts > 1 ? new PngArchive() : null;
  for (let part = 0; part < parts; part++) {
    const offset = part * partHeight;
    if (archive) scope.postMessage({ type: 'exportProgress', page: part + 1, pages: parts });
    const canvas = await raster(tiles, W, area.x, area.y + offset, area.w, Math.min(partHeight, area.h - offset), 1, {
      redactions,
    });
    try {
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      if (!archive) return blob;
      await archive.add(blob);
    } finally {
      canvas.width = canvas.height = 1;
    }
  }
  if (!archive) throw new Error('The crop has no pixels to export.');
  return archive.finish();
}
scope.onmessage = async ({ data: request }) => {
  try {
    const { type, tiles, W } = request;
    switch (type) {
      case 'sizes':
        await sizes(request, request.plan, request.preferred);
        break;
      case 'pdf':
        await exportPDF(request, request.plan, request.quality);
        break;
      case 'edges':
        scope.postMessage({
          type: 'edges',
          rects: await findEdges(tiles, W, request.H, (done, total) =>
            scope.postMessage({ type: 'edgeProgress', done, total }),
          ),
        });
        break;
      case 'content':
        scope.postMessage({
          type: 'edges',
          rects: await findContentBlocks(tiles, W, request.area, (done, total) =>
            scope.postMessage({ type: 'edgeProgress', done, total }),
          ),
        });
        break;
      case 'png':
        scope.postMessage({ type: 'file', blob: await exportPNG(request, request.area) });
        break;
      default:
        throw new Error('Unknown export request.');
    }
  } catch (error) {
    scope.postMessage({ type: 'error', message: errorMessage(error) });
  }
};
