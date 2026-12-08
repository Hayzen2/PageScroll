import test from 'node:test';
import assert from 'node:assert/strict';
import { openScreenshotSession } from '../src/background/tab-screenshot.js';

function fakeDebugger(data: unknown = { data: 'iVBORw0KGgo=' }) {
  const listeners = new Set<(target: ChromeDebuggee, reason: string) => void>();
  const calls: unknown[][] = [];
  const api: typeof chrome.debugger = {
    async attach(target, version) {
      calls.push(['attach', target.tabId, version]);
    },
    async detach(target) {
      calls.push(['detach', target.tabId]);
    },
    async sendCommand(target, method, params) {
      calls.push([method, target.tabId, params]);
      return data;
    },
    onDetach: {
      addListener: listener => {
        listeners.add(listener);
      },
      removeListener: listener => {
        listeners.delete(listener);
      },
    },
  };
  return {
    api,
    calls,
    listeners,
    detachEvent: (tabId: number) => {
      for (const listener of listeners) listener({ tabId }, 'canceled_by_user');
    },
  };
}

test('tab-specific PNG screenshots remain bound to the original tab and detach exactly once', async () => {
  const f = fakeDebugger();
  const session = await openScreenshotSession(42, f.api);
  assert.equal((await session.screenshot()).type, 'image/png');
  f.detachEvent(99); // unrelated debugger activity is ignored
  await session.screenshot();
  await session.close();
  await session.close();
  assert.deepEqual(
    f.calls.map(call => call.slice(0, 2)),
    [
      ['attach', 42],
      ['Page.captureScreenshot', 42],
      ['Page.captureScreenshot', 42],
      ['detach', 42],
    ],
  );
  assert.deepEqual(f.calls[1][2], { format: 'png', fromSurface: true, captureBeyondViewport: false });
  assert.equal(f.listeners.size, 0);
  await assert.rejects(session.screenshot(), /ended the capture session/);
});

test('external debugger cancellation stops further capture and cleans up the listener', async () => {
  const f = fakeDebugger();
  const reasons: string[] = [];
  const session = await openScreenshotSession(42, f.api, reason => reasons.push(reason));
  f.detachEvent(99);
  f.detachEvent(42);
  assert.deepEqual(reasons, ['canceled_by_user']);
  await assert.rejects(session.screenshot(), /ended the capture session/);
  await session.close();
  assert.equal(f.calls.length, 1);
  assert.equal(f.listeners.size, 0);
});

test('invalid screenshot results fail explicitly rather than saving corrupt image data', async () => {
  const f = fakeDebugger({ data: btoa('not a PNG') });
  const session = await openScreenshotSession(42, f.api);
  await assert.rejects(session.screenshot(), /invalid PNG/);
  await session.close();
  assert.equal(f.listeners.size, 0);
});

test('failed debugger attachment removes its listener', async () => {
  const f = fakeDebugger();
  f.api.attach = async () => {
    throw new Error('Debugger already attached');
  };
  await assert.rejects(openScreenshotSession(42, f.api), /already attached/);
  assert.equal(f.listeners.size, 0);
});
