import { captureStep } from './capture-step.js';

/** A capture session is bound to one explicit tab, never the selected tab. */
export interface ScreenshotSession {
  screenshot(): Promise<Blob>;
  close(): Promise<void>;
}

// A late attach must settle before another capture can connect to this tab.
const attaching = new Set<number>();
const RENDER_ASSIST_DELAY_MS = 2000;
const RENDER_ASSIST_DURATION_MS = 5000;
const RENDER_ASSIST_CLEANUP_MS = 1000;

export async function openScreenshotSession(
  tabId: number,
  api: typeof chrome.debugger = chrome.debugger,
  onSessionEnded?: (reason: string) => void,
  signal?: AbortSignal,
): Promise<ScreenshotSession> {
  signal?.throwIfAborted();
  if (attaching.has(tabId)) throw new Error('Chrome is still connecting to this tab. Retry.');
  const target = { tabId };
  let attached = false;
  let detachReason = '';
  let closing = false;
  let assistAvailable = true;
  let stopActiveAssist: (() => void) | undefined;
  const onDetach = (source: ChromeDebuggee, reason: string) => {
    if (!closing && source.tabId === tabId) {
      attached = false;
      detachReason = reason;
      onSessionEnded?.(reason);
    }
  };
  api.onDetach.addListener(onDetach);
  attaching.add(tabId);
  const connection = Promise.resolve().then(() => {
    signal?.throwIfAborted();
    return api.attach(target, '1.3');
  });
  try {
    await captureStep(() => connection, 10_000, 'Chrome did not connect to this tab. Retry.', signal);
    attached = !detachReason;
    if (!attached) throw new Error('Chrome ended the capture session.');
  } catch (error) {
    api.onDetach.removeListener(onDetach);
    void connection
      .then(async () => {
        if (!detachReason) await api.detach(target);
      })
      .catch(() => {})
      .finally(() => attaching.delete(tabId));
    throw error;
  }
  attaching.delete(tabId);
  async function requestPng() {
    let rendering: Promise<boolean> | undefined;
    let cleanup: Promise<void> | undefined;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(startTimer);
      clearTimeout(stopTimer);
      if (!rendering) return;
      cleanup ??= rendering
        .then(async started => {
          if (started && attached) await api.sendCommand(target, 'Page.stopScreencast', {});
        })
        .catch(() => {
          assistAvailable = false;
        });
      return cleanup;
    };
    const startTimer = setTimeout(() => {
      if (!attached || !assistAvailable || signal?.aborted) return;
      // Chrome can leave a background snapshot waiting for a compositor frame.
      // Briefly request rendering on the same target. Use only the original PNG
      // snapshot for pixels, since screencast frames go through a video pipeline.
      rendering = api.sendCommand(target, 'Page.startScreencast', { format: 'png', maxWidth: 8, maxHeight: 8 }).then(
        () => true,
        () => {
          assistAvailable = false;
          return false;
        },
      );
      stopTimer = setTimeout(stop, RENDER_ASSIST_DURATION_MS);
    }, RENDER_ASSIST_DELAY_MS);
    const cancelAssist = () => {
      void stop();
    };
    stopActiveAssist = cancelAssist;
    signal?.addEventListener('abort', cancelAssist, { once: true });
    try {
      return await api.sendCommand(target, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      });
    } finally {
      signal?.removeEventListener('abort', cancelAssist);
      if (stopActiveAssist === cancelAssist) stopActiveAssist = undefined;
      const ended = stop();
      if (ended)
        await captureStep(() => ended, RENDER_ASSIST_CLEANUP_MS, 'Chrome did not stop rendering.', signal).catch(() => {
          // The PNG can remain valid if the auxiliary renderer is slow. Avoid
          // overlapping another assist, and let detach release the target.
          assistAvailable = false;
        });
    }
  }
  return {
    async screenshot() {
      if (!attached) throw new Error('Chrome ended the capture session.');
      const result = await requestPng();
      signal?.throwIfAborted();
      if (!attached) throw new Error('Chrome ended the capture session.');
      if (
        !result ||
        typeof result !== 'object' ||
        !('data' in result) ||
        typeof result.data !== 'string' ||
        !result.data
      ) {
        throw new Error('Chrome returned an empty screenshot.');
      }
      // Decode locally; no fetch or remote URL is involved.
      const bytes = Uint8Array.from(atob(result.data), c => c.charCodeAt(0));
      const signature = [137, 80, 78, 71, 13, 10, 26, 10];
      if (!signature.every((byte, i) => bytes[i] === byte))
        throw new Error('Chrome returned an invalid PNG screenshot.');
      return new Blob([bytes], { type: 'image/png' });
    },
    async close() {
      closing = true;
      api.onDetach.removeListener(onDetach);
      stopActiveAssist?.();
      if (!attached) return;
      attached = false;
      await api.detach(target);
    },
  };
}
