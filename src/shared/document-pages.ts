import type { PageMetadata, PageSource, Rect } from '../types/capture.js';
/** Recover original page geometry from older captures, including stopped jobs.
 * Accept only a coherent run across the captured height; never invent a page.
 * Coordinates are CSS pixels until the preview converts them to native pixels.
 */
export function recoverDocumentPages(record: PageMetadata): { pages: Rect[]; partial: boolean } {
  const { width, height } = record;
  if (!(width > 0 && height > 0)) return { pages: [], partial: false };
  const candidates = [...(record.docPages || []), ...(record.frames || []).flatMap(frame => frame.docPages || [])]
    .filter(p => (['x', 'y', 'w', 'h'] as const).every(k => Number.isFinite(p[k])) && p.w > 0 && p.h > 0)
    .sort((a, b) => a.y - b.y);
  const unique: Rect[] = [];
  for (const page of candidates) {
    if (!unique.some(p => Math.abs(p.y - page.y) < 4)) unique.push(page);
  }
  const visible = unique.filter(p => p.y < height && p.y + p.h > 0);
  if (!visible.length) return { pages: [], partial: false };
  const gap = 120; // allow viewer padding and ordinary inter-page gaps
  if (
    visible[0].y > gap ||
    height - (visible.at(-1)!.y + visible.at(-1)!.h) > gap ||
    visible.some(
      (p, i) => i && (p.y - visible[i - 1].y - visible[i - 1].h > gap || p.y < visible[i - 1].y + visible[i - 1].h - 2),
    )
  ) {
    return { pages: [], partial: false };
  }
  let partial = false;
  const pages: Rect[] = [];
  for (const p of visible) {
    const x = Math.max(0, p.x),
      y = Math.max(0, p.y, pages.at(-1) ? pages.at(-1)!.y + pages.at(-1)!.h : 0);
    const right = Math.min(width, p.x + p.w),
      bottom = Math.min(height, p.y + p.h);
    if (right <= x || bottom <= y) return { pages: [], partial: false };
    if (x - p.x > 1 || y - p.y > 1 || p.x + p.w - right > 1 || p.y + p.h - bottom > 1) partial = true;
    pages.push({ x, y, w: right - x, h: bottom - y });
  }
  return { pages, partial };
}

/** Shared editor state: distinguish missing geometry from running detection. */
export function documentPageState({
  detecting,
  count,
  overlap,
  source,
  content = false,
}: {
  content?: boolean;
  detecting: boolean;
  count: number;
  overlap: number;
  source: PageSource;
}) {
  if (content && detecting)
    return { kind: 'detecting', message: 'Finding content…', sizeMessage: 'Finding content…', blocked: true };
  if (content && !count)
    return {
      kind: 'missing',
      message: 'No blocks found. Crop or add manually.',
      sizeMessage: 'Add a block to calculate sizes.',
      blocked: true,
    };
  if (detecting) return { kind: 'detecting', message: 'Finding pages…', sizeMessage: 'Finding pages…', blocked: true };
  if (!count)
    return {
      kind: 'missing',
      message: 'No pages found. Add pages manually.',
      sizeMessage: 'Add a page to calculate sizes.',
      blocked: true,
    };
  if (!overlap)
    return {
      kind: 'outside-crop',
      message: 'No pages inside this crop.',
      sizeMessage: 'Reset crop or add a page.',
      blocked: true,
    };
  return {
    kind: 'ready',
    message: `${count} ${content ? (count === 1 ? 'block' : 'blocks') : count === 1 ? 'page' : 'pages'} · ${source === 'Partial' ? 'visible portions only' : source === 'Suggested' ? 'review outlines' : content ? 'ready to export' : 'paper boundaries'}`,
    sizeMessage: '',
    blocked: false,
  };
}
