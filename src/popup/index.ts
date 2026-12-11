import type { CaptureStatus, PopupRequest } from '../types/messages.js';
import { displayTitle } from '../shared/format.js';
import { $ } from './elements.js';
import { errorMessage } from '../shared/dom.js';
let busy = false,
  polling = false,
  version = 0,
  current: CaptureStatus | null = null,
  tab: ChromeTab | null = null,
  timer: ReturnType<typeof setInterval> | undefined;
const send = async (request: PopupRequest) => {
  const r = await chrome.runtime.sendMessage(request);
  if (!r?.ok) throw new Error(r?.error || 'PageScroll is unavailable. Try reopening the menu.');
  return r;
};
const capturable = () => !!tab?.url && /^(https?:|file:)/.test(tab.url);
/** Two reserved lines; longer messages clamp, with the full text on hover. */
function hint(message = '') {
  $('hint').textContent = message;
  $('hint').title = message;
}
function host(url = '') {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' ? decodeURIComponent(u.pathname.split('/').pop() || 'Local file') : u.host;
  } catch {
    return url;
  }
}
/** Fill the target slot once the active tab is known; skeleton lines hold its size until then. */
function showTarget() {
  const title = capturable() ? displayTitle(tab?.title || host(tab?.url)) : 'This page can’t be captured';
  $('pageTitle').textContent = title;
  $('pageTitle').title = title;
  $('pageHost').textContent = capturable() ? host(tab?.url) : 'Browser and Web Store pages are protected';
  $('pageHost').title = tab?.url || '';
}
function render(s: CaptureStatus) {
  current = s;
  const running = s.running,
    selecting = s.phase === 'selecting',
    finishing = s.phase === 'finishing',
    stopping = s.stopRequested;
  $('progress').hidden = !running;
  $('target').hidden = running;
  $('captureActions').hidden = running;
  $('start').disabled = busy || !capturable();
  $('visible').disabled = $('start').disabled;
  $('region').disabled = $('start').disabled;
  $('captureActions').setAttribute('aria-busy', String(busy && !running));
  $('library').disabled = busy;
  $('stop').hidden = !running;
  $('stop').disabled = busy || finishing || !!stopping;
  $('stopLabel').textContent = selecting ? 'Cancel selection' : 'Stop and save';
  if (running) {
    $('phase').textContent = finishing
      ? 'Saving capture…'
      : stopping
        ? 'Stopping capture…'
        : selecting
          ? 'Selecting region…'
          : 'Capturing page…';
    const percent = Math.max(0, Math.min(100, s.percent || 0));
    $('bar').style.transform = `scaleX(${percent / 100})`;
    $('bar').parentElement?.setAttribute('aria-valuenow', String(percent));
    $('percent').textContent = percent + '%';
    $('screens').textContent = `${s.screens || 0} ${(s.screens || 0) === 1 ? 'screen' : 'screens'}`;
    $('source').textContent = s.title ? displayTitle(s.title) : '';
    $('source').title = $('source').textContent || '';
    hint(selecting ? 'Drag on the page, or press Esc to cancel.' : 'You can switch tabs while PageScroll captures.');
  } else hint(s.notice || (capturable() ? '' : 'Open a regular website or local file, then try again.'));
}
async function refresh() {
  if (busy || polling) return;
  polling = true;
  const v = version;
  try {
    const s = await send({ type: 'status' });
    if (v === version && !busy && 'running' in s) render(s);
  } catch (e) {
    if (v === version) hint(errorMessage(e));
  } finally {
    polling = false;
  }
}
async function act(type: PopupRequest['type']) {
  if (busy) return;
  busy = true;
  version++;
  if (current) render(current);
  try {
    const capture = type === 'start' || type === 'visible' || type === 'region';
    if (capture && tab?.id === undefined) throw new Error('No active tab.');
    const s = await send(capture ? { type, tabId: tab!.id! } : { type });
    if (capture || type === 'library') {
      window.close();
      return;
    }
    busy = false;
    if ('running' in s) render(s);
  } catch (e) {
    busy = false;
    if (current) render(current);
    hint(errorMessage(e));
  } finally {
    busy = false;
  }
}
$('start').onclick = () => act('start');
$('visible').onclick = () => act('visible');
$('region').onclick = () => act('region');
$('stop').onclick = () => act('stop');
$('library').onclick = () => act('library');
(async () => {
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    showTarget();
    await refresh();
    timer = setInterval(refresh, 350);
  } catch (e) {
    showTarget();
    hint(errorMessage(e));
  }
})();
window.addEventListener('pagehide', () => clearInterval(timer));
