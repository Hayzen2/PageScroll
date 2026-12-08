import { isRegionLayout } from '../shared/pagination.js';
import type { Rect } from '../types/capture.js';
import type { ExportWorker, Layout, PagePlan, Quality, TileSource } from '../types/export.js';
import type { documentPageState } from '../shared/document-pages.js';
interface SizeContext {
  getCapture(): unknown;
  getArea(): Rect | undefined;
  getLayout(): Layout;
  getPages(): Rect[];
  getTiles(): TileSource;
  getPlan(area: Rect, layout: Layout): PagePlan[];
  getDocumentState?(): ReturnType<typeof documentPageState>;
  isBusy(): boolean;
}
import { formatSize, QUALITY_VALUES } from '../shared/format.js';
import { createExportWorker } from './worker-client.js';
import { setProgress, setStatusText } from './progress-view.js';

import { $ } from './elements.js';
import { errorMessage } from '../shared/dom.js';
const sizeLabel = (quality: Quality) => document.querySelector<HTMLElement>(`[data-size="${quality}"]`)!;
const qualityInput = (quality: Quality) =>
  document.querySelector<HTMLInputElement>(`input[name="quality"][value="${quality}"]`)!;
const showProgress = (active: boolean, value: number | null = null) => setProgress($('sizeProgress'), active, value);
const showStatus = (message: string) => setStatusText($('sizeStatus'), message);

/** Owns the debounced, cancelable PDF size estimation lifecycle. */
export function createSizeController(context: SizeContext) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    worker: ExportWorker | undefined,
    key = '',
    results: Partial<Record<Quality, number | null>> = {},
    pending = false;
  const selectedQuality = () =>
    document.querySelector<HTMLInputElement>('input[name="quality"]:checked')!.value as Quality;

  function updateSelected() {
    const bytes = results[selectedQuality()];
    const state = isRegionLayout(context.getLayout()) ? context.getDocumentState?.() : null;
    const detecting = state?.kind === 'detecting';
    const label =
      typeof bytes === 'number'
        ? formatSize(bytes)
        : bytes === null
          ? 'Unavailable'
          : detecting
            ? state?.sizeMessage || 'Finding pages…'
            : pending
              ? 'Calculating…'
              : state?.blocked
                ? 'Page selection needed'
                : '—';
    setStatusText($('selectedSize'), label);
    $('pdf').textContent = 'Download PDF';
    const area = context.getArea();
    const hasCapture = !!context.getCapture();
    const fallback = hasCapture && !!state?.blocked && !detecting;
    $('pdf').hidden = fallback;
    $('useA4').hidden = !fallback;
    $('useA4').disabled = context.isBusy() || !hasCapture;
    $('pdf').disabled =
      context.isBusy() ||
      !hasCapture ||
      bytes === null ||
      !area ||
      (isRegionLayout(context.getLayout()) && (state?.blocked || !context.getPlan(area, context.getLayout()).length));
  }

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    worker?.terminate();
    worker = undefined;
  }

  function reset(calculating: boolean, message: string) {
    results = {};
    pending = calculating;
    for (const quality of QUALITY_VALUES) {
      setStatusText(sizeLabel(quality), calculating ? '…' : '—');
      qualityInput(quality).disabled = false;
    }
    showProgress(calculating);
    showStatus(message);
    updateSelected();
  }

  function validPlan(area: Rect, layout: Layout) {
    const plan = context.getPlan(area, layout);
    if (!plan.length)
      throw new Error('No document pages overlap this crop. Mark pages, reset the crop, or choose another layout.');
    if (plan.length > 500) throw new Error('Over 500 PDF pages. Choose a wider or shorter crop.');
    return plan;
  }

  function schedule(force = false) {
    const area = context.getArea();
    if (!context.getCapture() || !area) return;
    const layout = context.getLayout();
    const state = isRegionLayout(layout) ? context.getDocumentState?.() : null;
    const nextKey = JSON.stringify([area, layout, isRegionLayout(layout) ? context.getPages() : null, state?.kind]);
    if (!force && nextKey === key) return;
    key = nextKey;
    cancel();
    if (isRegionLayout(layout) && (context.getDocumentState?.().blocked || !context.getPlan(area, layout).length)) {
      const detecting = state?.kind === 'detecting';
      reset(false, state?.sizeMessage || 'Choose page boundaries to calculate sizes.');
      if (detecting) {
        showProgress(true);
        for (const quality of QUALITY_VALUES) setStatusText(sizeLabel(quality), '…');
      }
      return;
    }
    reset(true, 'Calculating file sizes…');
    const snapshot = { ...area };
    timer = setTimeout(() => {
      try {
        const plan = validPlan(snapshot, layout);
        const current = (worker = createExportWorker());
        const finish = (message: string) => {
          if (worker !== current) return;
          cancel();
          pending = false;
          showProgress(false);
          showStatus(message);
          updateSelected();
        };
        current.onerror = event => finish(event.message || 'Size calculation failed.');
        current.onmessage = ({ data: message }) => {
          if (worker !== current) return;
          switch (message.type) {
            case 'progress':
              showProgress(true, message.done / message.total);
              showStatus(
                `Calculating · ${Math.round((100 * message.done) / message.total)}% · page ${message.page}/${message.pages}`,
              );
              break;
            case 'size':
              results[message.quality] = message.bytes;
              setStatusText(
                sizeLabel(message.quality),
                message.bytes === null ? 'Unavailable' : formatSize(message.bytes),
              );
              qualityInput(message.quality).disabled = message.bytes === null;
              updateSelected();
              break;
            case 'done':
              finish('Sizes ready.');
              break;
            case 'error':
              finish(message.message);
              break;
          }
        };
        current.postMessage({ type: 'sizes', ...context.getTiles(), plan, preferred: selectedQuality() });
      } catch (error) {
        cancel();
        pending = false;
        showProgress(false);
        showStatus(errorMessage(error));
        updateSelected();
      }
    }, 180);
  }

  return {
    get pending() {
      return pending;
    },
    selectedQuality,
    validPlan,
    updateSelected,
    schedule,
    cancel,
    updateDetectionProgress(done: number, total: number) {
      if (!isRegionLayout(context.getLayout()) || context.getDocumentState?.().kind !== 'detecting' || !(total > 0))
        return;
      showProgress(true, done / total);
      showStatus(
        `${context.getLayout() === 'content' ? 'Finding content' : 'Finding pages'} · ${Math.round((100 * done) / total)}%`,
      );
    },
    invalidate() {
      key = '';
    },
    invalidateWhileDragging() {
      if (!pending && !Object.keys(results).length) return;
      cancel();
      key = '';
      reset(false, 'Release to calculate sizes.');
    },
    clear(message: string) {
      cancel();
      key = '';
      reset(false, message);
    },
  };
}
