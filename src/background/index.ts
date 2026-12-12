import type { CaptureFrame, CaptureRecord, Measurement, PageCommand, Rect } from '../types/capture.js';
import type { CaptureJob, CaptureStatus, PopupRequest } from '../types/messages.js';
import { errorMessage } from '../shared/dom.js';
import { recoverDocumentPages } from '../shared/document-pages.js';
import { recoverCaptureCheckpoints, saveCapture, saveCaptureCheckpoint } from '../shared/storage.js';
import { pageCommand } from './page-command.js';
import { openScreenshotSession } from './tab-screenshot.js';
import type { ScreenshotSession } from './tab-screenshot.js';
import { notifyCaptureSaved } from '../shared/capture-events.js';
import { createCaptureBadge } from './capture-badge.js';
import { startPageKeepAlive } from './page-keep-alive.js';
import { captureStep, SCREENSHOT_TIMEOUT_MS } from './capture-step.js';
import { captureRegion } from './region-capture.js';

const CAPTURE_FRAME_LIMIT = 240;
const CHECKPOINT_INTERVAL_MS = 5000;
const CHECKPOINT_FRAME_INTERVAL = 8;
const { set: badge } = createCaptureBadge(chrome.action);
// Clear a stale badge if the service worker was interrupted and restarted.
void badge('');
const recovery = recoverCaptureCheckpoints()
  .then(count => {
    if (count) notifyCaptureSaved();
  })
  .catch(() => {});
function isPopupRequest(message: unknown): message is PopupRequest {
  if (!message || typeof message !== 'object' || !('type' in message)) return false;
  return (
    message.type === 'status' ||
    message.type === 'stop' ||
    message.type === 'library' ||
    ((message.type === 'start' || message.type === 'visible' || message.type === 'region') &&
      'tabId' in message &&
      typeof message.tabId === 'number' &&
      Number.isInteger(message.tabId))
  );
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let job: (CaptureJob & { interrupt: AbortController }) | null = null;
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
async function capture(
  tab: ChromeTab & { id: number },
  initialDocumentId: string,
  mode: 'start' | 'visible' | 'region',
) {
  if (job) return;
  const visible = mode === 'visible';
  notice = '';
  const interrupt = new AbortController();
  const currentJob: CaptureJob & { interrupt: AbortController } = {
    phase: mode === 'region' ? 'selecting' : 'capturing',
    stopRequested: false,
    percent: 0,
    screens: 0,
    title: tab.title || 'Web page',
    interrupt,
  };
  job = currentJob;
  const id = crypto.randomUUID();
  const identity = { id, created: Date.now(), title: tab.title || 'Web page', url: tab.url || '' };
  const issuedAt = performance.timeOrigin + performance.now();
  const documentId = initialDocumentId;
  let started = false,
    switched = false;
  let capturedAny = false;
  let session: ScreenshotSession | undefined;
  let viewportRevision = 0;
  const activated = (info: ChromeActiveInfo) => {
    if (info.windowId !== tab.windowId) return;
    viewportRevision++;
    if (info.tabId !== tab.id) switched = true;
  };
  const updated = (tabId: number, change: { status?: string; discarded?: boolean }) => {
    if (tabId !== tab.id || interrupt.signal.aborted) return;
    if (change.discarded) {
      interrupt.abort(new Error('Chrome discarded the original page.'));
    } else if (change.status === 'loading' || change.status === 'complete') {
      // Loading can also change when a lazy iframe appears. Check the active
      // main document before ending a capture based on a tab update.
      void chrome.scripting
        .executeScript({ target: { tabId }, func: () => true })
        .then(([probe]) => {
          if (probe?.documentId && probe.documentId !== documentId)
            interrupt.abort(new Error('The original page navigated.'));
        })
        .catch(() => {
          // The document-scoped heartbeat also detects access lost on navigation.
        });
    }
  };
  chrome.tabs.onActivated.addListener(activated);
  chrome.tabs.onUpdated.addListener(updated);
  const runCommand = async (cmd: PageCommand, target = 0): Promise<Measurement | true> => {
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [documentId] },
      func: pageCommand,
      args: [cmd, id, target, issuedAt],
    });
    if (!result[0] || result[0].result == null) throw new Error(result[0]?.error || 'Cannot access the page.');
    if (result[0].documentId !== documentId) throw new Error('The original document changed.');
    return result[0].result;
  };
  const run = async (cmd: Exclude<PageCommand, 'keepalive' | 'restore'>, target = 0): Promise<Measurement> => {
    const result = await captureStep(
      () => runCommand(cmd, target),
      30_000,
      'The page did not respond. Retry.',
      interrupt.signal,
    );
    if (result === true) throw new Error('Missing viewport measurement.');
    return result;
  };
  let stopKeepAlive = () => {};
  const restorePage = () => {
    stopKeepAlive();
    return captureStep(() => runCommand('restore'), 5000, 'The page did not respond to cleanup.');
  };
  const closeSession = () =>
    captureStep(async () => session?.close(), 5000, 'Chrome did not end the capture session.').catch(() => {});
  const screenshot = () =>
    captureStep(
      () => session!.screenshot(),
      SCREENSHOT_TIMEOUT_MS,
      'Chrome did not return a screenshot within 3 minutes. Retry.',
      interrupt.signal,
    );
  const saveAndOpen = async (record: CaptureRecord) => {
    await saveCapture(record);
    // Background completion stays silent if the user has switched tabs.
    // An explicit stop with collected frames opens the saved capture in the current window.
    notice = record.warning ? 'Capture saved. Review it in the library.' : 'Capture saved to library.';
    notifyCaptureSaved();
    await badge('✓');
    await closeSession();
    session = undefined;
    try {
      const url = chrome.runtime.getURL('editor.html?id=' + encodeURIComponent(id));
      if (currentJob.stopRequested) {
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
  };
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#a5573f' }).catch(() => {});
    await badge('…');
    session = await openScreenshotSession(
      tab.id,
      chrome.debugger,
      reason => {
        // Chrome's banner Cancel button is a user-requested stop, just like
        // the popup button. Other detach reasons remain unexpected interruptions.
        if (reason === 'canceled_by_user' && job?.interrupt === interrupt) job.stopRequested = true;
        interrupt.abort(new Error('Chrome ended the capture session.'));
      },
      interrupt.signal,
    );
    interrupt.signal.throwIfAborted();
    if (mode === 'region') {
      // Attach before selection so the debugger banner's resize happens before the user draws.
      const frame = await captureRegion(tab.id, documentId, id, interrupt.signal, screenshot, () => {
        currentJob.phase = 'capturing';
      });
      interrupt.signal.throwIfAborted();
      if (!frame) {
        notice = 'Region selection canceled.';
        await badge('');
        return;
      }
      currentJob.phase = 'finishing';
      currentJob.screens = 1;
      currentJob.percent = 100;
      capturedAny = true;
      await saveAndOpen({ ...identity, width: frame.w, height: frame.h, kind: frame.kind, frames: [frame] });
      return;
    }
    const measure = visible ? 'viewport' : 'measure';
    started = !visible;
    let settledViewportRevision = viewportRevision;
    let m = await run(visible ? 'viewport' : 'init');
    // Keep the page's watchdog fed while a background tab slows a step down.
    let failedPings = 0;
    stopKeepAlive = startPageKeepAlive(async () => {
      try {
        await runCommand(visible ? 'viewport' : 'keepalive');
        failedPings = 0;
      } catch (error) {
        // A vanished document can leave Chrome's screenshot command pending.
        if (++failedPings >= 2 && job?.interrupt === interrupt && job.phase === 'capturing') interrupt.abort(error);
      }
    });
    if (m.w < 1 || m.h < 1) throw new Error('No usable viewport.');
    if (Math.abs(m.y) > 1) throw new Error('Could not reach the top of the scrolling area.');
    let base = { ...m };
    const frames: CaptureFrame[] = [];
    let covered = 0,
      warning = '',
      resizeRetries = 0,
      lastFrameRevision = viewportRevision;
    let checkpointAt = 0;
    let checkpointFrames = 0;
    let attemptedCheckpointFrames = 0;
    const sameRect = (a: Measurement, b: Measurement) =>
      (['w', 'h', 'left', 'top', 'innerW', 'innerH'] as const).every(k => a[k] === b[k]);
    const viewportHeightChanged = (before: Measurement, after: Measurement) =>
      (visible || before.kind === 'Web page') &&
      before.innerH !== after.innerH &&
      after.h > 0 &&
      before.w === after.w &&
      before.innerW === after.innerW;
    const retryResize = (before: Measurement, after: Measurement) =>
      viewportHeightChanged(before, after) && ++resizeRetries <= 3;
    const checkFrame = (before: Measurement, after: Measurement) => {
      if (Math.abs(after.y - before.y) <= 1 && sameRect(after, before)) return false;
      // Chrome can resize the viewport while its debugger banner is changing.
      // Discard the ambiguous frame and require stable geometry for the stitch.
      if (
        (!frames.length ? after.y === 0 : after.y === before.y && viewportRevision !== lastFrameRevision) &&
        retryResize(before, after)
      )
        return true;
      throw new Error('The page moved during capture. Retry.');
    };
    try {
      while (frames.length < CAPTURE_FRAME_LIMIT) {
        if (job.stopRequested) break;
        if (m.y > covered + 1) throw new Error('The viewer skipped part of the page. Retry.');
        const frameRevision = viewportRevision;
        // Init and scroll already give web pages time to render. Keep an extra
        // wait for other capture modes and when Chrome may be resizing the viewport.
        if (m.kind !== 'Web page' || resizeRetries || frameRevision !== settledViewportRevision) await sleep(150);
        settledViewportRevision = frameRevision;
        const before = await run(measure);
        if (checkFrame(m, before)) {
          m = before;
          continue;
        }
        if (frames.length && !sameRect(before, base)) {
          if (viewportRevision !== lastFrameRevision && retryResize(base, before)) continue;
          throw new Error('The capture area changed size. Retry without resizing.');
        }
        if (before.y > covered) throw new Error('The viewer skipped part of the page. Retry.');
        if (before.y + before.h <= covered) throw new Error('The capture area stopped advancing. Retry.');
        const blob = await screenshot();
        const after = await run(measure);
        if (checkFrame(before, after)) {
          m = after;
          continue;
        }
        if (!frames.length) base = before;
        resizeRetries = 0;
        lastFrameRevision = viewportRevision;
        frames.push({ ...before, blob });
        capturedAny = true;
        covered = Math.max(covered, before.y + before.h);
        m = after;
        const now = performance.now();
        if (
          !visible &&
          (!attemptedCheckpointFrames ||
            frames.length - attemptedCheckpointFrames >= CHECKPOINT_FRAME_INTERVAL ||
            now - checkpointAt >= CHECKPOINT_INTERVAL_MS)
        ) {
          attemptedCheckpointFrames = frames.length;
          checkpointAt = now;
          try {
            await saveCaptureCheckpoint(
              {
                ...identity,
                width: base.w,
                height: Math.min(covered, m.total),
                frames: frames.slice(checkpointFrames),
                kind: base.kind,
              },
              checkpointFrames,
            );
            checkpointFrames = frames.length;
          } catch {
            // A failed checkpoint leaves the previous one intact. Try again at the next interval.
          }
        }
        job.screens = frames.length;
        job.percent = Math.min(99, Math.round((100 * covered) / Math.max(m.total, covered)));
        await badge(`${job.percent}%`);
        if (visible || job.stopRequested) break;
        if (covered >= m.total) {
          m = await run('settle');
          if (covered >= m.total || job.stopRequested) break;
        }
        if (frames.length === CAPTURE_FRAME_LIMIT) {
          warning = `Capture reached the ${CAPTURE_FRAME_LIMIT}-screen limit. More content may exist below.`;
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
        if (started) await restorePage();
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
    if (started) {
      try {
        await restorePage();
      } catch (error) {
        warning += (warning ? ' ' : '') + 'Original page could not be restored. ' + errorMessage(error);
      }
    }
    started = false;
    await saveAndOpen({
      ...identity,
      width: base.w,
      height,
      frames,
      warning,
      docPages,
      kind: base.kind,
    });
  } catch (error) {
    if (started) {
      try {
        await restorePage();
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
    stopKeepAlive();
    await closeSession();
    chrome.tabs.onActivated.removeListener(activated);
    chrome.tabs.onUpdated.removeListener(updated);
    job = null;
  }
}
// The toolbar popup owns capture controls; the worker owns the job independently.
const popupURL = chrome.runtime.getURL('popup.html');
const libraryURL = chrome.runtime.getURL('library.html');
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !isPopupRequest(message)) return;
  if (sender.url === libraryURL && message.type === 'status') {
    void recovery.then(() => respond({ ok: true, ...status() }));
    return true;
  }
  if (sender.url !== popupURL) return;
  (async (): Promise<CaptureStatus | { opened: true }> => {
    if (message.type === 'status') return status();
    if (message.type === 'stop') {
      if (job && job.phase !== 'finishing') {
        job.stopRequested = true;
        job.interrupt.abort(new Error('Capture stopped.'));
      }
      return status();
    }
    if (message.type === 'library') {
      await chrome.tabs.create({ url: libraryURL, active: true });
      return { opened: true };
    }
    await recovery;
    if (job) throw new Error('A capture is already running. Stop it first.');
    if (!Number.isInteger(message.tabId)) throw new Error('No active page found.');
    const tab = await chrome.tabs.get(message.tabId);
    if (tab.id === undefined || !tab.url || !/^(https?:|file:)/.test(tab.url))
      throw new Error('Open a regular webpage to start a capture.');
    // Check the user-invoked activeTab permission before accepting the job.
    const [probe] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true });
    if (!probe?.documentId || probe.result !== true) throw new Error('Cannot access the original document.');
    if (job) throw new Error('A capture is already running.');
    void capture({ ...tab, id: tab.id }, probe.documentId, message.type);
    return status();
  })().then(
    data => respond({ ok: true, ...data }),
    err => respond({ ok: false, error: errorMessage(err) }),
  );
  return true;
});
