import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaptureRecord, PageCommand } from '../src/types/capture.js';
import type { PopupRequest, PopupResponse } from '../src/types/messages.js';

// Simulate the extension APIs, not the browser compositor. Run the actual
// background module, including its storage and popup request paths.
test('switching tabs does not interrupt capture or change screenshot target', async () => {
  const sourceId = 42, otherId = 99, documentId = 'original-document';
  let active = sourceId, scroll = 0, restored = false;
  let saved: CaptureRecord | undefined;
  const screenshots: number[] = [], badges: string[] = [], created: string[] = [];
  const listeners = new Set<(info: ChromeActiveInfo) => void>();
  let messageListener!: (message: unknown, sender: ChromeSender, respond: (response: PopupResponse) => void) => void;
  let detachCount = 0;
  const turn = (fn: () => void) => queueMicrotask(fn);
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      const request = { result: {
        transaction() {
          const tx = { oncomplete: () => {}, objectStore: () => ({ put(record: CaptureRecord) {
            saved = record;
            turn(() => tx.oncomplete());
            return { result: record.id };
          } }) };
          return tx;
        }, close() {},
      }, onsuccess: () => {} };
      turn(() => request.onsuccess());
      return request;
    },
  } });
  const fakeChrome = {
    runtime: { id: 'test', getURL: (path: string) => 'chrome-extension://test/' + path,
      onMessage: { addListener: (listener: typeof messageListener) => { messageListener = listener; } } },
    tabs: {
      async query() { return [{ id: active, windowId: 1 }]; },
      async get(id: number) { return { id, windowId: 1, title: 'Source page', url: 'https://example.test/' }; },
      async create({ url }: { url: string }) { created.push(url); return { id: 100, windowId: 1 }; },
      onActivated: { addListener: (fn: (info: ChromeActiveInfo) => void) => listeners.add(fn), removeListener: (fn: (info: ChromeActiveInfo) => void) => listeners.delete(fn) },
    },
    windows: { async getLastFocused() { return { id: 1, focused: true }; } },
    action: { async setBadgeText({ text }: { text: string }) { badges.push(text); }, async setBadgeBackgroundColor() {} },
    scripting: { async executeScript({ target, args }: { target: ChromeInjectionTarget; args?: [PageCommand, string, number] }) {
      assert.equal(target.tabId, sourceId);
      if (!args) return [{ result: true, documentId }];
      assert.deepEqual(target.documentIds, [documentId]);
      if (args[0] === 'restore') { restored = true; return [{ result: true, documentId }]; }
      if (args[0] === 'scroll') scroll = Math.min(args[2], 900);
      return [{ documentId, result: { left: 0, top: 0, w: 800, h: 500, y: scroll, innerW: 800, innerH: 500, total: 1400, totalW: 800, kind: 'Web page' } }];
    } },
    debugger: {
      async attach({ tabId }: ChromeDebuggee) { assert.equal(tabId, sourceId); },
      async sendCommand({ tabId }: ChromeDebuggee) {
        assert.equal(tabId, sourceId);
        screenshots.push(tabId!);
        if (screenshots.length === 1) {
          active = otherId;
          for (const listener of listeners) listener({ tabId: otherId, windowId: 1 });
        }
        return { data: 'iVBORw0KGgo=' };
      },
      async detach({ tabId }: ChromeDebuggee) { assert.equal(tabId, sourceId); detachCount++; },
      onDetach: { addListener() {}, removeListener() {} },
    },
  };
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: fakeChrome });
  try {
    await import('../src/background/index.js');
    const send = (request: PopupRequest) => new Promise<PopupResponse>(resolve => messageListener(request, { id: 'test', url: 'chrome-extension://test/popup.html' }, resolve));
    const started = await send({ type: 'start', tabId: sourceId });
    assert.ok(started.ok && 'running' in started && started.running);
    const until = Date.now() + 6000;
    while (Date.now() < until) {
      const state = await send({ type: 'status' });
      if (state.ok && 'running' in state && !state.running) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(active, otherId);
    assert.deepEqual(screenshots, [sourceId, sourceId, sourceId]);
    assert.equal(saved?.height, 1400);
    assert.equal(saved?.frames.length, 3);
    assert.equal(saved?.warning, '');
    assert.equal(restored, true);
    assert.equal(detachCount, 1);
    assert.equal(badges.at(-1), '✓');
    assert.deepEqual(created, []);
    assert.equal(listeners.size, 0);
  } finally {
    Reflect.deleteProperty(globalThis, 'chrome');
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
