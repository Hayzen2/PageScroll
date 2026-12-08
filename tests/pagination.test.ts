import test from 'node:test';
import assert from 'node:assert/strict';
import { pdfPlan, documentPlan } from '../src/shared/pagination.js';
import { formatSize } from '../src/shared/format.js';
import { buildImagePDF } from '../src/shared/pdf-writer.js';

const pages = [0, 1, 2].map(i => ({ x: 100, y: 10 + 1020 * i, w: 700, h: 1000 }));

test('original document mode preserves three distinct pages and proportions', () => {
  const plan = documentPlan(pages, { x: 0, y: 0, w: 900, h: 3060 });
  assert.equal(plan.length, 3);
  assert.deepEqual(
    plan.map(p => [p.x, p.y, p.w, p.height]),
    pages.map(p => [p.x, p.y, p.w, p.h]),
  );
  for (const page of plan) assert.ok(Math.abs(page.pageW / page.pageH - 0.7) < 1e-10);
});

test('crop intersects each page separately and excludes empty pages', () => {
  const plan = documentPlan(pages, { x: 150, y: 900, w: 500, h: 300 });
  assert.deepEqual(
    plan.map(p => [p.x, p.y, p.w, p.height]),
    [
      [150, 900, 500, 110],
      [150, 1030, 500, 170],
    ],
  );
  assert.equal(documentPlan(pages, { x: 0, y: 0, w: 50, h: 3060 }).length, 0);
});

test('A4 and Letter pagination covers every source row once', () => {
  for (const layout of ['a4', 'letter', 'long'] as const) {
    const plan = pdfPlan(1200, 7403, layout);
    let covered = 0;
    for (const page of plan) {
      assert.equal(page.start, covered);
      covered += page.height;
      assert.ok(page.drawH <= page.pageH + 1e-7);
    }
    assert.equal(covered, 7403);
  }
});

test('PDF writer reports exact byte length and valid page tree', async () => {
  const geometry = documentPlan(pages, { x: 0, y: 0, w: 900, h: 3060 });
  const entries = geometry.map(p => ({
    ...p,
    pixelW: 1,
    pixelH: 1,
    rgb: new Uint8Array([120, 156, 99, 96, 96, 0, 0, 0, 3, 0, 1]),
  }));
  const pdf = buildImagePDF(entries);
  assert.equal(pdf.size, buildImagePDF(entries, true));
  assert.match(await pdf.text(), /\/Type \/Pages \/Count 3/);
  assert.equal(pdf.type, 'application/pdf');
});

test('decimal byte formatting handles bytes, KB, MB and GB', () => {
  assert.equal(formatSize(42), '42 B');
  assert.equal(formatSize(1e3), '1.0 KB');
  assert.equal(formatSize(2345678), '2.35 MB');
  assert.equal(formatSize(1e9), '1.00 GB');
});
