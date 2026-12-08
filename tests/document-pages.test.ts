import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverDocumentPages, documentPageState } from '../src/shared/document-pages.js';
import { captureWarning } from '../src/shared/capture-warning.js';
import { documentPlan } from '../src/shared/pagination.js';

const page = (y: number, x = 50, w = 600, h = 800) => ({ x, y, w, h });
test('recovers page coordinates from legacy stopped captures and clips the last page', () => {
  const record = {
    width: 700,
    height: 2000,
    docPages: [],
    frames: [{ docPages: [page(10), page(830)] }, { docPages: [page(830), page(1650)] }],
  };
  const { pages, partial } = recoverDocumentPages(record);
  assert.equal(partial, true);
  assert.deepEqual(pages, [page(10), page(830), page(1650, 50, 600, 350)]);
  const plan = documentPlan(pages, { x: 0, y: 0, w: 700, h: 2000 });
  assert.equal(plan.length, 3);
  assert.equal(plan[2].height, 350);
});
test('clips horizontally without inventing missing pixels', () => {
  const result = recoverDocumentPages({ width: 500, height: 810, docPages: [page(10, -20, 600)] });
  assert.equal(result.partial, true);
  assert.deepEqual(result.pages, [page(10, 0, 500)]);
});
test('rejects metadata with missing interior pages or overlapping rectangles', () => {
  for (const docPages of [
    [page(0), page(1640)],
    [page(0), page(400), page(1640)],
  ]) {
    assert.deepEqual(recoverDocumentPages({ width: 700, height: 2440, docPages }), { pages: [], partial: false });
  }
});
test('document states distinguish detection, no boundaries, outside crop and export-ready', () => {
  for (const [detecting, count, overlap, kind] of [
    [true, 0, 0, 'detecting'],
    [false, 0, 0, 'missing'],
    [false, 2, 0, 'outside-crop'],
    [false, 2, 2, 'ready'],
  ] as const) {
    const state = documentPageState({ detecting, count, overlap, source: 'Partial' });
    assert.equal(state.kind, kind);
    assert.equal(state.blocked, kind !== 'ready');
    if (kind === 'ready') assert.match(state.message, /visible portions only/);
  }
});
test('shortens legacy warning without repeating page detection instructions', () => {
  const warning =
    'Capture stopped by you. Only the collected portion is saved. Only the visible horizontal width was captured. Zoom out in the source page if document edges are clipped. Original page boundaries could not be verified. Use Find page edges or mark pages in the editor. If edges are clipped, zoom out and recapture.';
  assert.equal(captureWarning(warning), 'Partial capture saved. Edges may be clipped. Zoom out and recapture.');
  assert.equal(
    captureWarning('Original page boundaries could not be verified. If edges are clipped, zoom out and recapture.'),
    '',
  );
  assert.equal(captureWarning('Unknown capture warning.'), 'Unknown capture warning.');
});
