import type { CaptureFrame, Measurement, PageCommand, Rect } from '../types/capture.js';
import type { CaptureJob, CaptureStatus, PopupRequest } from '../types/messages.js';
import { errorMessage } from '../shared/dom.js';
function isPopupRequest(message: unknown): message is PopupRequest {
  if (!message || typeof message !== 'object' || !('type' in message)) return false;
  return message.type === 'status' || message.type === 'stop' || message.type === 'library' || (message.type === 'start' && 'tabId' in message && typeof message.tabId === 'number' && Number.isInteger(message.tabId));
}
import { recoverDocumentPages } from '../shared/document-pages.js';
import { saveCapture } from '../shared/storage.js';
import { pageCommand } from './page-command.js';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let running = false, lastShot = 0, job: CaptureJob | null = null;
const status = (): CaptureStatus => job ? { running: true, phase: job.phase, stopRequested: job.stopRequested, percent: job.percent, screens: job.screens, title: job.title } : { running: false };
async function ensureActive(tab: ChromeTab) {
  const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (active?.id !== tab.id)
    throw new Error('Keep the original tab open and selected during capture.');
}
async function capture(tab: ChromeTab & { id: number }) {
  if (running)
    return;
  running = true;
  job = { phase: "capturing", stopRequested: false, percent: 0, screens: 0, title: tab.title || "Web page" };
  const id = crypto.randomUUID();
  let started = false, documentId: string | undefined, switched = false;
  const activated = (info: ChromeActiveInfo) => {
    if (info.windowId === tab.windowId && info.tabId !== tab.id)
      switched = true;
  };
  chrome.tabs.onActivated.addListener(activated);
  const runCommand = async (cmd: PageCommand, target = 0): Promise<Measurement | true> => {
    const result = await chrome.scripting.executeScript({ target: documentId ? { tabId: tab.id, documentIds: [documentId] } : { tabId: tab.id }, func: pageCommand, args: [cmd, id, target] });
    if (!result[0] || result[0].result == null)
      throw new Error(result[0]?.error || 'Cannot access the page.');
    documentId = result[0].documentId;
    return result[0].result;
  };
  const run = async (cmd: Exclude<PageCommand, 'restore'>, target = 0): Promise<Measurement> => {
    const result = await runCommand(cmd, target);
    if (result === true) throw new Error('Missing viewport measurement.');
    return result;
  };
  const badge = async (text: string) => {
    try {
      await chrome.action.setBadgeText({ tabId: tab.id, text });
    }
    catch {
    }
  };
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#a5573f' });
    await badge('…');
    await ensureActive(tab);
    started = true;
    let m = await run('init');
    if (m.w < 1 || m.h < 1)
      throw new Error('No usable viewport.');
    if (Math.abs(m.y) > 1)
      throw new Error('Could not reach the top of the scrolling area.');
    const base = { ...m }, frames: CaptureFrame[] = [];
    let covered = 0, warning = '';
    const sameRect = (a: Measurement, b: Measurement) => (['w', 'h', 'left', 'top', 'innerW', 'innerH'] as const).every(k => a[k] === b[k]);
    for (let i = 0; i < 240; i++) {
      if (job.stopRequested)
        break;
      if (switched)
        throw new Error('Tab switched during capture. Retry.');
      if (!sameRect(m, base))
        throw new Error('The capture area changed size. Retry without resizing.');
      if (m.y > covered + 1)
        throw new Error('The viewer skipped part of the page. Retry.');
      await sleep(Math.max(0, 650 - (Date.now() - lastShot)));
      await ensureActive(tab);
      if (job.stopRequested)
        break;
      if (switched)
        throw new Error('Tab switched during capture.');
      const data = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastShot = Date.now();
      await ensureActive(tab);
      if (switched)
        throw new Error('Tab switched during capture.');
      const after = await run('measure');
      if (Math.abs(after.y - m.y) > 1 || !sameRect(after, m))
        throw new Error('The page moved during capture. Retry.');
      frames.push({ ...m, blob: await (await fetch(data)).blob() });
      covered = Math.max(covered, m.y + m.h);
      m = after;
      job.screens = frames.length;
      job.percent = Math.min(99, Math.round(100 * covered / Math.max(m.total, covered)));
      await badge(`${job.percent}%`);
      if (job.stopRequested)
        break;
      if (covered >= m.total - 1) {
        m = await run('settle');
        if (covered >= m.total - 1 || job.stopRequested)
          break;
      }
      if (i === 239) {
        warning = 'Capture reached the 240-screen limit. More content may exist below.';
        break;
      }
      const next = await run('scroll', Math.max(0, covered - 40));
      if (next.y <= m.y + .5) {
        warning = 'The viewer stopped scrolling before its reported end. Capture may be incomplete.';
        break;
      }
      m = next;
    }
    job.phase = 'finishing';
    if (job.stopRequested) {
      if (!frames.length) {
        await runCommand('restore');
        started = false;
        await badge('');
        return;
      }
      warning += (warning ? ' ' : '') + 'Capture stopped by you. Only the collected portion is saved.';
    }
    if (base.kind === 'Google Docs viewer' && frames.length === 1)
      warning += (warning ? ' ' : '') + 'Only one screen was found. If the document is longer, the scrolling viewer could not be detected or moved.';
    if (base.kind === 'Web page' && tab.url?.startsWith('https://docs.google.com/document/'))
      warning += (warning ? ' ' : '') + 'Google Docs viewer was not detected. This capture may be incomplete.';
    if (base.totalW > base.w + 2)
      warning += (warning ? ' ' : '') + 'Only the visible horizontal width was captured. Zoom out in the source page if document edges are clipped.';
    const height = Math.min(covered, m.total);
    if (!frames.length || height <= 0)
      throw new Error('No screenshots captured.');
    // A page can appear in several screenshots. Cluster by its absolute top coordinate.
    const docPages: Rect[] = [];
    for (const f of frames)
      for (const p of f.docPages || []) {
        const existing = docPages.find(q => Math.abs(q.y - p.y) < 4);
        if (!existing)
          docPages.push(p);
      }
    docPages.sort((a, b) => a.y - b.y);
    // Keep raw page rectangles, even on a stopped or horizontally clipped capture.
    // The editor validates the complete visible run and labels any clipped portions.
    const recovered = recoverDocumentPages({ width: base.w, height, docPages, frames });
    if (!recovered.pages.length && base.kind === 'Google Docs viewer')
      warning += (warning ? ' ' : '') + 'Original page boundaries could not be verified.';
    await runCommand('restore');
    started = false;
    await saveCapture({ id, created: Date.now(), title: tab.title || 'Web page', url: tab.url || '', width: base.w, height, frames, warning, docPages, kind: base.kind });
    await badge('');
    await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html?id=' + encodeURIComponent(id)), active: true });
  }
  catch (error) {
    if (started) {
      try {
        await runCommand('restore');
      }
      catch {
      }
    }
    await badge('!');
    await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html?error=' + encodeURIComponent(errorMessage(error))), active: true }).catch(() => {
    });
  }
  finally {
    chrome.tabs.onActivated.removeListener(activated);
    running = false;
    job = null;
  }
}
// The toolbar popup owns capture controls; the worker owns the job independently.
const popupURL = chrome.runtime.getURL('popup.html');
const libraryURL = chrome.runtime.getURL('library.html');
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== popupURL)
    return;
  if (!isPopupRequest(message))
    return;
  (async (): Promise<CaptureStatus | { opened: true }> => {
    if (message.type === 'status')
      return status();
    if (message.type === 'stop') {
      if (job && job.phase === 'capturing') {
        job.stopRequested = true;
      }
      return status();
    }
    if (running)
      throw new Error('A capture is already running. Stop it first.');
    if (message.type === 'library') {
      await chrome.tabs.create({ url: libraryURL, active: true });
      return { opened: true };
    }
    if (!Number.isInteger(message.tabId))
      throw new Error('No active page found.');
    const tab = await chrome.tabs.get(message.tabId);
    if (tab.id === undefined || !tab.url || !/^(https?:|file:)/.test(tab.url))
      throw new Error('Open a regular webpage to start a capture.');
    await ensureActive(tab);
    // Check the user-invoked activeTab permission before accepting the job.
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true });
    if (running)
      throw new Error('A capture is already running.');
    void capture({ ...tab, id: tab.id });
    return status();
  })().then(data => respond({ ok: true, ...data }), err => respond({ ok: false, error: errorMessage(err) }));
  return true;
});
