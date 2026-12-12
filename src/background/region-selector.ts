import type { Rect } from '../types/capture.js';

export interface RegionViewport {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  offsetLeft: number;
  offsetTop: number;
  scale: number;
  dpr: number;
}

export interface RegionSelection {
  rect: Rect;
  viewport: RegionViewport;
}

// Chrome runs this function by itself in the source document's isolated world.
export function regionSelector(
  command: 'select' | 'cancel' | 'measure',
  token: string,
): Promise<RegionSelection | null> | RegionViewport | null {
  const key = '__pageScrollRegionSelector';
  const scope = window as Window & { [key]?: { token: string; cancel: () => void } };
  const measure = (): RegionViewport => ({
    width: innerWidth,
    height: innerHeight,
    scrollX,
    scrollY,
    offsetLeft: visualViewport?.offsetLeft ?? 0,
    offsetTop: visualViewport?.offsetTop ?? 0,
    scale: visualViewport?.scale ?? 1,
    dpr: devicePixelRatio,
  });
  if (command === 'measure') return measure();
  if (command === 'cancel') {
    if (scope[key]?.token === token) scope[key].cancel();
    return null;
  }
  scope[key]?.cancel();

  // A shadow root keeps the selector's styles out of the source page and vice versa.
  const host = document.createElement('div');
  host.style.setProperty('display', 'contents', 'important');
  const shadow = host.attachShadow({ mode: 'open' });
  const backdrop = new CSSStyleSheet();
  backdrop.replaceSync('dialog::backdrop { background: transparent; }');
  shadow.adoptedStyleSheets = [backdrop];
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Select capture region');
  dialog.setAttribute('aria-describedby', 'pagescroll-region-instructions');
  const style = {
    all: 'initial',
    position: 'fixed',
    inset: '0',
    width: '100%',
    height: '100%',
    margin: '0',
    padding: '0',
    display: 'block',
    overflow: 'hidden',
    cursor: 'crosshair',
    'touch-action': 'none',
    'user-select': 'none',
    'color-scheme': 'light',
  };
  for (const [property, value] of Object.entries(style)) dialog.style.setProperty(property, value, 'important');
  const toolbar = document.createElement('div');
  toolbar.style.cssText =
    'position:absolute; z-index:1; top:12px; left:50%; transform:translateX(-50%); width:max-content; max-width:calc(100% - 24px); display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:8px; padding:8px 12px; box-sizing:border-box; background:#252e40; color:white; border-radius:6px; font:600 14px/1.4 system-ui,sans-serif; text-align:center; pointer-events:none;';
  const instructions = document.createElement('p');
  instructions.id = 'pagescroll-region-instructions';
  instructions.textContent = 'Drag to select a region. Press Esc to cancel.';
  instructions.style.margin = '0';
  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.textContent = 'Cancel selection';
  cancelButton.style.cssText =
    'pointer-events:auto; cursor:pointer; border:1px solid #c4ccd8; border-radius:4px; padding:4px 8px; background:white; color:#252e40; font:inherit;';
  toolbar.append(instructions, cancelButton);
  const box = document.createElement('div');
  box.style.cssText =
    'position:absolute; top:50%; left:50%; width:0; height:0; box-shadow:0 0 0 200vmax rgb(0 0 0 / 42%); pointer-events:none;';
  dialog.append(box, toolbar);
  shadow.append(dialog);
  document.documentElement.append(host);

  return new Promise<RegionSelection | null>((resolve, reject) => {
    const listeners = new AbortController();
    const { signal } = listeners;
    let start: { x: number; y: number; pointerId: number } | undefined;
    let completing = false;
    const point = (e: PointerEvent) => {
      const bounds = dialog.getBoundingClientRect();
      return {
        x: Math.min(bounds.right, Math.max(bounds.left, e.clientX)),
        y: Math.min(bounds.bottom, Math.max(bounds.top, e.clientY)),
      };
    };
    const getRect = (e: PointerEvent): Rect => {
      const end = point(e);
      return {
        x: Math.min(start!.x, end.x),
        y: Math.min(start!.y, end.y),
        w: Math.abs(start!.x - end.x),
        h: Math.abs(start!.y - end.y),
      };
    };
    const draw = ({ x, y, w, h }: Rect) => {
      const bounds = dialog.getBoundingClientRect();
      Object.assign(box.style, {
        left: `${x - bounds.left}px`,
        top: `${y - bounds.top}px`,
        width: `${w}px`,
        height: `${h}px`,
        outline: w && h ? '1px solid white' : '',
      });
    };
    function finish(selection: RegionSelection | null) {
      if (signal.aborted) return;
      listeners.abort();
      clearTimeout(timeout);
      dialog.close();
      host.remove();
      if (scope[key]?.token === token) delete scope[key];
      resolve(selection);
    }
    const cancel = () => finish(null);
    scope[key] = { token, cancel };
    const timeout = setTimeout(cancel, 5 * 60_000);
    dialog.addEventListener(
      'pointerdown',
      e => {
        if (e.target === cancelButton || e.button !== 0 || !e.isPrimary || start || completing) return;
        e.preventDefault();
        e.stopPropagation();
        start = { ...point(e), pointerId: e.pointerId };
        dialog.setPointerCapture(e.pointerId);
      },
      { signal },
    );
    dialog.addEventListener(
      'pointermove',
      e => {
        if (start?.pointerId === e.pointerId) draw(getRect(e));
      },
      { signal },
    );
    dialog.addEventListener(
      'pointerup',
      e => {
        if (start?.pointerId !== e.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = getRect(e);
        start = undefined;
        if (rect.w < 1 || rect.h < 1) {
          draw({ x: innerWidth / 2, y: innerHeight / 2, w: 0, h: 0 });
          return;
        }
        completing = true;
        const viewport = measure();
        // Keep the dialog present through the click dispatched after pointerup.
        setTimeout(() => finish({ rect, viewport }), 0);
      },
      { signal },
    );
    dialog.addEventListener(
      'lostpointercapture',
      () => {
        start = undefined;
        if (!completing) draw({ x: innerWidth / 2, y: innerHeight / 2, w: 0, h: 0 });
      },
      { signal },
    );
    const consume = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    cancelButton.addEventListener(
      'click',
      event => {
        consume(event);
        cancel();
      },
      { signal },
    );
    for (const type of ['click', 'contextmenu', 'wheel'])
      dialog.addEventListener(type, consume, { signal, passive: false });
    dialog.addEventListener(
      'keydown',
      e => {
        if (e.key === 'Escape') cancel();
        else if (e.key === 'Tab' || (e.target === cancelButton && (e.key === 'Enter' || e.key === ' '))) return;
        consume(e);
      },
      { signal },
    );
    dialog.addEventListener('cancel', cancel, { signal });
    window.addEventListener('pagehide', cancel, { signal });
    const cancelDrag = () => {
      if (start || completing) cancel();
    };
    window.addEventListener('resize', cancelDrag, { signal });
    window.addEventListener('scroll', cancelDrag, { signal, capture: true });
    visualViewport?.addEventListener('resize', cancelDrag, { signal });
    visualViewport?.addEventListener('scroll', cancelDrag, { signal });
    try {
      dialog.showModal();
    } catch (error) {
      reject(error);
      cancel();
    }
  });
}
