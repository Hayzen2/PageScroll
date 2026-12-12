import type { Rect } from '../types/capture.js';
import type { ExportRequest, ExportResponse, PagePlan, PDFPage, Quality, TileSource } from '../types/export.js';
import { errorMessage } from '../shared/dom.js';
const scope = self as unknown as {
  postMessage(message: ExportResponse): void;
  onmessage: ((event: MessageEvent<ExportRequest>) => Promise<void>) | null;
};
import { buildImagePDF } from '../shared/pdf-writer.js';
import { ExportBitmapCache, raster } from './raster.js';
import { pageScale, encodeImage } from './image-encoding.js';
import { findContentBlocks } from './content-blocks.js';
import { findEdges } from './page-edges.js';
import { maxCanvasHeight } from '../shared/canvas-limits.js';
import { PngArchive } from './png-archive.js';
async function pdfPage(
  { tiles, W, redactions }: TileSource,
  p: PagePlan,
  quality: Quality,
  bitmaps: ExportBitmapCache,
): Promise<PDFPage> {
  const scale = pageScale(p);
  if (scale < 1 && quality === 'lossless')
    throw new Error('This page is too large for lossless export. Choose a smaller page or crop.');
  const c = await raster(tiles, W, p.x, p.y, p.w, p.height, scale, {
    readback: quality === 'lossless',
    redactions,
    bitmaps,
  });
  try {
    return { ...p, pixelW: c.width, pixelH: c.height, ...(await encodeImage(c, quality)) };
  } finally {
    c.width = c.height = 1;
  }
}
const PDF_CACHE_LIMIT = 32 * 1024 * 1024;

async function sizes(source: TileSource, plan: PagePlan[], quality: Quality, bitmaps: ExportBitmapCache) {
  if (quality === 'lossless' && plan.some(page => pageScale(page) < 1)) {
    scope.postMessage({ type: 'size', quality, bytes: null });
    scope.postMessage({ type: 'done' });
    return;
  }
  const descriptors: PDFPage<{ byteLength: number }>[] = [];
  let pages: PDFPage[] | undefined = [];
  let retainedBytes = 0;
  for (let i = 0; i < plan.length; i++) {
    const { rgb, jpeg, ...geometry } = await pdfPage(source, plan[i], quality, bitmaps);
    const lengths = { byteLength: (rgb ?? jpeg).byteLength };
    descriptors.push({ ...geometry, ...(rgb ? { rgb: lengths } : { jpeg: lengths }) });
    retainedBytes += lengths.byteLength;
    if (retainedBytes > PDF_CACHE_LIMIT) pages = undefined;
    pages?.push({ ...geometry, ...(rgb ? { rgb } : { jpeg }) });
    scope.postMessage({ type: 'progress', done: i + 1, total: plan.length, page: i + 1, pages: plan.length, quality });
  }
  const bytes = buildImagePDF(descriptors, true);
  const file = pages && bytes <= PDF_CACHE_LIMIT ? buildImagePDF(pages) : undefined;
  scope.postMessage({ type: 'size', quality, bytes, file });
  scope.postMessage({ type: 'done' });
}
async function exportPDF(source: TileSource, plan: PagePlan[], quality: Quality, bitmaps: ExportBitmapCache) {
  if (quality === 'lossless' && plan.some(page => pageScale(page) < 1))
    throw new Error('This page is too large for lossless export. Choose a smaller page or crop.');
  const pages: PDFPage[] = [];
  for (let i = 0; i < plan.length; i++) {
    scope.postMessage({ type: 'exportProgress', page: i + 1, pages: plan.length });
    pages.push(await pdfPage(source, plan[i], quality, bitmaps));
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
  const bitmaps = new ExportBitmapCache();
  try {
    const { type, tiles, W } = request;
    switch (type) {
      case 'sizes':
        await sizes(request, request.plan, request.quality, bitmaps);
        break;
      case 'pdf':
        await exportPDF(request, request.plan, request.quality, bitmaps);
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
  } finally {
    bitmaps.close();
  }
};
