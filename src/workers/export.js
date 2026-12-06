import { buildImagePDF } from '../shared/pdf-writer.js';
import { QUALITY_VALUES } from '../shared/format.js';
import { raster } from './raster.js';
import { pageScale, encodeImage } from './image-encoding.js';
import { findEdges } from './page-edges.js';
async function sizes(tiles, W, plan, preferred) {
  const first = QUALITY_VALUES.includes(preferred) ? preferred : "lossless";
  const order = [first, ...QUALITY_VALUES.filter(q => q !== first)], descriptors = Object.fromEntries(order.map(q => [q, []]));
  const total = plan.length * order.length;
  let done = 0;
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i], scale = pageScale(p), c = await raster(tiles, W, p.x, p.y, p.w, p.height, scale, { readback: scale === 1 });
    try {
      for (const q of order) {
        if (q === 'lossless' && scale < 1)
          descriptors[q] = null;
        if (descriptors[q] !== null) {
          const img = await encodeImage(c, q), type = q === 'lossless' ? 'rgb' : 'jpeg';
          descriptors[q].push({ ...p, pixelW: c.width, pixelH: c.height, [type]: { byteLength: img[type].byteLength } });
        }
        done++;
        self.postMessage({ type: 'progress', done, total, page: i + 1, pages: plan.length, quality: q });
        if (i === plan.length - 1)
          self.postMessage({ type: 'size', quality: q, bytes: descriptors[q] === null ? null : buildImagePDF(descriptors[q], true) });
      }
    }
    finally {
      c.width = c.height = 1;
    }
  }
  self.postMessage({ type: 'done' });
}
async function exportPDF(tiles, W, plan, quality) {
  const pages = [];
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i], scale = pageScale(p);
    if (scale < 1 && quality === 'lossless')
      throw new Error('This page is too large for lossless export. Choose a smaller page or crop.');
    self.postMessage({ type: 'exportProgress', page: i + 1, pages: plan.length });
    const c = await raster(tiles, W, p.x, p.y, p.w, p.height, scale, { readback: quality === 'lossless' });
    try {
      pages.push({ ...p, pixelW: c.width, pixelH: c.height, ...await encodeImage(c, quality) });
    }
    finally {
      c.width = c.height = 1;
    }
  }
  self.postMessage({ type: 'file', blob: buildImagePDF(pages) });
}
self.onmessage = async ({ data: request }) => {
  try {
    const { type, tiles, W, H, plan, quality, preferred, area } = request;
    switch (type) {
      case 'sizes':
        await sizes(tiles, W, plan, preferred);
        break;
      case 'pdf':
        await exportPDF(tiles, W, plan, quality);
        break;
      case 'edges':
        self.postMessage({ type: 'edges', rects: await findEdges(tiles, W, H, (done, total) => self.postMessage({ type: 'edgeProgress', done, total })) });
        break;
      case 'png': {
        const canvas = await raster(tiles, W, area.x, area.y, area.w, area.h);
        try {
          self.postMessage({ type: 'file', blob: await canvas.convertToBlob({ type: 'image/png' }) });
        }
        finally {
          canvas.width = canvas.height = 1;
        }
        break;
      }
      default: throw new Error('Unknown export request.');
    }
  }
  catch (error) {
    self.postMessage({ type: 'error', message: error.message || String(error) });
  }
};
