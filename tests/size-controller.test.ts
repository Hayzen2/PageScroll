import type { ExportRequest, ExportResponse, Layout } from '../src/types/export.js';
import { documentPlan } from '../src/shared/pagination.js';
import { TestElement } from './dom-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSizeController } from '../src/editor/size-controller.js';
import { documentPageState } from '../src/shared/document-pages.js';

for (const regionLayout of ['document', 'content'] as const)
  test(`${regionLayout}: detection shows loading, missing pages allow recovery, and resolved plans calculate sizes`, async () => {
    const nodes = new Map<string, TestElement>(),
      workers: MockWorker[] = [];
    function element(id: string) {
      let node = nodes.get(id);
      if (!node) {
        node = new TestElement();
        node.value = 0;
        nodes.set(id, node);
      }
      return node;
    }
    globalThis.document = { getElementById: element, querySelector: element } as unknown as Document;
    element('input[name="quality"]:checked').value = 'lossless';
    class MockWorker {
      request?: ExportRequest;
      terminated = false;
      onmessage?: (event: { data: ExportResponse }) => void;
      constructor() {
        workers.push(this);
      }
      postMessage(request: ExportRequest) {
        this.request = request;
      }
      terminate() {
        this.terminated = true;
      }
    }
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    let detecting = true,
      count = 0,
      layout: Layout = regionLayout;
    const area = { x: 0, y: 0, w: 100, h: 140 };
    const capture = {};
    const controller = createSizeController({
      getCapture: () => capture,
      getArea: () => area,
      getLayout: () => layout,
      getPages: () => (count ? [area] : []),
      getTiles: () => ({ tiles: [], W: 100 }),
      getDocumentState: () =>
        documentPageState({
          detecting,
          count,
          overlap: count,
          source: 'Detected',
          content: regionLayout === 'content',
        }),
      getPlan: (_area, mode) => (count || mode !== regionLayout ? documentPlan([area], area) : []),
      isBusy: () => false,
    });
    controller.schedule();
    assert.equal(element('sizeProgress').style.visibility, 'visible');
    assert.equal(element('sizeProgress').hidden, undefined);
    controller.updateDetectionProgress(1, 4);
    assert.equal(element('sizeProgress').value, 0.25);
    assert.match(element('sizeStatus').textContent, /25%/);
    assert.match(element('sizeStatus').textContent, /Finding (pages|content)/);
    assert.equal(element('pdf').disabled, true);
    detecting = false;
    controller.schedule();
    assert.equal(element('sizeProgress').style.visibility, 'hidden');
    assert.equal(element('sizeProgress').hidden, undefined);
    assert.equal(element('pdf').hidden, true);
    assert.equal(element('useA4').hidden, false);
    count = 1;
    controller.schedule();
    assert.equal(element('pdf').hidden, false);
    assert.equal(element('useA4').hidden, true);
    assert.equal(element('pdf').disabled, false);
    assert.match(element('sizeStatus').textContent, /Calculating/);
    await new Promise(r => setTimeout(r, 220));
    const worker = workers.at(-1);
    assert.ok(worker?.request && worker.onmessage);
    assert.equal(worker.request.type, 'sizes');
    assert.equal(worker.request.quality, 'lossless');
    worker.onmessage({ data: { type: 'progress', done: 1, total: 2, page: 1, pages: 2, quality: 'lossless' } });
    assert.equal(element('sizeProgress').value, 0.5);
    const file = new Blob([new Uint8Array(2000000)], { type: 'application/pdf' });
    worker.onmessage({ data: { type: 'size', quality: 'lossless', bytes: file.size, file } });
    assert.equal(element('selectedSize').textContent, '2.00 MB');
    assert.equal(element('pdf').textContent, 'Download PDF');
    worker.onmessage({ data: { type: 'done' } });
    assert.equal(element('sizeProgress').style.visibility, 'hidden');
    assert.equal(element('sizeProgress').hidden, undefined);
    assert.equal(controller.cachedPDF(controller.validPlan(area, layout), [], 'lossless'), file);
    assert.equal(controller.cachedPDF(controller.validPlan(area, layout), [area], 'lossless'), undefined);
    element('input[name="quality"]:checked').value = '0.82';
    controller.schedule();
    await new Promise(r => setTimeout(r, 220));
    assert.deepEqual(workers.at(-1)?.request, {
      type: 'sizes',
      tiles: [],
      W: 100,
      plan: controller.validPlan(area, layout),
      quality: '0.82',
    });
    count = 0;
    layout = 'a4';
    controller.schedule();
    assert.equal(element('pdf').disabled, false);
    assert.equal(element('pdf').hidden, false);
    assert.equal(element('useA4').hidden, true);
    controller.cancel();
  });
