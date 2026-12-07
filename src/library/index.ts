import type { CaptureSummary } from '../types/capture.js';
import { listCaptures, deleteCapture, clearCaptures } from '../shared/storage.js';
import { formatSize as size, displayTitle, searchKey } from '../shared/format.js';
import { deleteWithConfirmation } from '../shared/delete-action.js';
import { $ } from './elements.js';
import { errorMessage } from '../shared/dom.js';
import { subscribeCaptureSaved } from '../shared/capture-events.js';
let items: CaptureSummary[] = [], urls: string[] = [], refreshVersion = 0;
const date = (n: number) => new Date(n).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const x = document.createElement(tag);
  if (cls)
    x.className = cls;
  if (text != null)
    x.textContent = text;
  return x;
};
function note(text = '') {
  $('status').textContent = text;
  $('status').hidden = !text;
}
function release() {
  for (const u of urls)
    URL.revokeObjectURL(u);
  urls = [];
}
function render() {
  release();
  $('items').replaceChildren();
  const term = searchKey($('search').value.trim());
  const filtered = items.filter(r => searchKey(`${r.title} ${r.url}`).includes(term));
  const cmp: Record<string, (a: CaptureSummary, b: CaptureSummary) => number> = { new: (a, b) => b.created - a.created, old: (a, b) => a.created - b.created, large: (a, b) => b.bytes - a.bytes, title: (a, b) => displayTitle(a.title).localeCompare(displayTitle(b.title)) };
  filtered.sort(cmp[$('sort').value]);
  $('summary').textContent = `${items.length} ${items.length === 1 ? 'capture' : 'captures'} · ${size(items.reduce((a, b) => a + b.bytes, 0))} of screenshots`;
  $('clear').disabled = !items.length;
  $('empty').hidden = filtered.length > 0;
  $('empty').querySelector('h2')!.textContent = items.length ? 'No matching captures' : 'No captures yet';
  $('empty').querySelector('p')!.textContent = items.length ? 'Try a different search.' : 'Your saved screenshots will appear here.';
  for (const r of filtered) {
    const name = displayTitle(r.title);
    const row = el('article', 'grid grid-cols-[80px_minmax(0,1fr)] items-start gap-x-3 gap-y-3 border-b border-line py-5 sm:grid-cols-[132px_minmax(0,1fr)] sm:gap-x-5 lg:grid-cols-[132px_minmax(0,1fr)_auto] lg:items-center');
    const href = 'editor.html?id=' + encodeURIComponent(r.id);
    const thumb = el('a', 'relative block h-[76px] w-full overflow-hidden rounded-lg border border-control bg-panel sm:h-[96px] [&>img]:size-full [&>img]:object-cover [&>img]:object-top');
    thumb.href = href;
    thumb.setAttribute('aria-label', `Open ${name}`);
    if (r.preview) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = URL.createObjectURL(r.preview);
      urls.push(img.src);
      thumb.append(img);
    }
    const info = el('div', 'min-w-0');
    const title = el('a', 'block min-h-11 wrap-anywhere font-sans text-lg leading-relaxed font-semibold hover:text-accent hover:underline underline-offset-4 sm:text-xl', name);
    title.href = href;
    title.title = name;
    title.dir = 'auto';
    const url = el('div', 'mt-1 truncate text-sm text-muted', r.url);
    url.title = r.url;
    const metadata = el('div', 'mt-1 flex flex-wrap gap-x-2 gap-y-1 text-sm text-muted');
    metadata.append(el('span', '', date(r.created)), el('span', '', `${r.screenCount} ${r.screenCount === 1 ? 'screen' : 'screens'}`));
    if (r.warning) metadata.append(el('span', 'font-medium text-accent', 'Review capture'));
    info.append(title, url, metadata);
    const details = el('div', 'col-span-2 flex flex-wrap items-center justify-between gap-3 lg:col-span-1 lg:justify-end');
    const stats = el('div', 'text-sm text-muted tabular-nums');
    stats.append(el('strong', 'block text-base font-semibold text-ink', size(r.bytes)), el('span', '', 'Stored images'));
    const actions = el('div', 'flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1');
    const open = el('a', 'control control-primary', 'Open');
    open.href = href;
    const del = el('button', 'control control-danger');
    del.type = 'button';
    del.setAttribute('aria-label', `Delete ${name}`);
    del.textContent = 'Delete';
    del.onclick = () => deleteWithConfirmation({
      message: `Delete “${name}”? Downloaded files will remain.`,
      remove: async () => { await deleteCapture(r.id); await refresh(); },
      onStart: () => { del.disabled = true; },
      onSuccess: () => note('Capture deleted.'),
      onError: error => { note(errorMessage(error)); del.disabled = false; },
    });
    actions.append(open, del);
    details.append(stats, actions);
    row.append(thumb, info, details);
    $('items').append(row);
  }
}
async function refresh() {
  const v = ++refreshVersion;
  try {
    const data = await listCaptures();
    if (v !== refreshVersion)
      return;
    items = data;
    render();
  }
  catch (e) {
    if (v === refreshVersion)
      note(errorMessage(e));
  }
}
$('search').addEventListener('input', render);
$('sort').onchange = render;
$('clear').onclick = () => deleteWithConfirmation({
  message: `Delete all ${items.length} saved captures? This cannot be undone. Downloaded files will remain.`,
  remove: async () => { await clearCaptures(); await refresh(); },
  onStart: () => { $('clear').disabled = true; },
  onSuccess: () => note('All captures deleted.'),
  onError: error => { note(errorMessage(error)); $('clear').disabled = !items.length; },
});
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden)
    refresh();
});
const unsubscribe = subscribeCaptureSaved(refresh);
window.addEventListener('pagehide', () => { release(); unsubscribe(); });
if (new URLSearchParams(location.search).get('deleted') === '1') {
  note('Capture deleted.');
  history.replaceState(null, '', 'library.html');
}
refresh();
