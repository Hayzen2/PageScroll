import { TestElement } from './dom-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setProgress } from '../src/editor/progress-view.js';

const source = (file: string) => readFile(new URL(`../../src/${file}`, import.meta.url), 'utf8');

test('progress uses visibility, not display or hidden, through the full lifecycle', () => {
  const progress = new TestElement();
  const nativeProgress = progress as unknown as HTMLProgressElement;
  setProgress(nativeProgress, true);
  assert.equal(progress.style.visibility, 'visible');
  assert.equal(progress.value, undefined);
  setProgress(nativeProgress, true, .73);
  assert.equal(progress.value, .73);
  setProgress(nativeProgress, false);
  assert.equal(progress.style.visibility, 'hidden');
  assert.equal(progress.attributes.get('aria-hidden'), 'true');
  assert.equal(progress.hidden, undefined);
  assert.equal(progress.style.display, undefined);
});

test('page controls always occupy two equal rows, with one manual-mode toggle', async () => {
  const html = await source('editor.html');
  const grid = html.match(/<div class="grid grid-cols-2 gap-2" id="pageActions">([\s\S]*?)<\/div>/)![1];
  assert.equal([...grid.matchAll(/<button /g)].length, 4);
  for (const id of ['findPages', 'markPage', 'undoPage', 'clearPages']) {
    const button = grid.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`))![0];
    assert.match(button, /\bh-11\b/);
    assert.doesNotMatch(button, /\bhidden\b/);
  }
  const editor = await source('editor/index.ts');
  assert.match(editor, /marking \? 'Done' : 'Add page'/);
  assert.doesNotMatch(editor, /scrollIntoView|finishPages|manualActions|markHint/);
  assert.doesNotMatch(html, /id="edgeProgress"/);
});

test('progress, labels, quality sizes and fallback action have stable dimensions', async () => {
  const html = await source('editor.html');
  const progress = html.match(/<progress[^>]*id="sizeProgress"[^>]*>/)![0];
  assert.match(progress, /class="invisible block h-1 w-full/);
  assert.doesNotMatch(progress, /\shidden(?:\s|=|>)/);
  for (const id of ['sizeStatus', 'pageInfo', 'estimate', 'status']) {
    const slot = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))![0];
    assert.match(slot, /\bh-5\b/);
    assert.match(slot, /\btruncate\b/);
  }
  assert.equal([...html.matchAll(/grid-cols-\[auto_minmax\(0,1fr\)_6rem\]/g)].length, 4);
  const action = html.match(/<div class="grid h-12 grid-cols-1" id="pdfAction">([\s\S]*?)<\/div>/)![1];
  assert.equal([...action.matchAll(/col-start-1 row-start-1 h-12/g)].length, 2);
});
