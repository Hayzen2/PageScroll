import type { CaptureRecord, Tile } from '../types/capture.js';
import { recoverDocumentPages } from '../shared/document-pages.js';
import { clamp } from '../shared/format.js';

async function imageDimensions(blob: Blob) {
  // Capture frames are PNG; the IHDR gives their dimensions without decoding the pixels.
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (
    header.byteLength === 24 &&
    header.getUint32(0) === 0x89504e47 &&
    header.getUint32(4) === 0x0d0a1a0a &&
    header.getUint32(12) === 0x49484452
  ) {
    const width = header.getUint32(16);
    const height = header.getUint32(20);
    if (width && height) return { width, height };
  }
  const legacy = await createImageBitmap(blob);
  try {
    return { width: legacy.width, height: legacy.height };
  } finally {
    legacy.close();
  }
}

type PreviewTile = { image: HTMLImageElement; blob: Blob; screen: number };

function watchPreviewTiles(
  container: HTMLElement,
  previews: Map<HTMLElement, PreviewTile>,
  onImageError: (screen: number) => void,
) {
  function unload(image: HTMLImageElement) {
    const url = image.getAttribute('src');
    if (!url) return;
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
  const observer = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        const preview = previews.get(entry.target as HTMLElement);
        if (!preview) continue;
        if (entry.isIntersecting) {
          if (!preview.image.hidden && !preview.image.hasAttribute('src'))
            preview.image.src = URL.createObjectURL(preview.blob);
        } else unload(preview.image);
      }
    },
    { root: container.closest('#workspace'), rootMargin: '400px 0px' },
  );
  for (const [item, { image, screen }] of previews) {
    image.addEventListener('error', () => {
      if (!image.hasAttribute('src')) return;
      unload(image);
      image.hidden = true;
      item.classList.add('bg-danger-soft');
      onImageError(screen);
    });
    observer.observe(item);
  }
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    observer.disconnect();
    for (const { image } of previews.values()) unload(image);
  });
}

export async function buildPreview(
  record: CaptureRecord,
  container: HTMLElement,
  onProgress: (done: number, total: number) => void = () => {},
  onImageError: (screen: number) => void = () => {},
) {
  let scaleX = 0,
    scaleY = 0,
    lastEnd = 0,
    W = 0,
    H = 0;
  const tiles: Tile[] = [];
  const previews = new Map<HTMLElement, PreviewTile>();
  const fragment = document.createDocumentFragment();
  // Convert frame coordinates to a single native-pixel coordinate system. Preview and exports use the same tile boundaries.
  for (const [index, frame] of record.frames.entries()) {
    onProgress(index + 1, record.frames.length);
    const { width, height } = await imageDimensions(frame.blob);
    if (!scaleX) {
      scaleX = width / frame.innerW;
      scaleY = height / frame.innerH;
      W = Math.max(1, Math.round(record.width * scaleX));
      H = Math.max(1, Math.round(record.height * scaleY));
    }
    const start = Math.max(lastEnd, Math.round(frame.y * scaleY));
    const end = Math.min(H, Math.round((frame.y + frame.h) * scaleY));
    if (end > start) {
      const sx = Math.round((frame.left || 0) * scaleX),
        sy = Math.round((frame.top || 0) * scaleY) + Math.max(0, start - Math.round(frame.y * scaleY)),
        sw = Math.min(width - sx, Math.round(frame.w * scaleX)),
        sh = Math.min(height - sy, end - start);
      if (sw <= 0 || sh <= 0) continue;
      const t = { start, end, sx, sy, sw, sh, blob: frame.blob };
      tiles.push(t);
      lastEnd = end;
      const wrapper = document.createElement('div');
      wrapper.className = 'absolute w-full overflow-hidden';
      wrapper.style.top = (100 * start) / H + '%';
      wrapper.style.height = (100 * (end - start)) / H + '%';
      // The wrapper clips the source frame to the same pixels the export worker draws.
      const image = document.createElement('img');
      image.alt = '';
      image.className = 'absolute max-w-none';
      image.decoding = 'async';
      image.style.left = (-100 * sx) / sw + '%';
      image.style.top = (-100 * sy) / sh + '%';
      image.style.width = (100 * width) / sw + '%';
      image.style.height = (100 * height) / sh + '%';
      wrapper.append(image);
      fragment.append(wrapper);
      previews.set(wrapper, { image, blob: frame.blob, screen: index + 1 });
    }
  }
  if (!tiles.length) throw new Error('No usable screenshot tiles.');
  container.append(fragment);
  watchPreviewTiles(container, previews, onImageError);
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
