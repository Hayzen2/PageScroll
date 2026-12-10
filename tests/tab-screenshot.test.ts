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

test('stopping during debugger attachment releases resources when Chrome responds', async () => {
  const f = fakeDebugger();
  let complete!: () => void;
  f.api.attach = () => new Promise(resolve => (complete = resolve));
  const interrupt = new AbortController();
  const opening = openScreenshotSession(43, f.api, undefined, interrupt.signal);
  await Promise.resolve();
  interrupt.abort(new Error('Stopped'));
  await assert.rejects(opening, /Stopped/);
  assert.equal(f.listeners.size, 0);
  await assert.rejects(openScreenshotSession(43, f.api), /still connecting/);
  complete();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls, [['detach', 43]]);
  f.api.attach = async () => {};
  const next = await openScreenshotSession(43, f.api);
  await next.close();
});

test('a stalled PNG request resumes when Chrome starts rendering the original tab', { timeout: 1000 }, async t => {
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) =>
    schedule(callback, ms === 2000 ? 0 : ms),
  );
  const f = fakeDebugger();
  let deliverPng!: (value: unknown) => void;
  f.api.sendCommand = async (target, method, params) => {
    f.calls.push([method, target.tabId, params]);
    if (method === 'Page.captureScreenshot') return new Promise(resolve => (deliverPng = resolve));
    if (method === 'Page.startScreencast') deliverPng({ data: 'iVBORw0KGgo=' });
    return { data: 'This frame must never be used' };
  };
  const session = await openScreenshotSession(42, f.api);
  try {
    assert.equal((await session.screenshot()).type, 'image/png');
    assert.deepEqual(
      f.calls.slice(1).map(([method, tabId]) => [method, tabId]),
      [
        ['Page.captureScreenshot', 42],
        ['Page.startScreencast', 42],
        ['Page.stopScreencast', 42],
      ],
    );
  } finally {
    await session.close();
  }
});

for (const blocked of ['Page.startScreencast', 'Page.stopScreencast']) {
  test(`a valid PNG survives a stalled ${blocked} command`, { timeout: 1000 }, async t => {
    const schedule = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) =>
      schedule(callback, ms === 2000 || ms === 1000 ? 1 : ms),
    );
    const f = fakeDebugger();
    let deliverPng!: (value: unknown) => void;
    let finishAssist!: (value: unknown) => void;
    f.api.sendCommand = async (target, method, params) => {
      f.calls.push([method, target.tabId, params]);
      if (method === 'Page.captureScreenshot') return new Promise(resolve => (deliverPng = resolve));
      if (method === 'Page.startScreencast') deliverPng({ data: 'iVBORw0KGgo=' });
      if (method === blocked) return new Promise(resolve => (finishAssist = resolve));
      return {};
    };
    const session = await openScreenshotSession(42, f.api);
    assert.equal((await session.screenshot()).type, 'image/png');
    await session.close();
    const calls = f.calls.length;
    finishAssist({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, calls, 'late cleanup must not send commands after detach');
  });
}
