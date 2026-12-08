import type { Rect } from '../types/capture.js';
import type { BandPlan, Layout, PagePlan, RegionLayout } from '../types/export.js';
export function isRegionLayout(layout: string): layout is RegionLayout {
  return layout === 'document' || layout === 'content';
}
// PDF page geometry, in points; input rectangles are native screenshot pixels.
export function pdfPlan(w: number, h: number, layout: Exclude<Layout, RegionLayout>): BandPlan[] {
  if (layout === 'long') {
    const scale = Math.min(0.75, 14400 / Math.max(w, h));
    return [
      { start: 0, height: h, pageW: w * scale, pageH: h * scale, drawW: w * scale, drawH: h * scale, left: 0, top: 0 },
    ];
  }
  const pageW = layout === 'letter' ? 612 : 595.28,
    pageH = layout === 'letter' ? 792 : 841.89,
    margin = 18;
  const drawW = pageW - margin * 2,
    scale = drawW / w,
    perPage = Math.max(1, Math.floor((pageH - margin * 2) / scale));
  const out = [];
  for (let start = 0; start < h; start += perPage) {
    const height = Math.min(perPage, h - start);
    out.push({ start, height, pageW, pageH, drawW, drawH: height * scale, left: margin, top: margin });
  }
  return out;
}
// Intersect the user's crop with each source page. Keep its original aspect
// ratio, without adding artificial A4 margins or cutting at arbitrary heights.
export function documentPlan(rects: Rect[], area: Rect): PagePlan[] {
  const out = [];
  for (const r of rects) {
    const x = Math.max(r.x, area.x),
      y = Math.max(r.y, area.y),
      right = Math.min(r.x + r.w, area.x + area.w),
      bottom = Math.min(r.y + r.h, area.y + area.h);
    const w = right - x,
      h = bottom - y;
    if (w < 1 || h < 1) continue;
    // Match the source proportions; absolute paper size is inferred, not known.
    const portrait = r.h >= r.w,
      baseWidth = portrait ? 595.28 : 841.89;
    const scale = Math.min(baseWidth / r.w, 14400 / Math.max(w, h));
    out.push({
      x,
      y,
      w,
      height: h,
      pageW: w * scale,
      pageH: h * scale,
      drawW: w * scale,
      drawH: h * scale,
      left: 0,
      top: 0,
    });
  }
  return out;
}
