// Imported only by the temporary unpacked extension built by background-capture.mjs.
/* global chrome, devicePixelRatio, document, innerHeight, innerWidth, scrollY */
let options = {},
  samples = [],
  shots = 0,
  scrolls = 0,
  release;
const execute = chrome.scripting.executeScript.bind(chrome.scripting);
const send = chrome.debugger.sendCommand.bind(chrome.debugger);
const activate = tabId => chrome.tabs.update(tabId, { active: true });
async function timed(stage, operation, fields = {}) {
  const start = performance.now();
  try {
    return await operation();
  } finally {
    samples.push({ stage, ms: performance.now() - start, ...fields });
  }
}
async function state(tabId) {
  const [page] = await execute({
    target: { tabId },
    func: () => ({
      visibility: document.visibilityState,
      focused: document.hasFocus(),
      y: scrollY,
      h: innerHeight,
      w: innerWidth,
      clientWidth: document.documentElement.clientWidth,
      dpr: devicePixelRatio,
    }),
  });
  const tab = await chrome.tabs.get(tabId);
  const window = await chrome.windows.get(tab.windowId);
  const focusedWindow = await chrome.windows.getLastFocused();
  return {
    ...page.result,
    active: tab.active,
    windowFocused: window.focused,
    windowState: window.state,
    focusedWindowId: focusedWindow.id,
  };
}
chrome.scripting.executeScript = async request => {
  const [stage] = request.args ?? ['permission-probe'];
  const operation = timed(stage, () => execute(request));
  if (stage === 'init' && options.mode === 'immediate') await activate(options.other);
  if (stage === 'scroll' && ++scrolls === 1 && options.mode === 'scroll') await activate(options.other);
  const result = await operation;
  const m = result[0]?.result;
  if (m && typeof m === 'object' && 'innerH' in m) {
    samples.push({ stage: 'geometry', command: stage, y: m.y, h: m.innerH, w: m.innerW });
  }
  return result;
};
chrome.debugger.sendCommand = async (...args) => {
  const [{ tabId }, command] = args;
  if (command !== 'Page.captureScreenshot') return timed(command, () => send(...args));
  const shot = ++shots;
  const fields = await timed('visibility-probe', () => state(tabId));
  samples.push({ stage: 'screenshot-start', shot, ...fields });
  const operation = timed('screenshot', () => send(...args), { shot, ...fields });
  if (options.mode === 'screenshot' && shot === 1) await activate(options.other);
  if (options.mode === 'repeat' && shot <= 6) await activate(shot % 2 ? options.other : tabId);
  if (options.mode === 'window' && shot === 1) await chrome.windows.update(options.otherWindow, { focused: true });
  if (options.mode === 'minimize' && shot === 1)
    await chrome.windows.update(options.sourceWindow, { state: 'minimized' });
  if (options.mode === 'minimize' && shot === 2)
    await chrome.windows.update(options.sourceWindow, { state: 'normal', focused: true });
  const result = await operation;
  if (shot === 2 && ['app', 'stall', 'stall-return', 'cancel', 'timeout', 'navigate', 'close'].includes(options.mode)) {
    const gate = new Promise(resolve => (release = resolve));
    samples.push({ stage: 'gated', shot });
    await timed('injected-stall', () => gate);
  }
  return result;
};
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  if (message.probe === 'configure') {
    options = message.options;
    samples = [];
    shots = scrolls = 0;
    respond(true);
  }
  if (message.probe === 'samples') respond(samples);
  if (message.probe === 'release') {
    release?.();
    release = undefined;
    respond(true);
  }
});
