import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { pageCommand } from '../src/background/page-command.js';

// executeScript serializes the function rather than its module scope.
// Run the emitted function in a fresh context with minimal page globals.
test('serialized capture command measures, scrolls and restores without module dependencies', async () => {
  const root = { clientWidth: 900, clientHeight: 600, scrollWidth: 900, scrollHeight: 2400 };
  const window = {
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
