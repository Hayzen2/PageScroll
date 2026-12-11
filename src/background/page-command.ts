import type { Measurement, PageCommand, Rect } from '../types/capture.js';
// Serialized by chrome.scripting.executeScript; keep helpers inside this function.
export async function pageCommand(
  command: PageCommand,
  token: string,
  target = 0,
  issuedAt = 0,
): Promise<Measurement | true> {
  if (command === 'viewport') {
    return {
      left: 0,
      top: 0,
      w: innerWidth,
      h: innerHeight,
      y: 0,
      innerW: innerWidth,
      innerH: innerHeight,
      total: innerHeight,
      totalW: innerWidth,
      kind: 'Visible area',
    };
  }
  interface PageState {
    token: string;
    el: Element | null;
    x: number;
    y: number;
    changes: [HTMLElement | SVGElement, string, string, string][];
    hidden: Set<Element>;
    pagehide: () => void;
    timer?: ReturnType<typeof setTimeout>;
    style?: HTMLStyleElement;
  }
  type Region = { left: number; top: number; w: number; h: number; clipTop: number; clipBottom: number };
  const key = '__pageScrollCaptureV12',
    fence = '__pageScrollCaptureLastInit',
    watchdogMs = 30000,
    wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  const stateWindow = window as Window & { [key]?: PageState; [fence]?: number };
  const root = () => document.scrollingElement || document.documentElement;
  const isDocs = location.hostname === 'docs.google.com' && location.pathname.startsWith('/document/');
  function region(el: Element | null): Region {
    const w = document.documentElement.clientWidth,
      h = document.documentElement.clientHeight;
    if (!el) return { left: 0, top: 0, w, h, clipTop: 0, clipBottom: 0 };
    const r = el.getBoundingClientRect(),
      l = r.left + el.clientLeft,
      t = r.top + el.clientTop;
    const left = Math.max(0, Math.ceil(l)),
      top = Math.max(0, Math.ceil(t));
    return {
      left,
      top,
      w: Math.max(0, Math.floor(Math.min(w, l + el.clientWidth)) - left),
      h: Math.max(0, Math.floor(Math.min(h, t + el.clientHeight)) - top),
      clipTop: Math.max(0, top - t),
      clipBottom: Math.max(0, t + el.clientHeight - h),
    };
  }
  function findTarget() {
    const w = document.documentElement.clientWidth,
      h = document.documentElement.clientHeight;
    const candidates = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!el.clientHeight || el.scrollHeight - el.clientHeight < 8 || el.clientWidth < 100) continue;
      const p = getComputedStyle(el);
      if (!/auto|scroll|overlay/.test(p.overflowY) && !(isDocs && el.matches('.kix-appview-editor'))) continue;
      const r = region(el);
      if (r.w < Math.min(300, w * 0.4) || r.h < Math.min(250, h * 0.4) || r.clipTop > 1 || r.clipBottom > 1) continue;
      const area = r.w * r.h,
        docs = isDocs && el.matches('.kix-appview-editor');
      candidates.push({ el, area, docs });
    }
    candidates.sort((a, b) => Number(b.docs) - Number(a.docs) || b.area - a.area);
    if (candidates[0]?.docs) return candidates[0].el;
    if (root().scrollHeight > h + 8 && !isDocs) return null;
    return candidates[0]?.el || null;
  }
  function move(s: PageState, y: number) {
    if (s.el) s.el.scrollTo({ left: s.x, top: y, behavior: 'instant' });
    else window.scrollTo({ left: 0, top: y, behavior: 'instant' });
  }
  function docPages(s: PageState, r: Region): Rect[] {
    if (!isDocs || !s.el) return [];
    const out = [];
    for (const node of s.el.querySelectorAll('.kix-page, .kix-page-paginated')) {
      const b = node.getBoundingClientRect();
      if (b.width < 100 || b.height < 100 || b.bottom <= r.top || b.top >= r.top + r.h) continue;
      out.push({ x: b.left - r.left, y: b.top - r.top + s.el.scrollTop, w: b.width, h: b.height });
    }
    return out;
  }
  function measure(s: PageState): Measurement {
    const r = region(s.el),
      el = s.el || root();
    if (s.el && !s.el.isConnected) throw new Error('The scrollable viewer was replaced during capture. Retry.');
    return {
      left: r.left,
      top: r.top,
      w: r.w,
      h: r.h,
      y: s.el ? el.scrollTop : window.scrollY,
      innerW: innerWidth,
      innerH: innerHeight,
      total: Math.max(el.scrollHeight, r.h),
      totalW: el.scrollWidth,
      docPages: docPages(s, r),
      kind: s.el ? (isDocs ? 'Google Docs viewer' : 'Scrollable container') : 'Web page',
    };
  }
  function change(s: PageState, el: Element, prop: string, value: string) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) return;
    s.changes.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  }
  function restore(s: PageState | undefined) {
    if (!s || stateWindow[key] !== s) return;
    clearTimeout(s.timer);
    window.removeEventListener('pagehide', s.pagehide);
    try {
      if (s.el) s.el.scrollTo({ left: s.x, top: s.y, behavior: 'instant' });
      else window.scrollTo({ left: s.x, top: s.y, behavior: 'instant' });
    } finally {
      for (const [el, p, v, priority] of s.changes.reverse()) {
        if (v) el.style.setProperty(p, v, priority);
        else el.style.removeProperty(p);
      }
      s.style?.remove();
      delete stateWindow[key];
    }
  }
  function arm(s: PageState) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => restore(s), watchdogMs);
  }
  if (command === 'init') {
    if (issuedAt <= (stateWindow[fence] ?? -1) || (issuedAt > 0 && Date.now() - issuedAt >= watchdogMs))
      throw new Error('The page changed or capture expired. Retry.');
    stateWindow[fence] = issuedAt;
    if (stateWindow[key]) restore(stateWindow[key]);
    const el = findTarget();
    const s: PageState = {
      token,
      el,
      x: el ? el.scrollLeft : window.scrollX,
      y: el ? el.scrollTop : window.scrollY,
      changes: [],
      hidden: new Set(),
      pagehide: () => restore(s),
    };
    stateWindow[key] = s;
    window.addEventListener('pagehide', s.pagehide, { once: true });
    arm(s);
    const style = document.createElement('style');
    style.textContent =
      'html,body{scroll-behavior:auto!important;scroll-snap-type:none!important;overflow-anchor:none!important;} *{caret-color:transparent!important;}';
    (document.head || document.documentElement).append(style);
    s.style = style;
    if (el) {
      for (const [p, v] of [
        ['scroll-behavior', 'auto'],
        ['scroll-snap-type', 'none'],
        ['overflow-anchor', 'none'],
      ])
        change(s, el, p, v);
    }
    if (!isDocs) {
      for (const node of (el || document.body).querySelectorAll('*')) {
        if (getComputedStyle(node).position === 'sticky') change(s, node, 'position', 'relative');
      }
    }
    move(s, 0);
    await wait(isDocs ? 950 : 450);
    return measureCurrent(s);
  }
  function measureCurrent(s: PageState) {
    if (stateWindow[key] !== s) throw new Error('The page changed or capture expired. Retry.');
    return measure(s);
  }
  const s = stateWindow[key];
  if (command === 'restore') {
    // Cleanup can arrive before a delayed init. Fence that init and only
    // undo changes owned by this capture's token.
    stateWindow[fence] = Math.max(issuedAt, stateWindow[fence] ?? -1);
    if (s?.token === token) restore(s);
    return true;
  }
  if (!s || s.token !== token) throw new Error('The page changed or capture expired. Retry.');
  arm(s);
  // Proof of life from the extension during a slow step; touches nothing else.
  if (command === 'keepalive') return true;
  if (command === 'scroll') {
    if (!s.el) {
      for (const el of document.querySelectorAll('body *')) {
        if (getComputedStyle(el).position === 'fixed' && !s.hidden.has(el)) {
          s.hidden.add(el);
          change(s, el, 'visibility', 'hidden');
        }
      }
    }
    move(s, target);
    await wait(isDocs ? 900 : s.el ? 600 : 400);
  }
  if (command === 'settle') await wait(isDocs ? 900 : 500);
  return measureCurrent(s);
}
