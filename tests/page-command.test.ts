import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { pageCommand } from '../src/background/page-command.js';

// executeScript serializes the function rather than its module scope.
// Run the emitted function in a fresh context with minimal page globals.
test('serialized capture command measures, scrolls and restores without module dependencies', async () => {
  const root = { clientWidth: 900, clientHeight: 600, scrollWidth: 900, scrollHeight: 2400 };
  const window = {
    addEventListener() {},
    removeEventListener() {},
    scrollY: 180,
    scrollX: 0,
    scrollTo(options: { top: number; left: number }) {
      this.scrollY = options.top;
      this.scrollX = options.left;
    },
  };
  const style = { textContent: '', remove() {} };
  const document = {
    documentElement: root,
    scrollingElement: root,
    body: { querySelectorAll: () => [] },
    querySelectorAll: () => [],
    createElement: () => style,
    head: { append() {} },
  };
  const context = {
    window,
    document,
    location: { hostname: 'example.test', pathname: '/' },
    innerWidth: 900,
    innerHeight: 600,
    setTimeout: (fn: () => void, delay: number) => (delay < 30000 ? setTimeout(fn, 0) : 0),
    clearTimeout,
  };
  const injected: typeof pageCommand = runInNewContext(`(${pageCommand.toString()})`, context);
  const initial = await injected('init', 'test');
  assert.notEqual(initial, true);
  if (initial === true) throw new Error('Expected measurement');
  assert.equal(initial.y, 0);
  assert.equal(initial.h, 600);
  assert.equal(initial.total, 2400);
  const moved = await injected('scroll', 'test', 560);
  if (moved === true) throw new Error('Expected measurement');
  assert.equal(moved.y, 560);
  assert.equal(await injected('restore', 'test'), true);
  assert.equal(window.scrollY, 180);
  assert.equal('__pageScrollCaptureV12' in window, false);
});

// A background tab can stall a single screenshot for close to 30 s. The page
// watchdog must only restore the page when the extension stops talking to it.
test('keep-alive re-arms the page watchdog without moving or measuring the page', async () => {
  const root = { clientWidth: 900, clientHeight: 600, scrollWidth: 900, scrollHeight: 2400 };
  const pagehide = new Set<() => void>();
  const window = {
    addEventListener: (_: string, listener: () => void) => pagehide.add(listener),
    removeEventListener: (_: string, listener: () => void) => pagehide.delete(listener),
    scrollY: 0,
    scrollX: 0,
    scrollTo(options: { top: number; left: number }) {
      this.scrollY = options.top;
      this.scrollX = options.left;
    },
  };
  const document = {
    documentElement: root,
    scrollingElement: root,
    body: { querySelectorAll: () => [] },
    querySelectorAll: () => [],
    createElement: () => ({ textContent: '', remove() {} }),
    head: { append() {} },
  };
  // Virtual clock: short waits resolve at once; the watchdog fires on advance().
  let now = 0,
    nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const context = {
    window,
    document,
    location: { hostname: 'example.test', pathname: '/' },
    innerWidth: 900,
    innerHeight: 600,
    setTimeout: (fn: () => void, delay: number) => {
      if (delay < 30000) return setTimeout(fn, 0);
      timers.set(nextId, { at: now + delay, fn });
      return nextId++;
    },
    clearTimeout: (id: number) => timers.delete(id),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) {
      if (t.at > now) continue;
      timers.delete(id);
      t.fn();
    }
  };
  const injected: typeof pageCommand = runInNewContext(`(${pageCommand.toString()})`, context);
  await injected('init', 'run');
  await injected('scroll', 'run', 600);
  for (let i = 0; i < 8; i++) {
    advance(5000); // 40 s in total with only keep-alives reaching the page
    assert.equal(await injected('keepalive', 'run'), true);
  }
  assert.equal(window.scrollY, 600, 'keep-alive must not scroll or restore the page');
  const after = await injected('measure', 'run');
  if (after === true) throw new Error('Expected measurement');
  assert.equal(after.y, 600);

  // Without keep-alives the watchdog still restores an abandoned page.
  advance(30000);
  assert.equal(window.scrollY, 0);
  assert.equal(pagehide.size, 0);
  await assert.rejects(injected('keepalive', 'run'), /capture expired/);

  const older = Date.now();
  await injected('restore', 'cancelled', 0, older);
  await assert.rejects(injected('init', 'cancelled', 0, older), /capture expired/);
  await injected('init', 'new', 0, older + 1);
  await injected('scroll', 'new', 700, older + 1);
  await assert.rejects(injected('init', 'cancelled', 0, older), /capture expired/);
  await injected('restore', 'cancelled', 0, older);
  assert.equal(window.scrollY, 700, 'stale init and restore leave the current capture in place');
  for (const listener of pagehide) listener();
  assert.equal(window.scrollY, 0);
  assert.equal(pagehide.size, 0);
});
