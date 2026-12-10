import test from 'node:test';
import assert from 'node:assert/strict';
import { startPageKeepAlive } from '../src/background/page-keep-alive.js';

// A manual clock: each tick runs the interval callback once.
function fakeTimers() {
  let callback: (() => void) | null = null;
  let cleared = 0;
  return {
    timers: {
      setInterval: (fn: () => void) => {
        callback = fn;
        return 1;
      },
      clearInterval: () => {
        callback = null;
        cleared++;
      },
    },
    tick: () => callback?.(),
    running: () => callback !== null,
    cleared: () => cleared,
  };
}
const flush = () => new Promise<void>(r => setImmediate(r));

test('keep-alive pings the page on every interval while a slow step is pending', async () => {
  const t = fakeTimers();
  let pings = 0;
  const stop = startPageKeepAlive(
    async () => {
      pings++;
    },
    5000,
    t.timers,
  );
  for (let i = 0; i < 7; i++) {
    t.tick();
    await flush();
  }
  // 7 × 5 s = 35 s with no other page command: past the 30 s page watchdog.
  assert.equal(pings, 7);
  stop();
  assert.equal(t.running(), false);
  t.tick();
  await flush();
  assert.equal(pings, 7);
});

test('keep-alive never overlaps pings and survives a failed ping', async () => {
  const t = fakeTimers();
  let pings = 0;
  let release: () => void = () => {};
  const stop = startPageKeepAlive(
    () => {
      pings++;
      if (pings === 1) return new Promise<void>(r => (release = r));
      return Promise.reject(new Error('Cannot access the page.'));
    },
    5000,
    t.timers,
  );
  t.tick();
  t.tick(); // first ping still pending: skipped
  await flush();
  assert.equal(pings, 1);
  release();
  await flush();
  t.tick(); // rejects; must not become an unhandled rejection or stop the timer
  await flush();
  t.tick();
  await flush();
  assert.equal(pings, 3);
  assert.equal(t.running(), true);
  stop();
  stop();
  assert.equal(t.cleared(), 1);
});
