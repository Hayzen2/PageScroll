import { displayTitle } from '../shared/format.js';
const $ = id => document.getElementById(id);
let busy = false, polling = false, version = 0, current = null, tab = null, timer;
const send = async (type, extra = {}) => {
  const r = await chrome.runtime.sendMessage({ type, ...extra });
  if (!r?.ok)
    throw new Error(r?.error || 'PageScroll is unavailable. Try reopening the menu.');
  return r;
};
function hint(message = '') {
  $('hint').textContent = message;
  $('hint').hidden = !message;
}
function render(s) {
  current = s;
  const running = s.running, finishing = s.phase === 'finishing', stopping = s.stopRequested;
  const canStart = !!tab?.url && /^(https?:|file:)/.test(tab.url);
  $('progress').hidden = !running;
  $('start').hidden = running;
  $('start').disabled = busy || !canStart;
  $('library').disabled = busy || running;
  $('stop').hidden = !running;
  $('stop').disabled = busy || finishing || stopping;
  if (running) {
    $('phase').textContent = finishing ? 'Saving capture…' : stopping ? 'Stopping capture…' : 'Capturing page…';
    const percent = Math.max(0, Math.min(100, s.percent || 0));
    $('bar').style.width = percent + '%';
    $('bar').parentElement.setAttribute('aria-valuenow', percent);
    $('percent').textContent = percent + '%';
    $('screens').textContent = `${s.screens || 0} ${(s.screens || 0) === 1 ? 'screen' : 'screens'}`;
    $('source').textContent = s.title ? displayTitle(s.title) : '';
    hint('Keep this tab selected.');
  }
  else
    hint(canStart ? '' : 'Open a regular webpage to capture it.');
}
async function refresh() {
  if (busy || polling)
    return;
  polling = true;
  const v = version;
  try {
    const s = await send('status');
    if (v === version && !busy)
      render(s);
  }
  catch (e) {
    if (v === version)
      hint(e.message);
  }
  finally {
    polling = false;
  }
}
async function act(type) {
  if (busy)
    return;
  busy = true;
  version++;
  if (current)
    render(current);
  try {
    const s = await send(type, type === 'start' ? { tabId: tab?.id } : {});
    if (type === 'start' || type === 'library') {
      window.close();
      return;
    }
    busy = false;
    render(s);
  }
  catch (e) {
    busy = false;
    if (current)
      render(current);
    hint(e.message);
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
    hint(e.message);
  }
})();
window.addEventListener('pagehide', () => clearInterval(timer));
