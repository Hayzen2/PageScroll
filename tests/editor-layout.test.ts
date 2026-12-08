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
  setProgress(nativeProgress, true, 0.73);
  assert.equal(progress.value, 0.73);
  setProgress(nativeProgress, false);
  assert.equal(progress.style.visibility, 'hidden');
  assert.equal(progress.attributes.get('aria-hidden'), 'true');
  assert.equal(progress.hidden, undefined);
  assert.equal(progress.style.display, undefined);
});

test('page controls always occupy two equal rows, with one manual-mode toggle', async () => {
  const html = await source('editor.html');
  const grid = html.match(/<div class="[^"]*\bgrid grid-cols-2 gap-2" id="pageActions">([\s\S]*?)<\/div>/)![1];
  assert.equal([...grid.matchAll(/<button\b/g)].length, 4);
  for (const id of ['findPages', 'markPage', 'undoPage', 'clearPages']) {
    const button = grid.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`))![0];
    assert.match(button, /\bh-10\b/);
    assert.doesNotMatch(button, /\bhidden\b/);
  }
  // Toggle labels share one grid cell and swap by ARIA state, so the button never resizes.
  const mark = grid.match(/id="markPage"[\s\S]*?<\/button>/)![0];
  assert.match(mark, /group-aria-pressed:invisible">Add page</);
  assert.match(mark, /invisible group-aria-pressed:visible">Done</);
  const find = grid.match(/id="findPages"[\s\S]*?<\/button>/)![0];
  assert.match(find, /group-aria-busy:invisible">Auto-detect</);
  const editor = await source('editor/index.ts');
  assert.match(editor, /\$\('markPage'\)\.setAttribute\('aria-pressed', String\(on\)\)/);
  assert.match(editor, /\$\('findPages'\)\.setAttribute\('aria-busy', 'true'\)/);
  assert.doesNotMatch(editor, /\$\('(markPage|findPages|cropMode)'\)\.textContent/);
  assert.doesNotMatch(editor, /scrollIntoView|finishPages|manualActions|markHint/);
  assert.doesNotMatch(html, /id="edgeProgress"/);
});

test('progress, labels, quality sizes and fallback action have stable dimensions', async () => {
  const html = await source('editor.html');
  const progress = html.match(/<progress[^>]*id="sizeProgress"[^>]*>/)![0];
  assert.match(progress, /class="invisible\b[^"]*\bblock h-1 w-full/);
  assert.doesNotMatch(progress, /\shidden(?:\s|=|>)/);
  for (const id of ['sizeStatus', 'pageInfo', 'estimate', 'status']) {
    const slot = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))![0];
    assert.match(slot, /\bslot\b/, id);
  }
  const css = await source('styles/tailwind.css');
  assert.match(css, /\.slot\s*\{\s*@apply[^;]*\bh-5\b[^;]*\btruncate\b/);
  assert.equal([...html.matchAll(/grid-cols-\[auto_minmax\(0,1fr\)_6rem\]/g)].length, 4);
  const action = html.match(/<div class="grid h-11 [^"]*" id="pdfAction">([\s\S]*?)<\/div>/)![1];
  assert.equal([...action.matchAll(/<button class="btn btn-primary h-11 w-full"/g)].length, 2);
  // Page tools are visible from first paint: the default layout always uses them.
  assert.doesNotMatch(html.match(/<div[^>]*id="pageTools"[^>]*>/)![0], /\bhidden\b/);
});
