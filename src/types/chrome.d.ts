/** Minimal Manifest V3 API surface used by PageScroll. No runtime code.
 * Keep this declaration scoped to the APIs used; replace with @types/chrome
 * in a future migration if the project adds more extension APIs.
 */
interface ChromeTab {
  id?: number;
  windowId: number;
  title?: string;
  url?: string;
}
interface ChromeActiveInfo {
  tabId: number;
  windowId: number;
}
interface ChromeDebuggee {
  tabId?: number;
}
interface ChromeSender {
  id?: string;
  url?: string;
}
interface ChromeInjectionTarget {
  tabId: number;
  documentIds?: string[];
}
interface ChromeInjectionResult<T> {
  result?: T;
  documentId?: string;
  error?: string;
}
interface ChromeEvent<T> {
  addListener(listener: T): void;
  removeListener(listener: T): void;
}
declare const chrome: {
  tabs: {
    query(query: { active?: boolean; windowId?: number; currentWindow?: boolean }): Promise<ChromeTab[]>;
    get(id: number): Promise<ChromeTab>;
    create(options: { url: string; active: boolean; windowId?: number }): Promise<ChromeTab>;
    onActivated: ChromeEvent<(info: ChromeActiveInfo) => void>;
    onUpdated: ChromeEvent<(tabId: number, change: { status?: string; discarded?: boolean }) => void>;
  };
  windows: { getLastFocused(): Promise<{ id?: number; focused: boolean }> };
  debugger: {
    attach(target: ChromeDebuggee, version: string): Promise<void>;
    detach(target: ChromeDebuggee): Promise<void>;
    sendCommand(
      target: ChromeDebuggee,
      ...command:
        | [
            method: 'Page.captureScreenshot',
            params: { format: 'png'; fromSurface: boolean; captureBeyondViewport: boolean },
          ]
        | [method: 'Page.startScreencast', params: { format: 'png'; maxWidth: number; maxHeight: number }]
        | [method: 'Page.stopScreencast', params: Record<string, never>]
    ): Promise<unknown>;
    onDetach: ChromeEvent<(source: ChromeDebuggee, reason: string) => void>;
  };
  scripting: {
    executeScript<A extends unknown[], R>(injection: {
      target: ChromeInjectionTarget;
      func: (...args: A) => R;
      args?: A;
    }): Promise<ChromeInjectionResult<Awaited<R>>[]>;
  };
  action: {
    setBadgeText(options: { tabId?: number; text: string }): Promise<void>;
    setBadgeBackgroundColor(options: { tabId?: number; color: string }): Promise<void>;
  };
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(message: import('./messages.js').PopupRequest): Promise<import('./messages.js').PopupResponse>;
    onMessage: ChromeEvent<
      (
        message: unknown,
        sender: ChromeSender,
        respond: (response: import('./messages.js').PopupResponse) => void,
      ) => boolean | void
    >;
  };
};
