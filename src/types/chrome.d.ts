/** Minimal Manifest V3 API surface used by PageScroll. No runtime code.
 * Keep this declaration scoped to the APIs used; replace with @types/chrome
 * in a future migration if the project adds more extension APIs.
 */
interface ChromeTab { id?: number; windowId: number; title?: string; url?: string }
interface ChromeActiveInfo { tabId: number; windowId: number }
interface ChromeSender { id?: string; url?: string }
interface ChromeInjectionTarget { tabId: number; documentIds?: string[] }
interface ChromeInjectionResult<T> { result?: T; documentId?: string; error?: string }
interface ChromeEvent<T> { addListener(listener: T): void; removeListener(listener: T): void }
declare const chrome: {
  tabs: {
    query(query: { active?: boolean; windowId?: number; currentWindow?: boolean }): Promise<ChromeTab[]>;
    get(id: number): Promise<ChromeTab>;
    create(options: { url: string; active: boolean }): Promise<ChromeTab>;
    captureVisibleTab(windowId: number, options: { format: 'png' }): Promise<string>;
    onActivated: ChromeEvent<(info: ChromeActiveInfo) => void>;
  };
  scripting: { executeScript<A extends unknown[], R>(injection: { target: ChromeInjectionTarget; func: (...args: A) => R; args?: A }): Promise<ChromeInjectionResult<Awaited<R>>[]> };
  action: { setBadgeText(options: { tabId: number; text: string }): Promise<void>; setBadgeBackgroundColor(options: { tabId: number; color: string }): Promise<void> };
  runtime: {
    id: string; getURL(path: string): string;
    sendMessage(message: import('./messages.js').PopupRequest): Promise<import('./messages.js').PopupResponse>;
    onMessage: ChromeEvent<(message: unknown, sender: ChromeSender, respond: (response: import('./messages.js').PopupResponse) => void) => boolean | void>;
  };
};
