import type { CaptureFrame, Measurement, PageCommand, Rect } from '../types/capture.js';
import type { CaptureJob, CaptureStatus, PopupRequest } from '../types/messages.js';
import { errorMessage } from '../shared/dom.js';
import { recoverDocumentPages } from '../shared/document-pages.js';
import { saveCapture } from '../shared/storage.js';
import { pageCommand } from './page-command.js';
import { openScreenshotSession } from './tab-screenshot.js';
import type { ScreenshotSession } from './tab-screenshot.js';
import { notifyCaptureSaved } from '../shared/capture-events.js';
import { createCaptureBadge } from './capture-badge.js';

const { set: badge } = createCaptureBadge(chrome.action);
// Clear a stale badge if the service worker was interrupted and restarted.
void badge('');
function isPopupRequest(message: unknown): message is PopupRequest {
  if (!message || typeof message !== 'object' || !('type' in message)) return false;
  return (
    message.type === 'status' ||
    message.type === 'stop' ||
    message.type === 'library' ||
    (message.type === 'start' &&
      'tabId' in message &&
      typeof message.tabId === 'number' &&
      Number.isInteger(message.tabId))
  );
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let running = false,
  job: CaptureJob | null = null;
let notice = '';
const status = (): CaptureStatus =>
  job
    ? {
        running: true,
        phase: job.phase,
        stopRequested: job.stopRequested,
        percent: job.percent,
        screens: job.screens,
        title: job.title,
      }
    : { running: false, notice };
async function ensureSelectedAtStart(tab: ChromeTab) {
  const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (active?.id !== tab.id) throw new Error('Select the page before starting a capture.');
}
async function capture(tab: ChromeTab & { id: number }, initialDocumentId: string) {
  if (running) return;
  running = true;
  notice = '';
  job = { phase: 'capturing', stopRequested: false, percent: 0, screens: 0, title: tab.title || 'Web page' };
  const id = crypto.randomUUID();
  const documentId = initialDocumentId;
  let started = false,
    switched = false;
  let capturedAny = false;
  let session: ScreenshotSession | undefined;
  const activated = (info: ChromeActiveInfo) => {
    if (info.windowId === tab.windowId && info.tabId !== tab.id) switched = true;
  };
  chrome.tabs.onActivated.addListener(activated);
  const runCommand = async (cmd: PageCommand, target = 0): Promise<Measurement | true> => {
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [documentId] },
      func: pageCommand,
      args: [cmd, id, target],
    });
    if (!result[0] || result[0].result == null) throw new Error(result[0]?.error || 'Cannot access the page.');
    if (result[0].documentId !== documentId) throw new Error('The original document changed.');
    return result[0].result;
  };
  const run = async (cmd: Exclude<PageCommand, 'restore'>, target = 0): Promise<Measurement> => {
    const result = await runCommand(cmd, target);
    if (result === true) throw new Error('Missing viewport measurement.');
    return result;
  };
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#a5573f' }).catch(() => {});
    await badge('…');
    session = await openScreenshotSession(tab.id, chrome.debugger, reason => {
      // Chrome's banner Cancel button is a user-requested stop, just like
      // the popup button. Other detach reasons remain unexpected interruptions.
      if (reason === 'canceled_by_user' && job) job.stopRequested = true;
    });
    started = true;
    let m = await run('init');
    if (m.w < 1 || m.h < 1) throw new Error('No usable viewport.');
    if (Math.abs(m.y) > 1) throw new Error('Could not reach the top of the scrolling area.');
    const base = { ...m },
      frames: CaptureFrame[] = [];
    let covered = 0,
      warning = '';
    const sameRect = (a: Measurement, b: Measurement) =>
      (['w', 'h', 'left', 'top', 'innerW', 'innerH'] as const).every(k => a[k] === b[k]);
    try {
      for (let i = 0; i < 240; i++) {
        if (job.stopRequested) break;
        if (!sameRect(m, base)) throw new Error('The capture area changed size. Retry without resizing.');
        if (m.y > covered + 1) throw new Error('The viewer skipped part of the page. Retry.');
        // The debugger session is tied to tab.id. Selecting another tab cannot
        // change the screenshot source. Let the renderer settle between frames.
        await sleep(150);
        if (job.stopRequested) break;
        const blob = await session.screenshot();
        const after = await run('measure');
        if (Math.abs(after.y - m.y) > 1 || !sameRect(after, m))
          throw new Error('The page moved during capture. Retry.');
        frames.push({ ...m, blob });
        capturedAny = true;
        covered = Math.max(covered, m.y + m.h);
        m = after;
        job.screens = frames.length;
        job.percent = Math.min(99, Math.round((100 * covered) / Math.max(m.total, covered)));
        await badge(`${job.percent}%`);
        if (job.stopRequested) break;
        if (covered >= m.total - 1) {
          m = await run('settle');
          if (covered >= m.total - 1 || job.stopRequested) break;
        }
        if (i === 239) {
          warning = 'Capture reached the 240-screen limit. More content may exist below.';
          break;
        }
        const next = await run('scroll', Math.max(0, covered - 40));
        if (next.y <= m.y + 0.5) {
          warning = 'The viewer stopped scrolling before its reported end. Capture may be incomplete.';
          break;
        }
        m = next;
      }
    } catch (error) {
      if (!job.stopRequested) {
        if (!frames.length) throw error;
        warning = 'Capture interrupted. ' + errorMessage(error);
      }
    }
    job.phase = 'finishing';
    if (job.stopRequested) {
      if (!frames.length) {
        await runCommand('restore');
        started = false;
        notice = 'Capture stopped before any screenshot was saved.';
        await badge('');
        return;
      }
      warning += (warning ? ' ' : '') + 'Capture stopped by you. Only the collected portion is saved.';
    }
    if (base.kind === 'Google Docs viewer' && frames.length === 1)
      warning +=
        (warning ? ' ' : '') +
        'Only one screen was found. If the document is longer, the scrolling viewer could not be detected or moved.';
    if (base.kind === 'Web page' && tab.url?.startsWith('https://docs.google.com/document/'))
      warning += (warning ? ' ' : '') + 'Google Docs viewer was not detected. This capture may be incomplete.';
    if (base.totalW > base.w + 2)
      warning +=
        (warning ? ' ' : '') +
        'Only the visible horizontal width was captured. Zoom out in the source page if document edges are clipped.';
    const height = Math.min(covered, m.total);
    if (!frames.length || height <= 0) throw new Error('No screenshots captured.');
    // A page can appear in several screenshots. Cluster by its absolute top coordinate.
    const docPages: Rect[] = [];
    for (const f of frames)
      for (const p of f.docPages || []) {
        const existing = docPages.find(q => Math.abs(q.y - p.y) < 4);
        if (!existing) docPages.push(p);
      }
    docPages.sort((a, b) => a.y - b.y);
    // Keep raw page rectangles, even on a stopped or horizontally clipped capture.
    // The editor validates the complete visible run and labels any clipped portions.
    const recovered = recoverDocumentPages({ width: base.w, height, docPages, frames });
    if (!recovered.pages.length && base.kind === 'Google Docs viewer')
      warning += (warning ? ' ' : '') + 'Original page boundaries could not be verified.';
    try {
      await runCommand('restore');
    } catch (error) {
      warning += (warning ? ' ' : '') + 'Original page could not be restored. ' + errorMessage(error);
    }
    started = false;
    await saveCapture({
      id,
      created: Date.now(),
      title: tab.title || 'Web page',
      url: tab.url || '',
      width: base.w,
      height,
      frames,
      warning,
      docPages,
      kind: base.kind,
    });
    // Save before opening any UI. Normal background completion is silent;
    // an explicit stop opens the saved capture even if the user switched tabs.
    notice = warning ? 'Capture saved. Review it in the library.' : 'Capture saved to library.';
    notifyCaptureSaved();
    await badge('✓');
    await session.close().catch(() => {});
    session = undefined;
    try {
      const url = chrome.runtime.getURL('editor.html?id=' + encodeURIComponent(id));
      if (job.stopRequested) {
        // With no windowId, Chrome opens the editor in the current browser window.
        await chrome.tabs.create({ url, active: true });
        await badge('');
      } else {
        const window = await chrome.windows.getLastFocused();
        const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
        if (!switched && window.focused && window.id === tab.windowId && active?.id === tab.id) {
          await chrome.tabs.create({ url, active: true, windowId: tab.windowId });
          await badge('');
        }
      }
    } catch {
      /* Capture is saved; library remains available. */
    }
  } catch (error) {
    if (started) {
      try {
        await runCommand('restore');
      } catch {
        // Best effort: the tab may have navigated or closed; the capture is already handled.
      }
    }
    if (job.stopRequested && !capturedAny) {
      notice = 'Capture stopped before any screenshot was saved.';
      await badge('');
    } else {
      await badge('!');
      notice = 'Capture failed: ' + errorMessage(error);
    }
  } finally {
    await session?.close().catch(() => {});
    chrome.tabs.onActivated.removeListener(activated);
    running = false;
    job = null;
  }
}
// The toolbar popup owns capture controls; the worker owns the job independently.
const popupURL = chrome.runtime.getURL('popup.html');
const libraryURL = chrome.runtime.getURL('library.html');
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== popupURL) return;
  if (!isPopupRequest(message)) return;
  (async (): Promise<CaptureStatus | { opened: true }> => {
    if (message.type === 'status') return status();
    if (message.type === 'stop') {
      if (job && job.phase === 'capturing') {
        job.stopRequested = true;
      }
      return status();
    }
    if (message.type === 'library') {
      await chrome.tabs.create({ url: libraryURL, active: true });
      return { opened: true };
    }
    if (running) throw new Error('A capture is already running. Stop it first.');
    if (!Number.isInteger(message.tabId)) throw new Error('No active page found.');
    const tab = await chrome.tabs.get(message.tabId);
    if (tab.id === undefined || !tab.url || !/^(https?:|file:)/.test(tab.url))
      throw new Error('Open a regular webpage to start a capture.');
    await ensureSelectedAtStart(tab);
    // Check the user-invoked activeTab permission before accepting the job.
    const [probe] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true });
    if (!probe?.documentId || probe.result !== true) throw new Error('Cannot access the original document.');
    if (running) throw new Error('A capture is already running.');
    void capture({ ...tab, id: tab.id }, probe.documentId);
    return status();
  })().then(
    data => respond({ ok: true, ...data }),
    err => respond({ ok: false, error: errorMessage(err) }),
  );
  return true;
});
