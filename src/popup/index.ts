import type { CaptureStatus, PopupRequest } from '../types/messages.js';
import { displayTitle } from '../shared/format.js';
import { $ } from './elements.js';
import { errorMessage } from '../shared/dom.js';
let busy = false, polling = false, version = 0, current: CaptureStatus | null = null, tab: ChromeTab | null = null, timer: ReturnType<typeof setInterval> | undefined;
const send = async (request: PopupRequest) => {
  const r = await chrome.runtime.sendMessage(request);
  if (!r?.ok)
    throw new Error(r?.error || 'PageScroll is unavailable. Try reopening the menu.');
  return r;
};
function hint(message = '') {
  $('hint').textContent = message;
  $('hint').hidden = !message;
}
function render(s: CaptureStatus) {
  current = s;
  const running = s.running, finishing = s.phase === 'finishing', stopping = s.stopRequested;
  const canStart = !!tab?.url && /^(https?:|file:)/.test(tab.url);
  $('progress').hidden = !running;
  $('start').hidden = running;
  $('start').disabled = busy || !canStart;
  $('library').disabled = busy;
  $('stop').hidden = !running;
  $('stop').disabled = busy || finishing || !!stopping;
  if (running) {
    $('phase').textContent = finishing ? 'Saving capture…' : stopping ? 'Stopping capture…' : 'Capturing page…';
    const percent = Math.max(0, Math.min(100, s.percent || 0));
    $('bar').style.width = percent + '%';
    $('bar').parentElement?.setAttribute('aria-valuenow', String(percent));
    $('percent').textContent = percent + '%';
    $('screens').textContent = `${s.screens || 0} ${(s.screens || 0) === 1 ? 'screen' : 'screens'}`;
    $('source').textContent = s.title ? displayTitle(s.title) : '';
    hint('You can switch tabs while capturing.');
  }
  else
    hint(s.notice || (canStart ? '' : 'Open a regular webpage to capture it.'));
}
async function refresh() {
  if (busy || polling)
    return;
  polling = true;
  const v = version;
  try {
    const s = await send({ type: 'status' });
    if (v === version && !busy && 'running' in s) render(s);
  }
  catch (e) {
    if (v === version)
      hint(errorMessage(e));
  }
  finally {
    polling = false;
  }
}
async function act(type: PopupRequest['type']) {
  if (busy)
    return;
  busy = true;
  version++;
  if (current)
    render(current);
  try {
    if (type === 'start' && tab?.id === undefined) throw new Error('No active tab.');
    const s = await send(type === 'start' ? { type, tabId: tab!.id! } : { type });
    if (type === 'start' || type === 'library') {
      window.close();
      return;
    }
    busy = false;
    if ('running' in s) render(s);
  }
  catch (e) {
    busy = false;
    if (current)
      render(current);
    hint(errorMessage(e));
  }
  finally {
    busy = false;
  }
}
$('start').onclick = () => act('start');
$('stop').onclick = () => act('stop');
$('library').onclick = () => act('library');
(async () => {
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await refresh();
    timer = setInterval(refresh, 350);
  }
  catch (e) {
    hint(errorMessage(e));
  }
})();
window.addEventListener('pagehide', () => clearInterval(timer));
