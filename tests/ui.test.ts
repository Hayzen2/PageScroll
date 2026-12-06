import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { displayTitle, searchKey } from '../src/shared/format.js';
import { deleteWithConfirmation } from '../src/shared/delete-action.js';

const source = (name: string) => readFile(new URL(`../../src/${name}`, import.meta.url), 'utf8');

test('Vietnamese titles and search preserve accented characters and normalize equivalent sequences', () => {
  const title = 'Đề MoMo 2026 - Google Tài liệu · tiếng Việt, Ắ Ẵ Ệ Ữ Ỳ';
  const decomposed = title.normalize('NFD');
  assert.equal(displayTitle(decomposed), title);
  assert.equal(searchKey(decomposed), searchKey(title));
  assert.ok(searchKey(title).includes(searchKey('TÀI LIỆU'.normalize('NFD'))));
  assert.equal(displayTitle(''), 'Untitled capture');
});

test('cancelled deletion never modifies storage or changes views', async () => {
  const called: unknown[] = [];
  const result = await deleteWithConfirmation({
    message: 'Delete?', confirmDelete: () => false,
    remove: () => called.push('remove'), onStart: () => called.push('start'),
    onSuccess: () => called.push('success'), onError: () => called.push('error'),
  });
  assert.equal(result, false);
  assert.deepEqual(called, []);
});

test('confirmed deletion only reports success after storage completes', async () => {
  const called: unknown[] = [];
  let resolve!: () => void;
  const pending = new Promise<void>(r => { resolve = r; });
  const result = deleteWithConfirmation({
    message: 'Delete?', confirmDelete: () => true,
    remove: () => { called.push('remove'); return pending; },
    onStart: () => called.push('start'), onSuccess: () => called.push('success'),
  });
  assert.deepEqual(called, ['start', 'remove']);
  resolve();
  assert.equal(await result, true);
  assert.deepEqual(called, ['start', 'remove', 'success']);
});

test('storage deletion failure recovers without reporting success', async () => {
  const called: unknown[] = [];
  const failure = new Error('Storage failed');
  const result = await deleteWithConfirmation({
    message: 'Delete?', confirmDelete: () => true, remove: async () => { throw failure; },
    onError: error => called.push(error), onSuccess: () => called.push('success'),
  });
  assert.equal(result, false);
  assert.deepEqual(called, [failure]);
});

test('all views have responsive viewport metadata, consistent version, and unique IDs', async () => {
  const manifest = JSON.parse(await source('manifest.json'));
  assert.equal(manifest.version, '1.0.0');
  for (const page of ['editor.html', 'library.html', 'popup.html']) {
    const html = await source(page);
    assert.match(html, /name="viewport"/);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, page);
    assert.doesNotMatch(html, /\btext-xs\b|text-\[1[0123]px\]/);
    if (page !== 'editor.html') assert.match(html, /data-app-version>1\.0\.0<\/span>/);
  }
});

test('editor deletion is in the header and library actions remain visible at narrow widths', async () => {
  const html = await source('editor.html');
  const header = html.match(/<header\b[\s\S]*?<\/header>/)![0];
  assert.match(header, /control-danger[^>]*id="delete"/);
  assert.match(html, /flex-col lg:flex-row/);
  const editor = await source('editor/index.ts');
  assert.match(editor, /location\.replace\('library\.html\?deleted=1'\)/);
  const library = await source('library/index.ts');
  assert.match(library, /'control control-primary', 'Open'/);
  assert.match(library, /del\.textContent = 'Delete'/);
  assert.doesNotMatch(library, /max-sm:hidden/);
  const css = await source('styles/tailwind.css');
  assert.match(css, /\.control\s*\{\s*@apply[^;]*min-h-11/);
});
