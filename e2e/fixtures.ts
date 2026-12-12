import path from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import type * as Storage from '../src/shared/storage.js';
import type { CaptureRecord } from '../src/types/capture.js';

/**
 * The extension pages run as ordinary pages served from dist/. A small chrome.*
 * shim stands in for the background service worker, and IndexedDB can be slowed
 * down or made to fail so loading, error and retry states are deterministic.
 * Screenshot data is real: captures are rendered with canvas in the page.
 */
export interface Harness {
  /** Delay every IndexedDB open by this many milliseconds. */
  dbDelay?: number;
  /** Fail this many IndexedDB opens before succeeding. */
  dbFailures?: number;
  /** Active tab reported to the popup. */
  tab?: { id?: number; title?: string; url?: string };
  /** Capture status the popup polls for. */
  status?: Record<string, unknown>;
}

export interface SeedCapture {
  id: string;
  title: string;
  url: string;
  created: number;
  screens?: number;
  warning?: string;
  docPages?: boolean;
  width?: number;
}

declare global {
  interface Window {
    __pw: Harness & {
      sent: unknown[];
      realOpen: IDBFactory['open'];
      shifts: { value: number; sources: string[]; time: number }[];
    };
  }
}

function install(config: Harness) {
  const realOpen = IDBFactory.prototype.open;
  let failures = config.dbFailures || 0;
  window.__pw = { ...config, sent: [], realOpen, shifts: [] };
  IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number) {
    const real = realOpen.call(this, name, version);
    const delay = window.__pw.dbDelay || 0;
    if (!delay && !failures) return real;
    const fake = {
      onsuccess: null as null | (() => void),
      onerror: null as null | (() => void),
      onupgradeneeded: null as null | (() => void),
      result: undefined as unknown,
      error: null as unknown,
      get transaction() {
        return real.transaction;
      },
    };
    real.onupgradeneeded = () => {
      fake.result = real.result;
      fake.onupgradeneeded?.();
    };
    real.onsuccess = () =>
      setTimeout(() => {
        if (failures > 0) {
          failures--;
          real.result.close();
          fake.error = new DOMException('Simulated storage failure.', 'UnknownError');
          fake.onerror?.();
          return;
        }
        fake.result = real.result;
        fake.onsuccess?.();
      }, delay);
    real.onerror = () => {
      fake.error = real.error;
      fake.onerror?.();
    };
    return fake as unknown as IDBOpenDBRequest;
  };
  // Record every layout shift from first paint, including those after input.
  new PerformanceObserver(list => {
    for (const entry of list.getEntries() as (PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
      sources?: { node?: Node }[];
    })[]) {
      if (entry.hadRecentInput) continue;
      window.__pw.shifts.push({
        value: entry.value,
        time: entry.startTime,
        sources: (entry.sources || []).map(
          s =>
            (s.node as Element | undefined)?.id ||
            (s.node as Element | undefined)?.className?.toString().slice(0, 60) ||
            s.node?.nodeName ||
            '?',
        ),
      });
    }
  }).observe({ type: 'layout-shift', buffered: true });
  const tab = config.tab ?? { id: 7, title: 'Example article', url: 'https://example.com/article' };
  (window as unknown as { chrome: unknown }).chrome = {
    runtime: {
      id: 'pagescroll-test',
      getURL: (p: string) => new URL(p, location.origin + '/').href,
      sendMessage: async (message: { type: string }) => {
        window.__pw.sent.push(message);
        if (message.type === 'status') return { ok: true, ...(window.__pw.status || { running: false }) };
        if (message.type === 'stop')
          return { ok: true, ...(window.__pw.status || { running: false }), stopRequested: true };
        return { ok: true, opened: true };
      },
    },
    tabs: { query: async () => [tab] },
  };
}

/** Save captures with rendered PNG frames. Legacy fixtures write the original schema directly. */
export async function seed(page: Page, captures: SeedCapture[], legacyVersion?: 1 | 2 | 4) {
  await page.evaluate(
    async ({ items, legacyVersion }) => {
      const open = () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const req = window.__pw.realOpen.call(indexedDB, 'pagescroll-local-v1', legacyVersion);
          req.onupgradeneeded = () => {
            req.result.createObjectStore('captures', { keyPath: 'id' });
            if (legacyVersion === 2 || legacyVersion === 4)
              req.result.createObjectStore('capture-checkpoints', { keyPath: 'id' });
            if (legacyVersion === 4) {
              req.result.createObjectStore('checkpoint-frames');
              req.result.createObjectStore('capture-summaries', { keyPath: 'id' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const frame = async (
        index: number,
        total: number,
        width: number,
        height: number,
        title: string,
        paged: boolean,
      ) => {
        const canvas = new OffscreenCanvas(width, height),
          ctx = canvas.getContext('2d')!;
        ctx.fillStyle = paged ? '#e8eaed' : '#ffffff';
        ctx.fillRect(0, 0, width, height);
        if (paged) {
          ctx.fillStyle = '#fff';
          ctx.fillRect(80, 20, width - 160, height - 40);
        }
        const hue = (index * 47) % 360;
        ctx.fillStyle = `hsl(${hue} 55% 45%)`;
        ctx.fillRect(paged ? 120 : 40, 60, width - (paged ? 240 : 80), 120);
        ctx.fillStyle = '#222';
        ctx.font = '28px sans-serif';
        ctx.fillText(`${title} — screen ${index + 1} of ${total}`, paged ? 120 : 40, 230);
        ctx.fillStyle = '#999';
        for (let y = 270; y < height - 40; y += 28)
          ctx.fillRect(paged ? 120 : 40, y, (width - (paged ? 240 : 80)) * (0.6 + 0.4 * Math.sin(y)), 10);
        return canvas.convertToBlob({ type: 'image/png' });
      };
      const records: CaptureRecord[] = [];
      for (const c of items) {
        const screens = c.screens ?? 3,
          w = c.width ?? 800,
          h = 600;
        const frames = [];
        for (let i = 0; i < screens; i++)
          frames.push({
            left: 0,
            top: 0,
            w,
            h,
            y: i * h,
            innerW: w,
            innerH: h,
            total: screens * h,
            totalW: w,
            kind: 'Web page',
            blob: await frame(i, screens, w, h, c.title, !!c.docPages),
          });
        records.push({
          id: c.id,
          created: c.created,
          title: c.title,
          url: c.url,
          width: w,
          height: screens * h,
          frames,
          warning: c.warning,
          kind: c.docPages ? 'Google Docs' : 'Web page',
          docPages: c.docPages
            ? Array.from({ length: screens }, (_, i) => ({ x: 80, y: i * h + 20, w: w - 160, h: h - 40 }))
            : undefined,
        });
      }
      if (!legacyVersion) {
        const storage = (await import(new URL('/shared/storage.js', location.href).href)) as typeof Storage;
        // The simulated delay applies to the page under test, not fixture setup.
        const delay = window.__pw.dbDelay;
        window.__pw.dbDelay = 0;
        try {
          await Promise.all(records.map(record => storage.saveCapture(record)));
        } finally {
          window.__pw.dbDelay = delay;
        }
        return;
      }
      const db = await open();
      try {
        await new Promise<void>((resolve, reject) => {
          const stores = [...db.objectStoreNames];
          const tx = db.transaction(stores, 'readwrite');
          for (const record of records) {
            tx.objectStore('captures').put(record);
            if (legacyVersion === 4) {
              const { frames, ...metadata } = record;
              tx.objectStore('capture-summaries').put({
                ...metadata,
                screenCount: frames.length,
                bytes: frames.reduce((sum, frame) => sum + frame.blob.size, 0),
                preview: frames[0]?.blob ?? null,
              });
            }
          }
          if (legacyVersion === 2 && records[0])
            tx.objectStore('capture-checkpoints').put({ ...records[0], id: 'legacy-checkpoint' });
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { items: captures, legacyVersion },
  );
}

export const sample: SeedCapture[] = [
  {
    id: 'a',
    title: 'Designing data-intensive applications: a field guide to storage engines',
    url: 'https://example.com/guides/storage-engines',
    created: Date.UTC(2026, 10, 3, 9, 30),
    screens: 4,
  },
  {
    id: 'b',
    title: 'Đề MoMo 2026 - Google Tài liệu',
    url: 'https://docs.google.com/document/d/abc/edit',
    created: Date.UTC(2026, 10, 20, 14, 5),
    screens: 3,
    docPages: true,
  },
  {
    id: 'c',
    title: 'Release notes',
    url: 'https://example.org/releases',
    created: Date.UTC(2026, 11, 1, 18, 45),
    screens: 2,
    warning: 'Capture stopped by you.',
  },
];

type Fixtures = { harness: Harness; open: (path: string) => Promise<Page> };

export const test = base.extend<Fixtures>({
  harness: [{}, { option: true }],
  open: async ({ page, harness }, use) => {
    await page.addInitScript(install, harness);
    await use(async (path: string) => {
      await page.goto(path);
      return page;
    });
  },
});

/** Sum of all unexpected layout-shift scores recorded on the page so far. */
export async function cls(page: Page) {
  const shifts = await page.evaluate(() => window.__pw.shifts);
  return { score: shifts.reduce((a, s) => a + s.value, 0), shifts };
}

/** Fail if the document scrolls horizontally at the current viewport. */
export async function expectNoHorizontalOverflow(page: Page) {
  const { scroll, client, offenders } = await page.evaluate(() => {
    const client = document.documentElement.clientWidth;
    const offenders = [...document.querySelectorAll('body *')]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 && r.right > client + 1 && getComputedStyle(el).position !== 'fixed' && !el.closest('#workspace')
        );
      })
      .slice(0, 5)
      .map(el => `${el.tagName.toLowerCase()}#${el.id}.${el.className.toString().slice(0, 40)}`);
    return { scroll: document.documentElement.scrollWidth, client, offenders };
  });
  expect(offenders, 'elements past the right edge').toEqual([]);
  expect(scroll).toBeLessThanOrEqual(client);
}

/** Review screenshots live outside test-results/, which Playwright clears on every run. */
export const screenshotPath = (name: string) =>
  path.join(process.cwd(), 'e2e-screens', `${name}-${base.info().project.name}.png`);

export { expect };
