import type { CaptureFrame } from '../types/capture.js';
import { regionSelector } from './region-selector.js';
import type { RegionSelection, RegionViewport } from './region-selector.js';
import { captureStep } from './capture-step.js';

const SELECT_TIMEOUT_MS = 5 * 60_000;

export async function captureRegion(
  tabId: number,
  documentId: string,
  token: string,
  signal: AbortSignal,
  screenshot: () => Promise<Blob>,
  onSelected: () => void,
): Promise<CaptureFrame | null> {
  type Command = Parameters<typeof regionSelector>[0];
  const execute = async (command: Command) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] },
      func: regionSelector,
      args: [command, token],
    });
    if (result?.documentId !== documentId || result.error || result.result === undefined)
      throw new Error(result?.error || 'Cannot access the original document.');
    return result.result;
  };
  let selected: Awaited<ReturnType<typeof execute>>;
  try {
    selected = await captureStep(
      () => execute('select'),
      SELECT_TIMEOUT_MS,
      'Region selection timed out. Try again.',
      signal,
    );
  } catch (error) {
    await captureStep(() => execute('cancel'), 1000, 'The region selector did not close.').catch(() => {});
    throw error;
  }
  if (!selected || !('rect' in selected)) return null;
  onSelected();

  const checkViewport = async (expected: RegionViewport) => {
    const current = await captureStep(() => execute('measure'), 5000, 'The page did not respond. Retry.', signal);
    if (
      !current ||
      !('width' in current) ||
      (Object.keys(expected) as (keyof RegionViewport)[]).some(key => current[key] !== expected[key])
    )
      throw new Error('The page moved or resized during region capture. Retry.');
  };
  // Let Chrome remove the selector from the compositor before taking the screenshot.
  await new Promise(resolve => setTimeout(resolve, 150));
  await checkViewport(selected.viewport);
  const viewportImage = await screenshot();
  await checkViewport(selected.viewport);
  return cropRegion(viewportImage, selected);
}

async function cropRegion(screenshot: Blob, { rect, viewport }: RegionSelection): Promise<CaptureFrame> {
  const bitmap = await createImageBitmap(screenshot);
  try {
    const tolerance = Math.ceil(viewport.dpr);
    if (
      Math.abs(bitmap.width - viewport.width * viewport.dpr) > tolerance ||
      Math.abs(bitmap.height - viewport.height * viewport.dpr) > tolerance
    )
      throw new Error('Chrome returned a different viewport size. Turn off device emulation or retry region capture.');
    const scale = viewport.dpr * viewport.scale;
    // Round inwards so pixels that straddle the selection boundary are excluded.
    const left = Math.max(0, Math.ceil((rect.x - viewport.offsetLeft) * scale));
    const top = Math.max(0, Math.ceil((rect.y - viewport.offsetTop) * scale));
    const right = Math.min(bitmap.width, Math.floor((rect.x + rect.w - viewport.offsetLeft) * scale));
    const bottom = Math.min(bitmap.height, Math.floor((rect.y + rect.h - viewport.offsetTop) * scale));
    const w = right - left;
    const h = bottom - top;
    if (w < 1 || h < 1) throw new Error('The selected region is too small. Drag a larger area.');
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not prepare the selected region.');
    ctx.drawImage(bitmap, left, top, w, h, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    // The persisted frame has its own pixel grid and contains no viewport pixels outside the selection.
    return { left: 0, top: 0, y: 0, w, h, innerW: w, innerH: h, totalW: w, total: h, kind: 'Region', blob };
  } finally {
    bitmap.close();
  }
}
