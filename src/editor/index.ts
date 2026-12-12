import type {
  CaptureEdits,
  CaptureRecord,
  Rect,
  PageSource,
  Redaction,
  RedactionChange,
  Tile,
} from '../types/capture.js';
import type { ExportProgress, ExportWorker, Layout, PagePlan, RegionLayout } from '../types/export.js';
import { documentPageState } from '../shared/document-pages.js';
import { captureWarning } from '../shared/capture-warning.js';
import { createSizeController } from './size-controller.js';
import { setStatusText } from './progress-view.js';
import { getCapture, deleteCapture, saveCaptureEdits } from '../shared/storage.js';
import { notifyRedactionsChanged, subscribeRedactionsChanged } from '../shared/capture-events.js';
import { pdfPlan, documentPlan, isRegionLayout } from '../shared/pagination.js';
import { clamp, displayTitle } from '../shared/format.js';
import { createExportWorker, requestFile } from './worker-client.js';
import { buildPreview } from './preview.js';
import { deleteWithConfirmation } from '../shared/delete-action.js';
import { confirmDialog } from '../shared/confirm-dialog.js';
import { $ } from './elements.js';
import { errorMessage } from '../shared/dom.js';
import { maxCanvasHeight } from '../shared/canvas-limits.js';
const params = new URLSearchParams(location.search);
const controls = [
  'cropMode',
  'reset',
  'redactMode',
  'png',
  'pdf',
  'x',
  'y',
  'w',
  'h',
  'delete',
  'zoom',
  'layout',
  'qualityOptions',
] as const;
type Point = { x: number; y: number };
interface Drag {
  pointerId: number;
  tool: 'crop' | 'page' | 'redact';
  start: Point;
  cx: number;
  cy: number;
  previous: Rect;
}
let docRects: Rect[] = [],
  pageSource: PageSource = '',
  marking = false;
let activeRegionLayout: RegionLayout = 'document';
const regionCache: CaptureEdits['regions'] = {
  document: { rects: [], source: '' },
  content: { rects: [], source: '' },
};
let edgeWorker: ExportWorker | null = null,
  edgeTimer: ReturnType<typeof setTimeout> | undefined;
let record: CaptureRecord | null | undefined,
  tiles: Tile[] = [],
  W = 0,
  H = 0;
let area: Rect,
  mode = false,
  redacting = false,
  redactions: Redaction[] = [],
  drag: Drag | null = null,
  busy = false,
  autoFrame = 0;
let pendingEdit = Promise.resolve();
let editRevision = 0;
let redactionSaveFailed = false;
let exportController: AbortController | undefined;
const redactionInputs = { x: 'redactionX', y: 'redactionY', w: 'redactionW', h: 'redactionH' } as const;
const coordinateKeys = ['x', 'y', 'w', 'h'] as const;
function sameRedactions(first: Redaction[], second: Redaction[]) {
  return (
    first.length === second.length &&
    first.every((box, i) => box.id === second[i].id && coordinateKeys.every(key => box[key] === second[i][key]))
  );
}
function applySavedRedactions(saved: Redaction[]) {
  if (sameRedactions(saved, redactions)) return;
  redactions = saved;
  refreshRedactions();
}
async function loadSavedRedactions(id: string) {
  const current = await getCapture(id);
  if (!current) throw new Error('This capture was deleted.');
  return current.edits?.redactions ?? [];
}
async function syncRedactions(id: string) {
  const revision = editRevision;
  await pendingEdit;
  const saved = await loadSavedRedactions(id);
  if (!redactionSaveFailed && revision === editRevision) applySavedRedactions(saved);
}
function saveEdits(change?: RedactionChange) {
  if (!record || !area) return;
  const id = record.id;
  const revision = ++editRevision;
  const edits = structuredClone({
    crop: area,
    layout: $('layout').value as Layout,
    quality: selectedQuality(),
    regions: { ...regionCache, [activeRegionLayout]: { rects: docRects, source: pageSource } },
  });
  $('editsStatus').textContent = 'Saving edits…';
  pendingEdit = pendingEdit.then(async () => {
    if (revision !== editRevision && !change) return;
    try {
      const saved = await saveCaptureEdits(id, edits, change);
      if (saved && change) notifyRedactionsChanged(id);
      if (revision !== editRevision) return;
      if (saved && !redactionSaveFailed) applySavedRedactions(saved);
      $('editsStatus').textContent = !saved
        ? 'Capture was deleted.'
        : redactionSaveFailed
          ? 'Could not save all redactions.'
          : 'Edits saved.';
    } catch {
      if (change) redactionSaveFailed = true;
      if (revision === editRevision) $('editsStatus').textContent = 'Could not save edits.';
    }
  });
}
function status(text: string, error = false) {
  setStatusText($('status'), text);
  $('status').classList.toggle('text-danger', error);
}
function enable() {
  for (const id of controls) $(id).disabled = busy || !record;
  $('undoRedaction').disabled = busy || !record || !redactions.length;
  $('redactionFields').disabled = busy || !record;
  updateCopyButton();
  for (const id of ['findPages', 'markPage'] as const)
    $(id).disabled = busy || !record || (id === 'findPages' && !!edgeWorker);
  for (const id of ['undoPage', 'clearPages'] as const) $(id).disabled = busy || !record || !docRects.length;
  updatePageStatus();
  updateSelected();
}
function getPlan(a: Rect, layout: Layout): PagePlan[] {
  return isRegionLayout(layout)
    ? documentPlan(layout === activeRegionLayout ? docRects : regionCache[layout].rects, a)
    : pdfPlan(a.w, a.h, layout).map(p => ({ ...p, x: a.x, y: a.y + p.start, w: a.w }));
}
function boundedRect({ x, y, w, h }: Rect): Rect {
  x = clamp(Math.round(x), 0, W - 1);
  y = clamp(Math.round(y), 0, H - 1);
  return { x, y, w: clamp(Math.round(w), 1, W - x), h: clamp(Math.round(h), 1, H - y) };
}
function updateCopyButton() {
  const supported = typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function';
  const fits = area && area.h <= maxCanvasHeight(area.w);
  const button = $('copyPng');
  button.disabled = busy || !record || !fits || !supported;
  button.title = !supported
    ? 'Image clipboard is unavailable'
    : area && !fits
      ? 'Choose a crop that fits a single PNG to copy it'
      : 'Copy cropped PNG to clipboard';
}
function cropSet(x: number, y: number, w: number, h: number) {
  area = boundedRect({ x, y, w, h });
  ({ x, y } = area);
  const pngLimit = maxCanvasHeight(area.w);
  const split = pngLimit > 0 && area.h > pngLimit;
  $('png').textContent = split ? 'Download split PNGs' : 'Download PNG';
  $('png').title = split ? 'Numbered PNG images in a ZIP file' : 'Cropped area at full resolution';
  updateCopyButton();
  for (const k of ['x', 'y', 'w', 'h'] as const) $(k).value = String(area[k]);
  const s = $('selection');
  s.style.left = (100 * x) / W + '%';
  s.style.top = (100 * y) / H + '%';
  s.style.width = (100 * area.w) / W + '%';
  s.style.height = (100 * area.h) / H + '%';
  s.hidden = !mode && x === 0 && y === 0 && area.w === W && area.h === H;
  $('selectionSize').textContent = `${area.w.toLocaleString()} × ${area.h.toLocaleString()}`;
  const p = getPlan(area, $('layout').value as Layout);
  setStatusText(
    $('estimate'),
    `${p.length ? `${p.length} PDF page${p.length === 1 ? '' : 's'} · ` : ''}${area.w.toLocaleString()} × ${area.h.toLocaleString()} px`,
  );
  updatePageStatus();
  if (drag) {
    sizeController.invalidateWhileDragging();
    updateSelected();
  } else scheduleSizes();
}
function updateDragMode() {
  const selecting = mode || marking || redacting;
  $('preview').classList.toggle('cursor-crosshair', selecting);
  $('preview').classList.toggle('touch-none', selecting);
}
function setMode(on: boolean) {
  mode = on;
  updateDragMode();
  $('cropMode').setAttribute('aria-pressed', String(on));
  cropSet(area.x, area.y, area.w, area.h);
  status(on ? 'Drag over the screenshot to choose a crop.' : 'Ready to download.');
}
function setRedacting(on: boolean) {
  if (on) {
    setMarking(false);
    if (mode) setMode(false);
    if (edgeWorker) {
      stopEdges();
      scheduleSizes();
    }
  }
  redacting = on;
  $('redactMode').setAttribute('aria-pressed', String(on));
  updateDragMode();
}
function selectedRedaction() {
  return redactions.find(box => box.id === $('redactionPicker').value);
}
let newRedactionId: string | undefined;
function renderRedactions() {
  const picker = $('redactionPicker');
  const selected = redactions.find(box => box.id === (newRedactionId ?? picker.value)) ?? redactions[0];
  newRedactionId = undefined;
  picker.replaceChildren(...redactions.map((box, i) => new Option(`Redaction ${i + 1}`, box.id)));
  $('redactionEmpty').hidden = !!selected;
  $('redactionFields').hidden = !selected;
  if (selected) {
    picker.value = selected.id;
    for (const key of coordinateKeys) $(redactionInputs[key]).value = String(selected[key]);
  }
  const boxes = redactions.map(box => {
    const el = document.createElement('div');
    el.className = 'absolute bg-black';
    if ($('redactionPanel').open && selected?.id === box.id)
      el.classList.add('outline-2', 'outline-offset-2', 'outline-mark');
    Object.assign(el.style, {
      left: (100 * box.x) / W + '%',
      top: (100 * box.y) / H + '%',
      width: (100 * box.w) / W + '%',
      height: (100 * box.h) / H + '%',
    });
    return el;
  });
  $('redactionBoxes').replaceChildren(...boxes);
  $('undoRedaction').disabled = busy || !boxes.length;
}
function refreshRedactions() {
  renderRedactions();
  sizeController.invalidate();
  scheduleSizes();
}
/** Errors a reload can't fix (bad link, deleted capture) hide "Try again". */
let retryable = true;
async function init() {
  retryable = !params.has('error');
  if (params.has('error'))
    throw new Error(
      params.get('error') +
        '\n\nTry again on an ordinary website. Chrome internal pages and the Web Store restrict script injection.',
    );
  record = await getCapture(params.get('id'));
  retryable = !!record;
  if (!record)
    throw new Error('Capture not found. It may have been deleted. Click the extension icon to make a new capture.');
  $('title').textContent = displayTitle(record.title);
  $('title').title = displayTitle(record.title);
  $('meta').textContent = record.url;
  $('meta').title = record.url;
  document.title = displayTitle(record.title) + ' — PageScroll';
  const notice = captureWarning(record.warning);
  if (notice) {
    $('warningText').textContent = notice;
    $('warning').hidden = false;
  }
  let partialPages;
  const failedScreens = new Set<number>();
  ({ tiles, W, H, docRects, partialPages } = await buildPreview(
    record,
    $('tiles'),
    (done, total) => status(`Preparing preview · ${done} of ${total} ${total === 1 ? 'screen' : 'screens'}`),
    screen => {
      failedScreens.add(screen);
      const screens = [...failedScreens].sort((a, b) => a - b).join(', ');
      $('previewError').textContent =
        `${failedScreens.size === 1 ? 'Screen' : 'Screens'} ${screens} could not be displayed.`;
      $('previewError').hidden = false;
    },
  ));
  if (docRects.length) {
    pageSource = partialPages ? 'Partial' : 'Detected';
    $('layout').value = 'document';
  } else if ((record.kind || '').includes('Google Docs') || /docs\.google\.com\/document/.test(record.url || ''))
    $('layout').value = 'document';
  const edits = record.edits;
  if (edits) {
    redactions = edits.redactions ?? [];
    Object.assign(regionCache, edits.regions);
    activeRegionLayout = isRegionLayout(edits.layout) ? edits.layout : 'document';
    ({ rects: docRects, source: pageSource } = regionCache[activeRegionLayout]);
    $('layout').value = edits.layout;
    const quality = document.querySelector<HTMLInputElement>(`input[name="quality"][value="${edits.quality}"]`);
    if (quality) quality.checked = true;
  }
  updatePageTools();
  renderRedactions();
  $('preview').style.aspectRatio = `${W} / ${H}`;
  applyZoom();
  setStatusText(
    $('dimensions'),
    `${W.toLocaleString()} × ${H.toLocaleString()} px · ${tiles.length} screen${tiles.length === 1 ? '' : 's'} · ${record.kind || 'Web page'}`,
  );
  $('loading').hidden = true;
  $('preview').hidden = false;
  const crop = edits?.crop ?? { x: 0, y: 0, w: W, h: H };
  cropSet(crop.x, crop.y, crop.w, crop.h);
  const id = record.id;
  const refreshMasks = () => void syncRedactions(id).catch(() => {});
  const unsubscribe = subscribeRedactionsChanged(id, refreshMasks);
  window.addEventListener('pagehide', unsubscribe, { once: true });
  refreshMasks();
  enable();
  status('Ready to crop or download.');
  if (isRegionLayout($('layout').value) && !docRects.length && pageSource !== 'Manual') findPages();
}
function applyZoom() {
  if (!W) return;
  const z = $('zoom').value,
    preview = $('preview');
  if (z === 'fit') {
    preview.style.width = '100%';
    preview.style.maxWidth = W + 'px';
  } else {
    preview.style.width = Math.round((W * Number(z)) / (window.devicePixelRatio || 1)) + 'px';
    preview.style.maxWidth = 'none';
  }
}
$('zoom').onchange = applyZoom;
window.addEventListener('resize', applyZoom);
function point(cx: number, cy: number) {
  const r = $('preview').getBoundingClientRect();
  return {
    x: clamp(Math.round(((cx - r.left) * W) / r.width), 0, W),
    y: clamp(Math.round(((cy - r.top) * H) / r.height), 0, H),
  };
}
function dragRect() {
  const p = point(drag!.cx, drag!.cy),
    a = drag!.start;
  return {
    x: Math.min(a.x, p.x),
    y: Math.min(a.y, p.y),
    w: Math.max(1, Math.abs(a.x - p.x)),
    h: Math.max(1, Math.abs(a.y - p.y)),
  };
}
function updateDrag() {
  if (!drag) return;
  const r = dragRect();
  if (drag.tool !== 'crop') {
    const el = $('selection');
    Object.assign(el.style, {
      left: (100 * r.x) / W + '%',
      top: (100 * r.y) / H + '%',
      width: (100 * r.w) / W + '%',
      height: (100 * r.h) / H + '%',
    });
    $('selectionSize').textContent = `${r.w.toLocaleString()} × ${r.h.toLocaleString()}`;
    el.hidden = false;
  } else cropSet(r.x, r.y, r.w, r.h);
}
function autoScroll() {
  if (!drag) return;
  const r = $('workspace').getBoundingClientRect();
  let dy = 0;
  if (drag.cy < r.top + 50) dy = -Math.min(50, r.top + 50 - drag.cy);
  if (drag.cy > r.bottom - 50) dy = Math.min(50, drag.cy - r.bottom + 50);
  if (dy) {
    $('workspace').scrollTop += dy;
    updateDrag();
  }
  autoFrame = requestAnimationFrame(autoScroll);
}
$('preview').addEventListener('pointerdown', e => {
  if ((!mode && !marking && !redacting) || busy || drag || e.button !== 0) return;
  e.preventDefault();
  drag = {
    pointerId: e.pointerId,
    tool: redacting ? 'redact' : marking ? 'page' : 'crop',
    start: point(e.clientX, e.clientY),
    cx: e.clientX,
    cy: e.clientY,
    previous: { ...area },
  };
  $('preview').setPointerCapture(e.pointerId);
  autoFrame = requestAnimationFrame(autoScroll);
});
$('preview').addEventListener('pointermove', e => {
  if (drag?.pointerId === e.pointerId) {
    drag.cx = e.clientX;
    drag.cy = e.clientY;
    updateDrag();
  }
});
function finishDrag(e: PointerEvent) {
  if (drag?.pointerId !== e.pointerId) return;
  const d = drag;
  drag.cx = e.clientX;
  drag.cy = e.clientY;
  updateDrag();
  const r = dragRect();
  drag = null;
  cancelAnimationFrame(autoFrame);
  const start = pointToScreen(d.start);
  const moved = Math.abs(e.clientX - start.x) >= 3 || Math.abs(e.clientY - start.y) >= 3;
  if (d.tool === 'redact') {
    cropSet(d.previous.x, d.previous.y, d.previous.w, d.previous.h);
    if (e.type !== 'pointercancel' && moved) {
      const box = { ...r, id: crypto.randomUUID() };
      redactions.push(box);
      newRedactionId = box.id;
      refreshRedactions();
      saveEdits({ add: box });
      status('Redaction added. Drag to add another, or select Redact to finish.');
    }
    return;
  }
  if (d.tool === 'page') {
    if (e.type !== 'pointercancel' && r.w >= 20 && r.h >= 20) {
      if (docRects.some(p => r.y < p.y + p.h && r.y + r.h > p.y)) {
        status('Pages must not overlap vertically. Remove or clear existing pages first.', true);
      } else {
        docRects.push(r);
        docRects.sort((a, b) => a.y - b.y);
        pageSource = 'Manual';
        status('Page added. Drag to add another or select Done.');
        saveEdits();
      }
    }
    pagesChanged();
    return;
  }
  if (e.type === 'pointercancel' || !moved) cropSet(d.previous.x, d.previous.y, d.previous.w, d.previous.h);
  else saveEdits();
}
function pointToScreen(p: Point) {
  const r = $('preview').getBoundingClientRect();
  return { x: r.left + (p.x / W) * r.width, y: r.top + (p.y / H) * r.height };
}
$('preview').addEventListener('pointerup', e => {
  finishDrag(e);
  scheduleSizes();
});
$('preview').addEventListener('pointercancel', e => {
  finishDrag(e);
  scheduleSizes();
});
$('cropMode').onclick = () => {
  setMarking(false);
  setRedacting(false);
  setMode(!mode);
};
$('reset').onclick = () => {
  setMarking(false);
  setRedacting(false);
  cropSet(0, 0, W, H);
  setMode(false);
  saveEdits();
};
$('redactMode').onclick = () => {
  if (drag) return;
  setRedacting(!redacting);
  status(redacting ? 'Drag over sensitive details to add a black box.' : 'Redaction selection finished.');
};
function removeRedaction(box: Redaction) {
  redactions = redactions.filter(item => item.id !== box.id);
  refreshRedactions();
  saveEdits({ remove: box.id });
  status('Redaction removed.');
}
$('undoRedaction').onclick = () => {
  const box = redactions.at(-1);
  if (!box) return;
  removeRedaction(box);
  if ($('undoRedaction').disabled) $('redactMode').focus();
};
$('removeRedaction').onclick = () => {
  const box = selectedRedaction();
  if (!box) return;
  removeRedaction(box);
  if (redactions.length) $('redactionPicker').focus();
  else $('redactionPanel').querySelector('summary')?.focus();
};
$('redactionPicker').onchange = renderRedactions;
$('redactionPanel').ontoggle = renderRedactions;
for (const key of coordinateKeys) {
  const input = $(redactionInputs[key]);
  input.onchange = () => {
    const box = selectedRedaction();
    if (!box) return;
    if (!Number.isFinite(input.valueAsNumber)) {
      input.value = String(box[key]);
      return;
    }
    const update = { ...boundedRect({ ...box, [key]: input.valueAsNumber }), id: box.id };
    redactions = redactions.map(item => (item.id === box.id ? update : item));
    refreshRedactions();
    saveEdits({ update });
    status('Redaction updated.');
  };
}
for (const k of ['x', 'y', 'w', 'h'] as const)
  $(k).addEventListener('change', () => {
    const v = { ...area };
    const val = Number($(k).value);
    if (Number.isFinite(val) && $(k).value !== '') v[k] = val;
    cropSet(v.x, v.y, v.w, v.h);
    saveEdits();
  });
function updatePageTools() {
  const doc = isRegionLayout($('layout').value);
  $('pageTools').hidden = !doc;
  $('pageOutlines').hidden = !doc;
  $('pageOutlines').replaceChildren();
  for (const [i, p] of docRects.entries()) {
    const el = document.createElement('div');
    el.className =
      'absolute pointer-events-none outline-2 outline-dashed -outline-offset-1 outline-guide before:content-[attr(data-page)] before:absolute before:top-0 before:left-0 before:min-w-6 before:bg-guide before:px-1.5 before:text-center before:text-sm before:font-semibold before:text-on-guide before:tabular-nums';
    el.dataset.page = String(i + 1);
    Object.assign(el.style, {
      left: (100 * p.x) / W + '%',
      top: (100 * p.y) / H + '%',
      width: (100 * p.w) / W + '%',
      height: (100 * p.h) / H + '%',
    });
    $('pageOutlines').append(el);
  }
  updatePageStatus();
  $('undoPage').disabled = !docRects.length || busy;
  $('clearPages').disabled = !docRects.length || busy;
}
function getDocumentState() {
  return documentPageState({
    detecting: !!edgeWorker,
    count: docRects.length,
    overlap: area ? getPlan(area, activeRegionLayout).length : docRects.length,
    source: pageSource,
    content: activeRegionLayout === 'content',
  });
}
function updatePageStatus() {
  const doc = isRegionLayout($('layout').value);
  const state = getDocumentState();
  setStatusText(
    $('pageInfo'),
    doc
      ? marking
        ? `${docRects.length} ${docRects.length === 1 ? 'page' : 'pages'} · Drag to add`
        : state.message
      : '',
  );
  $('findPages').title =
    activeRegionLayout === 'content' ? 'Find separate images or content blocks' : 'Find original paper boundaries';
}
function stopEdges() {
  clearTimeout(edgeTimer);
  if (edgeWorker) {
    edgeWorker.terminate();
    edgeWorker = null;
  }
  $('findPages').disabled = busy || !record;
  $('findPages').setAttribute('aria-busy', 'false');
  $('findPages').title =
    activeRegionLayout === 'content' ? 'Find separate images or content blocks' : 'Find original paper boundaries';
  updatePageStatus();
}
function setMarking(on: boolean) {
  const canceledDetection = on && !!edgeWorker;
  if (on) {
    setRedacting(false);
    stopEdges();
    if (mode) setMode(false);
  }
  marking = on;
  if (!on && !mode && area && area.x === 0 && area.y === 0 && area.w === W && area.h === H)
    $('selection').hidden = true;
  updateDragMode();
  $('markPage').setAttribute('aria-pressed', String(on));
  updatePageTools();
  if (canceledDetection && area) scheduleSizes();
}
function pagesChanged() {
  updatePageTools();
  if (area) {
    sizeController.invalidate();
    cropSet(area.x, area.y, area.w, area.h);
  }
}
function findPages(save = false) {
  if (!record || busy) return;
  setMarking(false);
  stopEdges();
  let worker: ExportWorker;
  try {
    worker = edgeWorker = createExportWorker();
  } catch {
    pagesChanged();
    return;
  }
  $('findPages').disabled = true;
  $('findPages').setAttribute('aria-busy', 'true');
  updatePageStatus();
  sizeController.invalidate();
  scheduleSizes();
  const finish = (rects: Rect[] = []) => {
    if (edgeWorker !== worker) return;
    stopEdges();
    if (rects.length) {
      docRects = rects;
      pageSource = 'Suggested';
      if (save) saveEdits();
    }
    pagesChanged();
    status(
      rects.length
        ? 'Review the page outlines.'
        : docRects.length
          ? 'Existing page outlines kept.'
          : activeRegionLayout === 'content'
            ? 'No distinct content found. Crop or add manually.'
            : 'No page edges found.',
    );
  };
  edgeTimer = setTimeout(() => finish(), 60000);
  worker.onmessage = ({ data: m }) => {
    if (edgeWorker !== worker) return;
    if (m.type === 'edgeProgress') {
      sizeController.updateDetectionProgress(m.done, m.total);
    } else if (m.type === 'edges') finish(m.rects);
    else if (m.type === 'error') finish();
  };
  worker.onerror = () => finish();
  try {
    worker.postMessage(
      activeRegionLayout === 'content'
        ? { type: 'content', tiles, W, area: { ...area } }
        : { type: 'edges', tiles, W, H },
    );
  } catch {
    finish();
  }
}
$('useA4').onclick = () => {
  $('layout').value = 'a4';
  $('layout').dispatchEvent(new Event('change'));
};
$('markPage').onclick = () => {
  setMarking(!marking);
  status(marking ? 'Drag around each page in the preview. Select Done when finished.' : 'Page selection finished.');
};
$('undoPage').onclick = () => {
  stopEdges();
  docRects.pop();
  pageSource = 'Manual';
  pagesChanged();
  saveEdits();
};
$('clearPages').onclick = () => {
  stopEdges();
  docRects = [];
  pageSource = 'Manual';
  pagesChanged();
  saveEdits();
};
$('findPages').onclick = () => findPages(true);
$('layout').onchange = () => {
  stopEdges();
  setMarking(false);
  const next = $('layout').value;
  if (isRegionLayout(next) && next !== activeRegionLayout) {
    regionCache[activeRegionLayout] = { rects: docRects, source: pageSource };
    activeRegionLayout = next;
    ({ rects: docRects, source: pageSource } = regionCache[next]);
  }
  pagesChanged();
  saveEdits();
  if (isRegionLayout(next) && !docRects.length && pageSource !== 'Manual') findPages();
};
const sizeController = createSizeController({
  getCapture: () => record,
  getArea: () => area,
  getLayout: () => $('layout').value as Layout,
  getPages: () => docRects,
  getTiles: () => ({ tiles, W, redactions }),
  getPlan,
  getDocumentState,
  isBusy: () => busy || !!drag,
});
const { selectedQuality, validPlan } = sizeController;
function updateSelected() {
  sizeController.updateSelected();
}
function scheduleSizes(force = false) {
  sizeController.schedule(force);
}
function cancelSizes() {
  sizeController.cancel();
}
$('qualityOptions').addEventListener('change', () => {
  updateSelected();
  scheduleSizes();
  saveEdits();
});
// Characters that are invalid in file names, including control characters (matched on purpose).
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME = /[<>:"/\\|?*\x00-\x1f]/g;
function filename(ext: string) {
  return (
    (displayTitle(record?.title)
      .replace(UNSAFE_FILENAME, '_')
      .replace(/[. ]+$/, '')
      .trim()
      .slice(0, 100) || 'page-capture') +
    '.' +
    ext
  );
}
function download(blob: Blob, ext: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = filename(ext);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function renderExport(id: string, type: 'png' | 'pdf', area: Rect, signal: AbortSignal) {
  await pendingEdit;
  signal.throwIfAborted();
  if (redactionSaveFailed) throw new Error('Some redactions could not be saved. Reopen the capture and review them.');
  const masks = await loadSavedRedactions(id);
  signal.throwIfAborted();
  applySavedRedactions(masks);
  const label = type.toUpperCase();
  status(`Preparing ${label}…`);
  const source = { tiles, W, redactions: masks };
  const progress = (m: ExportProgress) =>
    status(`Preparing ${label} ${type === 'pdf' ? 'page' : 'part'} ${m.page} of ${m.pages}…`);
  let file: Blob;
  if (type === 'pdf') {
    const plan = validPlan(area, $('layout').value as Layout);
    const quality = selectedQuality();
    file =
      sizeController.cachedPDF(plan, masks, quality) ??
      (await requestFile({ ...source, type, plan, quality }, progress, signal));
  } else {
    file = await requestFile({ ...source, type, area }, progress, signal);
  }
  const latest = await loadSavedRedactions(id);
  signal.throwIfAborted();
  if (!sameRedactions(masks, latest)) {
    applySavedRedactions(latest);
    throw new Error('Redactions changed during export. Review them and try again.');
  }
  return file;
}
async function writeClipboardPNG(image: Promise<Blob>) {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
}
async function exportFile(action: 'png' | 'pdf' | 'copyPng') {
  if (busy || !record || drag || (action === 'copyPng' && $('copyPng').disabled)) return;
  setMarking(false);
  setRedacting(false);
  const recalculate = sizeController.pending;
  const resumeEdges = !!edgeWorker;
  cancelSizes();
  busy = true;
  const controller = new AbortController();
  exportController = controller;
  $('cancelExport').hidden = false;
  enable();
  stopEdges();
  try {
    const type = action === 'pdf' ? 'pdf' : 'png';
    const file = renderExport(record.id, type, { ...area }, controller.signal);
    if (action === 'copyPng') {
      const image = file.then(blob => {
        controller.signal.throwIfAborted();
        $('cancelExport').setAttribute('aria-disabled', 'true');
        return blob;
      });
      // Start the clipboard write in the click handler while user activation is available.
      await Promise.all([image, writeClipboardPNG(image)]);
      status('PNG copied to clipboard.');
    } else {
      const blob = await file;
      controller.signal.throwIfAborted();
      const split = blob.type === 'application/zip';
      download(blob, split ? 'zip' : type);
      status(`${split ? 'Split PNG' : type.toUpperCase()} download requested.`);
    }
  } catch (e) {
    if (controller.signal.aborted) status('Export canceled.');
    else status(action === 'copyPng' ? `Could not copy PNG. ${errorMessage(e)}` : errorMessage(e), true);
  } finally {
    const restoreFocus = document.activeElement === $('cancelExport');
    controller.abort();
    exportController = undefined;
    $('cancelExport').hidden = true;
    $('cancelExport').removeAttribute('aria-disabled');
    busy = false;
    enable();
    if (restoreFocus) $(action).focus();
    if (resumeEdges && isRegionLayout($('layout').value)) findPages();
    else scheduleSizes(recalculate);
  }
}
$('png').onclick = () => exportFile('png');
$('pdf').onclick = () => exportFile('pdf');
$('copyPng').onclick = () => exportFile('copyPng');
$('cancelExport').onclick = () => {
  if ($('cancelExport').getAttribute('aria-disabled') !== 'true') exportController?.abort();
};
$('delete').onclick = async () => {
  if (!record || busy || drag) return;
  const id = record.id;
  // Captured when deletion starts (the dialog is async), so a failure can restore both.
  let recalculate = false,
    resumeEdges = false;
  await deleteWithConfirmation({
    message: 'It will be removed from the library. Downloaded PDF and PNG files stay where they are.',
    confirmDelete: message => confirmDialog({ title: 'Delete this capture?', message, confirmLabel: 'Delete capture' }),
    remove: () => deleteCapture(id),
    onStart: () => {
      recalculate = sizeController.pending;
      resumeEdges = !!edgeWorker;
      busy = true;
      enable();
      cancelSizes();
      stopEdges();
      status('Deleting capture…');
    },
    onSuccess: () => {
      record = null;
      tiles = [];
      sizeController.clear('Capture deleted.');
      $('tiles').replaceChildren();
      location.replace('library.html?deleted=1');
    },
    onError: error => {
      busy = false;
      enable();
      if (resumeEdges && isRegionLayout($('layout').value)) findPages();
      else if (recalculate) scheduleSizes(true);
      status(errorMessage(error), true);
    },
  });
};
$('retry').onclick = () => location.reload();
init().catch(e => {
  $('title').textContent = 'Capture unavailable';
  $('meta').textContent = '';
  $('loading').hidden = true;
  $('preview').hidden = true;
  $('message').hidden = false;
  $('messageText').textContent = errorMessage(e);
  $('retry').hidden = !retryable;
  setStatusText($('dimensions'), '—');
  record = null;
  enable();
  status('Could not open capture.', true);
});
