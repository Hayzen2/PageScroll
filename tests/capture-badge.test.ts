import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptureBadge, COMPLETION_BADGE_MS } from '../src/background/capture-badge.js';

function setup() {
  const texts: string[] = [];
  const badge = createCaptureBadge({
    async setBadgeText({ text }) {
      texts.push(text);
    },
  });
  return { texts, badge };
}

test('completion tick clears after exactly ten seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { texts, badge } = setup();
  await badge.set('✓');
  assert.equal(COMPLETION_BADGE_MS, 10_000);
  t.mock.timers.tick(9_999);
  assert.deepEqual(texts, ['✓']);
  t.mock.timers.tick(1);
  assert.deepEqual(texts, ['✓', '']);
});

test('new capture cancels the previous completion timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { texts, badge } = setup();
  await badge.set('✓');
  t.mock.timers.tick(8_000);
  await badge.set('…');
  await badge.set('45%');
  t.mock.timers.tick(2_000);
  assert.deepEqual(texts, ['✓', '…', '45%']);
  await badge.set('✓');
  t.mock.timers.tick(10_000);
  assert.deepEqual(texts, ['✓', '…', '45%', '✓', '']);
});

test('opening the editor clears the tick early and cancels its timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { texts, badge } = setup();
  await badge.set('✓');
  await badge.set('');
  t.mock.timers.tick(10_000);
  assert.deepEqual(texts, ['✓', '']);
});

test('an old pending badge request cannot schedule a stale timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const texts: string[] = [];
  let finishTick!: () => void;
  const badge = createCaptureBadge({
    async setBadgeText({ text }) {
      texts.push(text);
      if (text === '✓')
        await new Promise<void>(resolve => {
          finishTick = resolve;
        });
    },
  });
  const old = badge.set('✓');
  await badge.set('…');
  finishTick();
  await old;
  t.mock.timers.tick(10_000);
  assert.deepEqual(texts, ['✓', '…']);
});
