/** A capture session is bound to one explicit tab, never the selected tab.
 * Only the screenshot command is used; the existing isolated-world scroll
 * script owns page modifications and is restored by the capture controller.
 */
export interface ScreenshotSession {
  screenshot(): Promise<Blob>;
  close(): Promise<void>;
}

export async function openScreenshotSession(
  tabId: number,
  api: typeof chrome.debugger = chrome.debugger,
  onSessionEnded?: (reason: string) => void,
): Promise<ScreenshotSession> {
  const target = { tabId };
  let attached = false;
  let detachReason = '';
  let closing = false;
  const onDetach = (source: ChromeDebuggee, reason: string) => {
    if (!closing && source.tabId === tabId) {
      attached = false;
      detachReason = reason;
      onSessionEnded?.(reason);
    }
  };
  api.onDetach.addListener(onDetach);
  try {
    await api.attach(target, '1.3');
    attached = !detachReason;
    if (!attached) throw new Error('Chrome ended the capture session.');
  } catch (error) {
    api.onDetach.removeListener(onDetach);
    throw error;
  }
  return {
    async screenshot() {
      if (!attached) throw new Error('Chrome ended the capture session.');
      const result = await api.sendCommand(target, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      });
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
      try {
        if (attached) {
          attached = false;
          await api.detach(target);
        }
      } finally {
        api.onDetach.removeListener(onDetach);
      }
    },
  };
}
