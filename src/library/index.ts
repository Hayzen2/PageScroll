import type { CaptureSummary } from '../types/capture.js';
import {
  listCaptures,
  getCaptureThumbnail,
  deleteCapture,
  deleteCaptures,
  restoreCaptures,
  snapshotCaptures,
} from '../shared/storage.js';
import { formatSize as size, displayTitle, searchKey } from '../shared/format.js';
import { deleteWithConfirmation } from '../shared/delete-action.js';
import { confirmDialog } from '../shared/confirm-dialog.js';
import { captureWarning } from '../shared/capture-warning.js';
import { $ } from './elements.js';
import { errorMessage } from '../shared/dom.js';
import { notifyCaptureSaved, subscribeCaptureSaved } from '../shared/capture-events.js';
import { BACKUP_EXTENSION, decodeLibraryBackup, encodeLibraryBackup } from '../shared/library-backup.js';

const PAGE_SIZE = 24;
let items: CaptureSummary[] = [],
  page = 0,
  loaded = false,
  refreshVersion = 0,
  noteTimer: ReturnType<typeof setTimeout> | undefined;
let backupBusy = false;
/** Keep cards that stay on the current page so reordering can reuse thumbnails. */
interface Card {
  node: HTMLElement;
  thumbnail?: HTMLAnchorElement;
  url: string;
  key: string;
}
const cards = new Map<string, Card>();
const thumbnailRequests = new WeakMap<Element, () => Promise<void>>();
let thumbnailQueue = Promise.resolve();
const thumbnails = new IntersectionObserver(
  entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      thumbnails.unobserve(target);
      const load = thumbnailRequests.get(target);
      if (load) thumbnailQueue = thumbnailQueue.then(load).catch(() => {});
    }
  },
  { rootMargin: '250px' },
);
const date = (n: number) => new Date(n).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const x = document.createElement(tag);
  if (cls) x.className = cls;
  if (text != null) x.textContent = text;
  return x;
};
const svg = (paths: string, cls = 'icon') => {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('class', cls);
  icon.innerHTML = paths;
  return icon;
};
const TRASH = '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5m4-5.5v5.5"/>';
const ALERT = '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.5M12 17.5v.01"/>';
function host(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' ? 'Local file' : u.host;
  } catch {
    return url;
  }
}
/** After a deletion removes the focused control, keep keyboard users in the list's context. */
function restoreFocus() {
  if (!$('search').disabled) $('search').focus();
  else $('emptyTitle').focus();
}
/** Transient confirmations clear themselves; the slot keeps its height either way. */
function note(text = '', sticky = false) {
  clearTimeout(noteTimer);
  $('status').textContent = text;
  $('status').title = text;
  if (text && !sticky) noteTimer = setTimeout(() => note(), 6000);
}
function dropCard(id: string) {
  const card = cards.get(id);
  if (!card) return;
  if (card.thumbnail) thumbnails.unobserve(card.thumbnail);
  if (card.url) URL.revokeObjectURL(card.url);
  card.node.remove();
  cards.delete(id);
}
function buildCard(r: CaptureSummary, key: string) {
  const name = displayTitle(r.title),
    href = 'editor.html?id=' + encodeURIComponent(r.id);
  const node = el('article', 'min-w-0 transition-opacity aria-busy:opacity-50 motion-reduce:transition-none');
  node.setAttribute('aria-label', name);
  const thumb = el(
    'a',
    'block aspect-[16/10] overflow-hidden rounded-[var(--radius-media)] bg-sunken ring-1 ring-line transition-shadow duration-150 hover:ring-2 hover:ring-mark motion-reduce:transition-none',
  );
  thumb.href = href;
  thumb.tabIndex = -1;
  thumb.setAttribute('aria-hidden', 'true');
  const card: Card = { node, url: '', key };
  const thumbnailKey = r.thumbnailKey;
  if (thumbnailKey) {
    const image = el('img', 'size-full object-cover object-top');
    image.alt = '';
    image.decoding = 'async';
    image.width = 480;
    image.height = 300;
    image.hidden = true;
    card.thumbnail = thumb;
    thumb.append(image);
    thumbnailRequests.set(thumb, async () => {
      if (cards.get(r.id) !== card) return;
      const blob = await getCaptureThumbnail(r.id, thumbnailKey);
      if (!blob || cards.get(r.id) !== card) return;
      image.src = card.url = URL.createObjectURL(blob);
      image.hidden = false;
    });
    thumbnails.observe(thumb);
  }
  const body = el('div', 'mt-2.5 flex items-start gap-1');
  const text = el('div', 'min-w-0 flex-1');
  const heading = el('h2', 'text-[15px] leading-snug font-semibold');
  const title = el('a', 'line-clamp-2 wrap-anywhere rounded-sm hover:underline hover:underline-offset-2', name);
  title.href = href;
  title.title = name;
  title.dir = 'auto';
  heading.append(title);
  const origin = el('p', 'mt-0.5 truncate text-muted', host(r.url));
  origin.title = r.url;
  const meta = el('p', 'mt-1 flex justify-between gap-3 text-muted tabular-nums');
  const time = el('time', 'truncate', date(r.created));
  time.dateTime = new Date(r.created).toISOString();
  const weight = el('span', 'shrink-0', size(r.bytes));
  weight.title = `${r.screenCount} ${r.screenCount === 1 ? 'screen' : 'screens'}, ${size(r.bytes)} stored`;
  meta.append(time, weight);
  text.append(heading, origin, meta);
  const warning = captureWarning(r.warning);
  if (warning) {
    const flag = el('p', 'mt-1.5 flex items-center gap-1.5 text-caution');
    flag.append(svg(ALERT, 'icon size-4'), el('span', 'truncate', warning));
    flag.title = warning;
    text.append(flag);
  }
  const del = el('button', 'btn btn-quiet btn-icon -mt-2 -mr-2 text-muted enabled:hover:text-danger');
  del.type = 'button';
  del.title = 'Delete capture';
  del.setAttribute('aria-label', `Delete ${name}`);
  del.append(svg(TRASH));
  del.onclick = () =>
    deleteWithConfirmation({
      message: `“${name}” will be removed from the library. Downloaded files stay where they are.`,
      confirmDelete: message =>
        confirmDialog({ title: 'Delete this capture?', message, confirmLabel: 'Delete capture' }),
      remove: async () => {
        await deleteCapture(r.id);
        await refresh();
      },
      onStart: () => {
        del.disabled = true;
        node.setAttribute('aria-busy', 'true');
      },
      onSuccess: () => {
        note('Capture deleted.');
        restoreFocus();
      },
      onError: error => {
        note(errorMessage(error), true);
        del.disabled = false;
        node.removeAttribute('aria-busy');
      },
    });
  body.append(text, del);
  node.append(thumb, body);
  return card;
}
function render() {
  const term = searchKey($('search').value.trim());
  const filtered = items.filter(r => searchKey(`${r.title} ${r.url}`).includes(term));
  const cmp: Record<string, (a: CaptureSummary, b: CaptureSummary) => number> = {
    new: (a, b) => b.created - a.created,
    old: (a, b) => a.created - b.created,
    large: (a, b) => b.bytes - a.bytes,
    title: (a, b) => displayTitle(a.title).localeCompare(displayTitle(b.title)),
  };
  filtered.sort(cmp[$('sort').value]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  page = Math.min(page, pageCount - 1);
  $('pagination').hidden = pageCount === 1;
  $('pageNumber').textContent = `Page ${page + 1} of ${pageCount}`;
  $('previousPage').disabled = page === 0;
  $('nextPage').disabled = page + 1 === pageCount;
  const visible = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const total = items.reduce((a, b) => a + b.bytes, 0);
  $('summary').textContent = items.length
    ? `${items.length} ${items.length === 1 ? 'capture' : 'captures'}, ${size(total)}`
    : 'No captures';
  $('clear').disabled = !items.length;
  $('backup').disabled = !items.length;
  $('search').disabled = $('sort').disabled = !items.length && !term;
  const live = new Set(visible.map(r => r.id));
  for (const id of [...cards.keys()]) if (!live.has(id)) dropCard(id);
  const nodes = visible.map(r => {
    let card = cards.get(r.id);
    const key = JSON.stringify([r.created, r.bytes, r.screenCount, r.title, r.url, r.warning, r.thumbnailKey]);
    if (card?.key !== key) {
      dropCard(r.id);
      card = buildCard(r, key);
      cards.set(r.id, card);
    }
    return card.node;
  });
  const current = $('items').children;
  if (current.length !== nodes.length || nodes.some((node, index) => current[index] !== node))
    $('items').replaceChildren(...nodes);
  $('items').setAttribute('aria-busy', 'false');
  $('items').hidden = !nodes.length;
  $('error').hidden = true;
  $('empty').hidden = nodes.length > 0;
  $('emptyTitle').textContent = items.length ? 'No matching captures' : 'No captures yet';
  $('emptyText').textContent = items.length
    ? `Nothing matches “${$('search').value.trim()}”. Check the spelling or search by web address.`
    : 'Open a webpage, select PageScroll in the toolbar, then choose Capture full page.';
  $('clearSearch').hidden = !items.length;
}
async function refresh() {
  const v = ++refreshVersion;
  try {
    const data = await listCaptures();
    if (v !== refreshVersion) return;
    items = data;
    loaded = true;
    render();
  } catch (e) {
    if (v !== refreshVersion) return;
    if (loaded) {
      // Background refetch failed: keep the current content and say so.
      note(`Couldn’t refresh the library. ${errorMessage(e)}`, true);
      return;
    }
    $('items').hidden = true;
    $('items').setAttribute('aria-busy', 'false');
    $('empty').hidden = true;
    $('error').hidden = false;
    $('errorText').textContent = errorMessage(e);
    $('summary').textContent = '';
    $('retry').disabled = false;
  }
}
function resetPage() {
  page = 0;
  render();
}
function turnPage(direction: number) {
  page += direction;
  render();
  $('items').focus();
}
$('search').addEventListener('input', resetPage);
$('sort').onchange = resetPage;
$('previousPage').onclick = () => turnPage(-1);
$('nextPage').onclick = () => turnPage(1);
$('clearSearch').onclick = () => {
  $('search').value = '';
  resetPage();
  $('search').focus();
};
$('retry').onclick = async () => {
  $('retry').disabled = true;
  $('retry').setAttribute('aria-busy', 'true');
  await refresh();
  $('retry').setAttribute('aria-busy', 'false');
};
function backupStatus(message: string, error = false) {
  $('backupStatus').textContent = message;
  $('backupStatus').classList.toggle('text-danger', error);
}
async function runBackupAction(progress: string, failure: string, action: () => Promise<void>) {
  if (backupBusy) return;
  backupBusy = true;
  $('backup').setAttribute('aria-disabled', 'true');
  $('restore').setAttribute('aria-disabled', 'true');
  backupStatus(progress);
  try {
    await action();
  } catch (error) {
    backupStatus(`${failure} ${errorMessage(error)}`, true);
  } finally {
    backupBusy = false;
    $('backup').removeAttribute('aria-disabled');
    $('restore').removeAttribute('aria-disabled');
  }
}
$('backup').onclick = () =>
  runBackupAction('Preparing backup…', 'Couldn’t back up the library.', async () => {
    const records = await snapshotCaptures();
    const url = URL.createObjectURL(encodeLibraryBackup(records));
    const link = document.createElement('a');
    link.href = url;
    link.download = `pagescroll-backup-${new Date().toISOString().slice(0, 10)}${BACKUP_EXTENSION}`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    backupStatus('Backup download started.');
  });
$('restore').onclick = () => {
  if (!backupBusy) $('backupFile').click();
};
$('backupFile').onchange = () => {
  const file = $('backupFile').files?.[0];
  $('backupFile').value = '';
  if (!file) return;
  return runBackupAction('Restoring backup…', 'Couldn’t restore backup.', async () => {
    const records = await decodeLibraryBackup(file);
    if (!records.length) {
      backupStatus('This backup contains no captures.');
      return;
    }
    const renamed = await restoreCaptures(records);
    notifyCaptureSaved();
    await refresh();
    const captures = records.length === 1 ? 'capture' : 'captures';
    const copies = renamed ? ` ${renamed} ${renamed === 1 ? 'capture was' : 'captures were'} added as copies.` : '';
    backupStatus(`Restored ${records.length} ${captures}.${copies}`);
  });
};
$('clear').onclick = () => {
  // The dialog is async and the library can refresh meanwhile: delete only what was confirmed.
  const ids = items.map(r => r.id);
  return deleteWithConfirmation({
    message: `All ${ids.length} saved ${ids.length === 1 ? 'capture' : 'captures'} will be removed from this browser. This can’t be undone. Downloaded files stay where they are.`,
    confirmDelete: message => confirmDialog({ title: 'Delete all captures?', message, confirmLabel: 'Delete all' }),
    remove: async () => {
      await deleteCaptures(ids);
      await refresh();
    },
    onStart: () => {
      $('clear').disabled = true;
      $('items').setAttribute('aria-busy', 'true');
    },
    onSuccess: () => {
      note('All captures deleted.');
      restoreFocus();
    },
    onError: error => {
      note(errorMessage(error), true);
      $('clear').disabled = !items.length;
      $('items').setAttribute('aria-busy', 'false');
    },
  });
};
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
const unsubscribe = subscribeCaptureSaved(refresh);
window.addEventListener('pagehide', () => {
  for (const id of [...cards.keys()]) dropCard(id);
  unsubscribe();
});
if (new URLSearchParams(location.search).get('deleted') === '1') {
  note('Capture deleted.');
  history.replaceState(null, '', 'library.html');
}
// Waking the background worker lets it recover abandoned captures before the first read.
void chrome.runtime.sendMessage({ type: 'status' }).then(refresh, refresh);
