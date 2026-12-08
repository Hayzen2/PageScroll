import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaptureRecord, PageCommand } from '../src/types/capture.js';
import type { PopupRequest, PopupResponse } from '../src/types/messages.js';

// Simulate the extension APIs, not the browser compositor. Run the actual
// background module, including its storage and popup request paths.
const scenarios = ['normal', 'popup-stop', 'banner-cancel', 'early-cancel', 'unexpected-detach'] as const;
for (const scenario of scenarios)
  test(`background capture: ${scenario}`, async () => {
    const sourceId = 42,
      otherId = 99,
      documentId = 'original-document';
    let active = sourceId,
      scroll = 0,
      restored = false;
    let saved: CaptureRecord | undefined;
    const screenshots: number[] = [],
      badges: string[] = [],
      created: string[] = [];
    const listeners = new Set<(info: ChromeActiveInfo) => void>();
    const detachListeners = new Set<(source: ChromeDebuggee, reason: string) => void>();
    const detachExternally = (reason: string) => {
      for (const listener of detachListeners) listener({ tabId: sourceId }, reason);
    };
    let messageListener!: (message: unknown, sender: ChromeSender, respond: (response: PopupResponse) => void) => void;
    let detachCount = 0;
    const turn = (fn: () => void) => queueMicrotask(fn);
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open() {
          const request = {
            result: {
              transaction() {
                const tx = {
                  oncomplete: () => {},
                  objectStore: () => ({
                    put(record: CaptureRecord) {
                      saved = record;
                      turn(() => tx.oncomplete());
                      return { result: record.id };
                    },
                  }),
                };
                return tx;
              },
              close() {},
            },
            onsuccess: () => {},
          };
          turn(() => request.onsuccess());
          return request;
        },
      },
    });
    const fakeChrome = {
      runtime: {
        id: 'test',
        getURL: (path: string) => 'chrome-extension://test/' + path,
        onMessage: {
          addListener: (listener: typeof messageListener) => {
            messageListener = listener;
          },
        },
      },
      tabs: {
        async query() {
          return [{ id: active, windowId: 1 }];
        },
        async get(id: number) {
          return { id, windowId: 1, title: 'Source page', url: 'https://example.test/' };
        },
        async create({ url, active: activate }: { url: string; active: boolean }) {
          assert.equal(activate, true);
          assert.ok(saved, 'editor must open after storage commit');
          created.push(url);
          return { id: 100, windowId: 1 };
        },
        onActivated: {
          addListener: (fn: (info: ChromeActiveInfo) => void) => listeners.add(fn),
          removeListener: (fn: (info: ChromeActiveInfo) => void) => listeners.delete(fn),
        },
      },
      windows: {
        async getLastFocused() {
          return { id: 1, focused: true };
        },
      },
      action: {
        async setBadgeText({ text }: { text: string }) {
          badges.push(text);
        },
        async setBadgeBackgroundColor() {},
      },
      scripting: {
        async executeScript({ target, args }: { target: ChromeInjectionTarget; args?: [PageCommand, string, number] }) {
          assert.equal(target.tabId, sourceId);
          if (!args) return [{ result: true, documentId }];
          assert.deepEqual(target.documentIds, [documentId]);
          if (args[0] === 'restore') {
            restored = true;
            return [{ result: true, documentId }];
          }
          if (args[0] === 'scroll') scroll = Math.min(args[2], 900);
          return [
            {
              documentId,
              result: {
                left: 0,
                top: 0,
                w: 800,
                h: 500,
                y: scroll,
                innerW: 800,
                innerH: 500,
                total: 1400,
                totalW: 800,
                kind: 'Web page',
              },
            },
          ];
        },
      },
      debugger: {
        async attach({ tabId }: ChromeDebuggee) {
          assert.equal(tabId, sourceId);
        },
        async sendCommand({ tabId }: ChromeDebuggee) {
          assert.equal(tabId, sourceId);
          screenshots.push(tabId!);
          if (
            (scenario === 'early-cancel' && screenshots.length === 1) ||
            ((scenario === 'banner-cancel' || scenario === 'unexpected-detach') && screenshots.length === 2)
          ) {
            detachExternally(scenario === 'unexpected-detach' ? 'target_closed' : 'canceled_by_user');
            throw new Error('Debugger is not attached');
          }
          if (screenshots.length === 1) {
            active = otherId;
            for (const listener of listeners) listener({ tabId: otherId, windowId: 1 });
          }
          return { data: 'iVBORw0KGgo=' };
        },
        async detach({ tabId }: ChromeDebuggee) {
          assert.equal(tabId, sourceId);
          detachCount++;
        },
        onDetach: {
          addListener: (fn: (target: ChromeDebuggee, reason: string) => void) => detachListeners.add(fn),
          removeListener: (fn: (target: ChromeDebuggee, reason: string) => void) => detachListeners.delete(fn),
        },
      },
    };
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: fakeChrome });
    try {
      const modulePath = '../src/background/index.js?scenario=' + scenario;
      await import(modulePath);
      const send = (request: PopupRequest) =>
        new Promise<PopupResponse>(resolve =>
          messageListener(request, { id: 'test', url: 'chrome-extension://test/popup.html' }, resolve),
        );
      const started = await send({ type: 'start', tabId: sourceId });
      assert.ok(started.ok && 'running' in started && started.running);
      let requestedStop = false,
        finished = false;
      const until = Date.now() + 6000;
      while (Date.now() < until) {
        const state = await send({ type: 'status' });
        if (state.ok && 'running' in state) {
          if (!state.running) {
            finished = true;
            if (scenario === 'early-cancel') assert.match(state.notice || '', /before any screenshot/);
            break;
          }
          if (scenario === 'popup-stop' && !requestedStop && state.screens >= 1) {
            requestedStop = true;
            await send({ type: 'stop' });
          }
        }
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.equal(finished, true, 'capture settled');
      assert.equal(restored, true);
      assert.ok(screenshots.every(id => id === sourceId));
      assert.equal(detachListeners.size, 0);
      if (scenario === 'normal') {
        assert.equal(active, otherId);
        assert.deepEqual(screenshots, [sourceId, sourceId, sourceId]);
        assert.equal(saved?.height, 1400);
        assert.equal(saved?.frames.length, 3);
        assert.equal(saved?.warning, '');
        assert.equal(detachCount, 1);
        assert.equal(badges.at(-1), '✓');
        assert.deepEqual(created, []);
      } else if (scenario === 'early-cancel') {
        assert.equal(saved, undefined);
        assert.deepEqual(created, []);
        assert.equal(detachCount, 0);
        assert.equal(badges.at(-1), '');
      } else {
        assert.equal(active, otherId);
        assert.equal(saved?.height, 500);
        assert.equal(saved?.frames.length, 1);
        if (scenario === 'unexpected-detach') {
          assert.match(saved?.warning || '', /Capture interrupted/);
          assert.deepEqual(created, []);
          assert.equal(badges.at(-1), '✓');
        } else {
          assert.match(saved?.warning || '', /Capture stopped by you/);
          assert.deepEqual(created, ['chrome-extension://test/editor.html?id=' + saved?.id]);
          assert.equal(badges.at(-1), '');
        }
        assert.equal(detachCount, scenario === 'popup-stop' ? 1 : 0);
      }
      assert.equal(listeners.size, 0);
    } finally {
      Reflect.deleteProperty(globalThis, 'chrome');
      Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  });
