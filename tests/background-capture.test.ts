import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaptureRecord, PageCommand } from '../src/types/capture.js';
import type { PopupRequest, PopupResponse } from '../src/types/messages.js';
import { SCREENSHOT_TIMEOUT_MS } from '../src/background/capture-step.js';

// Simulate the extension APIs, not the browser compositor. Run the actual
// background module, including its storage and popup request paths.
const scenarios = [
  'visible',
  'normal',
  'popup-stop',
  'banner-cancel',
  'early-cancel',
  'unexpected-detach',
  'stalled-screenshot',
  'cancel-stalled-screenshot',
  'timeout-stalled-screenshot',
  'navigate-stalled-screenshot',
  'viewport-height-change',
  'tab-switch-resize',
  'mid-capture-resize',
  'actual-page-movement',
] as const;
const PAGE_WATCHDOG_MS = 30_000;
for (const scenario of scenarios)
  test(`background capture: ${scenario}`, async t => {
    const sourceId = 42,
      otherId = 99,
      documentId = 'original-document';
    let active = sourceId,
      scroll = 0,
      restored = false,
      navigated = false;
    let saved: CaptureRecord | undefined;
    const checkpoints = new Map<string, Omit<CaptureRecord, 'frames'>>();
    const pendingFrames = new Map<string, number[]>();
    let checkpointFrames = 0;
    const screenshots: number[] = [],
      badges: string[] = [],
      created: string[] = [];
    const listeners = new Set<(info: ChromeActiveInfo) => void>();
    const updates = new Set<(tabId: number, change: { status?: string }) => void>();
    const detachListeners = new Set<(source: ChromeDebuggee, reason: string) => void>();
    const detachExternally = (reason: string) => {
      for (const listener of detachListeners) listener({ tabId: sourceId }, reason);
    };
    let messageListener!: (
      message: unknown,
      sender: ChromeSender,
      respond: (response: PopupResponse) => void,
    ) => boolean | undefined;
    let detachCount = 0;
    let releaseScreenshot: (() => void) | undefined;
    let resizedOnce = false;
    const stalled =
      scenario === 'cancel-stalled-screenshot' ||
      scenario === 'timeout-stalled-screenshot' ||
      scenario === 'navigate-stalled-screenshot';
    const framesBeforeShortWait: number[] = [];
    if (scenario === 'normal') {
      const schedule = globalThis.setTimeout;
      t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) => {
        if (ms >= 100 && ms <= 200) framesBeforeShortWait.push(screenshots.length);
        return schedule(callback, ms);
      });
    }
    if (scenario === 'timeout-stalled-screenshot') {
      const schedule = globalThis.setTimeout;
      t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) =>
        schedule(callback, ms === SCREENSHOT_TIMEOUT_MS ? 50 : ms),
      );
    }
    let now = 0,
      lastPageCommand = 0,
      expired = false;
    let heartbeat: (() => void) | undefined;
    if (scenario === 'stalled-screenshot') {
      t.mock.method(globalThis, 'setInterval', (callback: () => void) => {
        heartbeat = callback;
      });
      t.mock.method(globalThis, 'clearInterval', () => {
        heartbeat = undefined;
      });
    }
    const commands: PageCommand[] = [];
    const turn = (fn: () => void) => queueMicrotask(fn);
    Object.defineProperty(globalThis, 'IDBKeyRange', {
      configurable: true,
      value: { bound: (lower: [string, number]) => ({ lower }) },
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open() {
          const request = {
            result: {
              transaction() {
                const tx = {
                  oncomplete: () => {},
                  objectStore: (store: string) => ({
                    put(record: CaptureRecord, key?: [string, number]) {
                      if (store === 'capture-checkpoints') checkpoints.set(record.id, structuredClone(record));
                      else if (store === 'checkpoint-frames' && key) {
                        const [id, index] = key;
                        const frames = pendingFrames.get(id) ?? [];
                        frames.push(index);
                        pendingFrames.set(id, frames);
                      } else if (store === 'captures') saved = record;
                      turn(() => tx.oncomplete());
                      return { result: record.id };
                    },
                    delete(key: string | { lower: [string, number] }) {
                      if (store === 'capture-checkpoints' && typeof key === 'string') checkpoints.delete(key);
                      if (store === 'checkpoint-frames' && typeof key !== 'string') pendingFrames.delete(key.lower[0]);
                    },
                    openCursor() {
                      const request = { result: null, onsuccess: () => {} };
                      turn(() => {
                        request.onsuccess();
                        turn(() => tx.oncomplete());
                      });
                      return request;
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
        onUpdated: {
          addListener: (fn: (tabId: number, change: { status?: string }) => void) => updates.add(fn),
          removeListener: (fn: (tabId: number, change: { status?: string }) => void) => updates.delete(fn),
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
          if (!args) return [{ result: true, documentId: navigated ? 'new-document' : documentId }];
          assert.deepEqual(target.documentIds, [documentId]);
          commands.push(args[0]);
          if (now - lastPageCommand >= PAGE_WATCHDOG_MS) expired = true;
          lastPageCommand = now;
          // executeScript reports a page-side throw as a missing result.
          if (expired) return [{ result: null, documentId }];
          if (args[0] === 'keepalive') return [{ result: true, documentId }];
          if (args[0] === 'restore') {
            restored = true;
            return [{ result: true, documentId }];
          }
          const temporaryResize = scenario === 'tab-switch-resize' && screenshots.length === 2 && !resizedOnce;
          if (temporaryResize) resizedOnce = true;
          const resized =
            (scenario === 'viewport-height-change' && screenshots.length >= 1) ||
            (scenario === 'mid-capture-resize' && screenshots.length >= 2) ||
            temporaryResize;
          const h = resized ? 480 : 500;
          if (args[0] === 'scroll') scroll = Math.min(args[2], 1400 - h);
          return [
            {
              documentId,
              result: {
                left: 0,
                top: 0,
                w: 800,
                h,
                y: scenario === 'actual-page-movement' && screenshots.length ? scroll + 25 : scroll,
                innerW: 800,
                innerH: h,
                total: scenario === 'visible' ? h : 1400,
                totalW: 800,
                kind: scenario === 'visible' ? 'Visible area' : 'Web page',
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
          if (scenario === 'stalled-screenshot' && screenshots.length === 2) {
            for (let i = 0; i < 7; i++) {
              now += 5000;
              heartbeat?.();
              await new Promise(resolve => setImmediate(resolve));
            }
          }
          if (stalled && screenshots.length === 2)
            await new Promise<void>(resolve => {
              releaseScreenshot = resolve;
              if (scenario === 'navigate-stalled-screenshot') {
                navigated = true;
                for (const listener of updates) listener(sourceId, { status: 'loading' });
              }
            });
          if (scenario === 'normal' && screenshots.length === 2) {
            checkpointFrames = [...pendingFrames.values()][0]?.length ?? 0;
            for (const listener of updates) listener(sourceId, { status: 'loading' });
          }
          if (screenshots.length === 1) {
            active = otherId;
            for (const listener of listeners) listener({ tabId: otherId, windowId: 1 });
          }
          if (scenario === 'tab-switch-resize' && screenshots.length === 2) {
            active = sourceId;
            for (const listener of listeners) listener({ tabId: sourceId, windowId: 1 });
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
        new Promise<PopupResponse>(resolve => {
          if (!messageListener(request, { id: 'test', url: 'chrome-extension://test/popup.html' }, resolve))
            resolve({ ok: false, error: 'Unrecognized popup request' });
        });
      const starting = send({ type: scenario === 'visible' ? 'visible' : 'start', tabId: sourceId });
      const duplicate = scenario === 'normal' ? send({ type: 'start', tabId: sourceId }) : undefined;
      const started = await starting;
      assert.ok(started.ok && 'running' in started && started.running);
      if (duplicate) {
        const rejected = await duplicate;
        assert.ok(!rejected.ok);
        assert.match(rejected.error, /already running/);
      }
      let requestedStop = false,
        finished = false;
      const until = Date.now() + 6000;
      while (Date.now() < until) {
        const state = await send({ type: 'status' });
        if (state.ok && 'running' in state) {
          if (!state.running) {
            finished = true;
            if (scenario === 'early-cancel') assert.match(state.notice || '', /before any screenshot/);
            if (scenario === 'actual-page-movement') assert.match(state.notice || '', /page moved/);
            break;
          }
          if (
            !requestedStop &&
            ((scenario === 'popup-stop' && state.screens >= 1) ||
              (scenario === 'cancel-stalled-screenshot' && releaseScreenshot))
          ) {
            requestedStop = true;
            await send({ type: 'stop' });
          }
        }
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.equal(finished, true, 'capture settled');
      if (stalled) {
        assert.ok(releaseScreenshot);
        const completed = saved;
        releaseScreenshot();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(saved, completed, 'late screenshot cannot affect a finished job');
      }
      assert.equal(restored, scenario !== 'visible');
      assert.ok(screenshots.every(id => id === sourceId));
      assert.equal(detachListeners.size, 0);
      const restoreAt = commands.lastIndexOf('restore');
      if (restoreAt >= 0)
        assert.equal(commands.slice(restoreAt).includes('keepalive'), false, 'no keep-alive after restore');
      if (scenario === 'stalled-screenshot') {
        assert.equal(commands.filter(command => command === 'keepalive').length, 7);
        assert.equal(heartbeat, undefined);
      }
      if (scenario === 'visible') {
        assert.deepEqual(commands, ['viewport', 'viewport', 'viewport']);
        assert.deepEqual(screenshots, [sourceId]);
        assert.equal(saved?.height, 500);
        assert.equal(saved?.frames.length, 1);
        assert.equal(saved?.kind, 'Visible area');
        assert.equal(saved?.warning, '');
      } else if (scenario === 'normal' || scenario === 'stalled-screenshot') {
        assert.equal(active, otherId);
        assert.deepEqual(screenshots, [sourceId, sourceId, sourceId]);
        assert.equal(saved?.height, 1400);
        assert.equal(saved?.frames.length, 3);
        assert.equal(saved?.warning, '');
        assert.equal(detachCount, 1);
        assert.equal(badges.at(-1), '✓');
        assert.deepEqual(created, []);
        if (scenario === 'normal') {
          assert.deepEqual(framesBeforeShortWait, [1], 'only the frame after the tab switch needs a renderer wait');
          assert.equal(checkpointFrames, 1, 'the first frame was committed before the second screenshot');
          assert.equal(checkpoints.size, 0, 'the final record replaced the checkpoint');
          assert.equal(pendingFrames.size, 0, 'the final record cleared the pending frames');
        }
      } else if (scenario === 'viewport-height-change') {
        assert.equal(saved?.height, 1400);
        assert.equal(saved?.warning, '');
        assert.equal(screenshots.length, (saved?.frames.length ?? 0) + 1);
        assert.ok(saved?.frames.every(frame => frame.h === 480));
      } else if (scenario === 'tab-switch-resize') {
        assert.equal(saved?.height, 1400);
        assert.equal(saved?.warning, '');
        assert.equal(screenshots.length, 4);
        assert.ok(saved?.frames.every(frame => frame.h === 500));
        assert.deepEqual(created, []);
      } else if (scenario === 'mid-capture-resize') {
        assert.equal(saved?.height, 500);
        assert.match(saved?.warning || '', /page moved/);
      } else if (scenario === 'actual-page-movement') {
        assert.equal(saved, undefined);
        assert.equal(detachCount, 1);
      } else if (scenario === 'early-cancel') {
        assert.equal(saved, undefined);
        assert.deepEqual(created, []);
        assert.equal(detachCount, 0);
        assert.equal(badges.at(-1), '');
      } else {
        assert.equal(active, otherId);
        assert.equal(saved?.height, 500);
        assert.equal(saved?.frames.length, 1);
        if (
          scenario === 'unexpected-detach' ||
          scenario === 'timeout-stalled-screenshot' ||
          scenario === 'navigate-stalled-screenshot'
        ) {
          assert.match(saved?.warning || '', /Capture interrupted/);
          assert.deepEqual(created, []);
          assert.equal(badges.at(-1), '✓');
        } else {
          assert.match(saved?.warning || '', /Capture stopped by you/);
          assert.deepEqual(created, ['chrome-extension://test/editor.html?id=' + saved?.id]);
          assert.equal(badges.at(-1), '');
        }
        assert.equal(detachCount, scenario === 'popup-stop' || stalled ? 1 : 0);
      }
      assert.equal(listeners.size, 0);
      assert.equal(updates.size, 0);
    } finally {
      releaseScreenshot?.();
      Reflect.deleteProperty(globalThis, 'chrome');
      Reflect.deleteProperty(globalThis, 'indexedDB');
      Reflect.deleteProperty(globalThis, 'IDBKeyRange');
    }
  });
