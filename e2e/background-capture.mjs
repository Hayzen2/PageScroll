/* global chrome, document, getComputedStyle, location, scrollTo, scrollY */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const scenarios = process.argv.slice(2);
if (!scenarios.length)
  scenarios.push(
    'foreground:10000',
    'immediate:10000',
    'scroll:40000',
    'screenshot:60000',
    'repeat:10000',
    'window:10000',
    'minimize:10000',
    'stall-return:10000',
    'cancel:10000',
    'navigate:10000',
    'close:10000',
    'foreground:10000',
  );
const work = await mkdtemp(path.join(tmpdir(), 'pagescroll-capture-'));
const profile = path.join(work, 'profile');
const extension = path.join(work, 'extension');
const server = createServer((request, response) => {
  const height = Number(request.url.match(/^\/source\/(\d+)/)?.[1]);
  if (request.url === '/lazy.svg') {
    response.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    return response.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="#de71ab"/></svg>',
    );
  }
  response.setHeader('Content-Type', 'text/html');
  if (!height) return response.end('<body style="background:#ff00ff">Other tab</body>');
  const color = index => [
    24 + 30 * (index % 8),
    24 + 30 * (Math.floor(index / 8) % 8),
    24 + 30 * Math.floor(index / 64),
  ];
  const stripes = Array.from(
    { length: height / 20 },
    (_, index) =>
      `<section style="background:rgb(${color(index % 512)});--marker:rgb(${color(Math.floor(index / 512))})">${index}</section>`,
  ).join('');
  response.end(
    `<!doctype html><title>Capture ${height}</title><style>body{margin:0}section{height:20px;padding-left:8px;position:relative}section::after{content:"";position:absolute;inset:0 25% 0 55%;background:var(--marker)}aside{position:sticky;top:0;float:right;z-index:1;width:60px;height:60px;background:#f0c11a}img{position:absolute;top:${height - 180}px;right:0}</style><aside>Sticky</aside>${stripes}<img loading="lazy" src="/lazy.svg" width="60" height="60">
<script>
globalThis.animationFrameWaits = [];
let requestPending = false;
addEventListener('scroll', () => {
  if (requestPending) return;
  requestPending = true;
  const start = performance.now();
  requestAnimationFrame(() => {
    animationFrameWaits.push(performance.now() - start);
    requestPending = false;
  });
});
</script>`,
  );
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

async function until(check, timeout = 20000) {
  const end = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(100);
  } while (Date.now() < end);
  throw new Error(`Condition not reached within ${timeout} ms`);
}

let browser, socket, cdp;
try {
  await cp(path.resolve(process.env.CAPTURE_BUILD || 'dist'), extension, { recursive: true });
  await mkdir(profile);
  const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
  // This isolated fixture uses the real message path without a physical toolbar click.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  manifest.background.service_worker = 'probe-entry.js';
  const { publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
  });
  manifest.key = publicKey.toString('base64');
  const extensionId = createHash('sha256')
    .update(publicKey)
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, ch => String.fromCharCode(97 + parseInt(ch, 16)));
  await writeFile(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  await cp(new URL('capture-probe.mjs', import.meta.url), path.join(extension, 'capture-probe.js'));
  await writeFile(
    path.join(extension, 'probe-entry.js'),
    "import './capture-probe.js';\nimport './background/index.js';\n",
  );
  browser = spawn(
    process.env.CAPTURE_CHROMIUM || chromium.executablePath(),
    [
      `--user-data-dir=${profile}`,
      `--load-extension=${extension}`,
      '--remote-debugging-port=0',
      `--disable-extensions-except=${extension}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1000,780',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  browser.on('error', error => console.error(error));
  const [port, endpoint] = (
    await until(async () => {
      if (browser.exitCode !== null) throw new Error(`Chromium exited with ${browser.exitCode}`);
      return readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
    })
  )
    .trim()
    .split(/\r?\n/);
  socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  socket.addEventListener('message', event => {
    const response = JSON.parse(event.data);
    pending.get(response.id)?.(response);
  });
  socket.addEventListener('close', () => {
    for (const respond of pending.values()) respond({ error: { message: 'Chromium closed the protocol connection' } });
  });
  let nextId = 0;
  cdp = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(
        () => {
          pending.delete(id);
          reject(new Error(`${method} did not return`));
        },
        method === 'Runtime.evaluate' ? 120000 : 20000,
      );
      pending.set(id, response => {
        pending.delete(id);
        clearTimeout(timeout);
        if (response.error) reject(new Error(JSON.stringify(response.error)));
        else resolve(response.result);
      });
      socket.send(JSON.stringify({ id, sessionId, method, params }));
    });
  const version = await cdp('Browser.getVersion');
  console.log(version.product);
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const navigation = await cdp('Page.navigate', { url: `chrome-extension://${extensionId}/popup.html` }, sessionId);
  if (navigation.errorText) throw new Error(navigation.errorText);
  // No DevTools client attaches to the captured tab or the service worker.
  const evaluate = async (fn, ...args) => {
    const result = await cdp(
      'Runtime.evaluate',
      { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (result.exceptionDetails) throw new Error(result.result.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await until(() =>
    evaluate(() => location.protocol === 'chrome-extension:' && document.readyState === 'complete').catch(error => {
      if (!error.message.includes('Cannot find default execution context')) throw error;
      return false;
    }),
  );
  const message = value => evaluate(value => chrome.runtime.sendMessage(value), value);
  const other = await evaluate(url => chrome.tabs.create({ url, active: false }), `${origin}/other`);
  let failures = 0;
  for (const [index, scenario] of scenarios.entries()) {
    const [mode, size = '10000'] = scenario.split(':');
    if (mode === 'app' && process.platform !== 'win32') throw new Error('The app-switch fixture requires Windows');
    const url = `${origin}/source/${size}?run=${index}`;
    const source = await evaluate(url => chrome.tabs.create({ url, active: true }), url);
    const secondWindow =
      mode === 'window'
        ? await evaluate(url => chrome.windows.create({ url, focused: false }), `${origin}/other`)
        : null;
    let desktopApp;
    try {
      await until(() => evaluate(async id => (await chrome.tabs.get(id)).status === 'complete', source.id));
      await evaluate(
        async id => chrome.scripting.executeScript({ target: { tabId: id }, func: () => scrollTo(0, 120) }),
        source.id,
      );
      await message({
        probe: 'configure',
        options: {
          mode,
          other: other.id,
          sourceWindow: source.windowId,
          otherWindow: secondWindow?.id,
        },
      });
      const start = Date.now();
      const started = await message({ type: 'start', tabId: source.id });
      assert.ok(started.ok && started.running, JSON.stringify(started));
      const temporaryStall = mode === 'stall' || mode === 'stall-return';
      const gated = temporaryStall || ['app', 'cancel', 'timeout', 'navigate', 'close'].includes(mode);
      let stoppedAt;
      if (gated) {
        await until(async () => (await message({ probe: 'samples' })).some(s => s.stage === 'gated'), 200000);
        if (mode === 'app') {
          // This private window represents a genuine non-browser foreground app.
          desktopApp = spawn(
            'powershell.exe',
            [
              '-NoProfile',
              '-STA',
              '-Command',
              `$ErrorActionPreference = 'Stop'
             Add-Type -AssemblyName System.Windows.Forms
             $form = New-Object System.Windows.Forms.Form
             $form.Text = 'PageScroll test window'
             $form.Width = 640
             $form.Height = 480
             $form.TopMost = $true
             $form.Add_Shown({
               $form.Activate()
               [void] ((New-Object -ComObject WScript.Shell).AppActivate($PID))
             })
             [void] $form.ShowDialog()`,
            ],
            { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
          );
          desktopApp.on('error', error => console.error(error));
          desktopApp.stderr.on('data', chunk => process.stderr.write(chunk));
          await until(async () => {
            if (desktopApp.exitCode !== null)
              throw new Error(`Desktop test app exited with code ${desktopApp.exitCode}`);
            return evaluate(async id => !(await chrome.windows.get(id)).focused, source.windowId);
          });
          await message({ probe: 'release' });
        } else {
          await evaluate(id => chrome.tabs.update(id, { active: true }), other.id);
        }
        if (temporaryStall) {
          await until(async () => {
            const samples = await message({ probe: 'samples' });
            return (
              samples.slice(samples.findIndex(s => s.stage === 'gated') + 1).filter(s => s.stage === 'keepalive')
                .length >= 7
            );
          }, 50000);
          if (mode === 'stall-return') {
            const background = await evaluate(async id => {
              const [page] = await chrome.scripting.executeScript({
                target: { tabId: id },
                func: () => ({ visibility: document.visibilityState, focused: document.hasFocus() }),
              });
              return { ...page.result, active: (await chrome.tabs.get(id)).active };
            }, source.id);
            assert.equal(background.active, false);
            assert.equal(background.focused, false);
            console.log(JSON.stringify({ scenario, backgroundDuringStall: background }));
            await evaluate(id => chrome.tabs.update(id, { active: true }), source.id);
          }
          await message({ probe: 'release' });
        }
        if (mode === 'cancel') {
          stoppedAt = Date.now();
          await message({ type: 'stop' });
        }
        if (mode === 'navigate')
          await evaluate((id, url) => chrome.tabs.update(id, { url }), source.id, `${origin}/other`);
        if (mode === 'close') await evaluate(id => chrome.tabs.remove(id), source.id);
      }
      const status = await until(
        async () => {
          const current = await message({ type: 'status' });
          return current.ok && !current.running && current;
        },
        mode === 'cancel' ? 7000 : Math.max(240000, Number(size) * 10),
      );
      const elapsed = Date.now() - start;
      const stopMs = stoppedAt ? Date.now() - stoppedAt : undefined;
      if (gated && !temporaryStall) await message({ probe: 'release' });
      const samples = await message({ probe: 'samples' });
      const durations = Object.fromEntries(
        [...new Set(samples.filter(s => 'ms' in s).map(s => s.stage))].map(stage => {
          const values = samples
            .filter(s => s.stage === stage)
            .map(s => Math.round(s.ms))
            .sort((a, b) => a - b);
          return [stage, { count: values.length, median: values[Math.floor(values.length / 2)], max: values.at(-1) }];
        }),
      );
      const states = [
        ...new Set(
          samples
            .filter(s => s.stage === 'screenshot')
            .map(
              s =>
                `${s.visibility}/${s.active}/${s.windowFocused}/${s.windowState}/${s.focusedWindowId}/documentFocus=${s.focused}`,
            ),
        ),
      ];
      console.log(JSON.stringify({ scenario, elapsed, stopMs, status, durations, states }));
      if (process.env.CAPTURE_TRACE) console.log(JSON.stringify(samples));
      if (['close', 'navigate', 'cancel', 'timeout'].includes(mode)) {
        const saved = await evaluate(async url => {
          const { listCaptures } = await import('/shared/storage.js');
          return (await listCaptures()).find(r => r.url === url)?.warning;
        }, url);
        assert.match(saved || status.notice, mode === 'cancel' ? /stopped/i : /interrupted|failed/i);
        const attached = await evaluate(
          async id => (await chrome.debugger.getTargets()).some(target => target.tabId === id && target.attached),
          source.id,
        );
        assert.equal(attached, false);
        continue;
      }
      const view = samples.find(s => s.stage === 'screenshot-start');
      const integrity = await evaluate(verifyCapture, url, Number(size), view);
      console.log(JSON.stringify({ scenario, integrity }));
      assert.equal(integrity.warning, '');
      assert.equal(integrity.height, Number(size));
      assert.equal(integrity.firstMismatch, -1, 'stitched rows must match the source stripes');
      assert.equal(integrity.width, integrity.expectedWidth);
      assert.equal(integrity.nativeHeight, integrity.expectedHeight);
      assert.equal(integrity.stickyRows, 60);
      assert.equal(integrity.lazyRows, 60);
      const restored = await evaluate(
        async id =>
          (
            await chrome.scripting.executeScript({
              target: { tabId: id },
              func: () => ({ y: scrollY, sticky: getComputedStyle(document.querySelector('aside')).position }),
            })
          )[0].result,
        source.id,
      );
      assert.deepEqual(restored, { y: 120, sticky: 'sticky' });
      const animationFrameWaits = await evaluate(
        async id =>
          (
            await chrome.scripting.executeScript({
              target: { tabId: id },
              world: 'MAIN',
              func: () => globalThis.animationFrameWaits,
            })
          )[0].result,
        source.id,
      );
      if (animationFrameWaits.length) {
        const ordered = animationFrameWaits.map(Math.round).sort((a, b) => a - b);
        console.log(
          JSON.stringify({
            scenario,
            nextAnimationFrameMs: {
              count: ordered.length,
              median: ordered[Math.floor(ordered.length / 2)],
              max: ordered.at(-1),
            },
          }),
        );
      }
      const switchesTab = ['immediate', 'screenshot', 'scroll', 'stall'].includes(mode);
      if (switchesTab || mode === 'repeat')
        assert.ok(
          samples.some(s => s.stage === 'screenshot-start' && s.active === false && s.focused === false),
          'source must lose selection and document focus',
        );
      if (switchesTab || mode === 'repeat' || mode === 'stall-return') {
        const expectedActive = switchesTab ? other.id : source.id;
        const active = await evaluate(
          async id => (await chrome.tabs.query({ active: true, windowId: id }))[0]?.id,
          source.windowId,
        );
        assert.equal(active, expectedActive, 'capture must not change the selected tab');
      }
      if (mode === 'window' || mode === 'app')
        assert.ok(
          states.some(s => s.includes('/true/false/')),
          'source window must lose focus',
        );
      if (mode === 'minimize')
        assert.ok(
          states.some(s => s.includes('/minimized/')),
          'source window must be minimized',
        );
    } catch (error) {
      failures++;
      console.error(scenario, error);
      if (socket.readyState !== WebSocket.OPEN) throw error;
      if (process.env.CAPTURE_TRACE) console.log(JSON.stringify((await message({ probe: 'samples' })).slice(-15)));
      if ((await message({ type: 'status' })).running) {
        await message({ type: 'stop' });
        await until(async () => !(await message({ type: 'status' })).running, 12000);
      }
      await message({ probe: 'release' });
    } finally {
      desktopApp?.kill();
      if (socket.readyState === WebSocket.OPEN) {
        if (mode === 'minimize')
          await evaluate(id => chrome.windows.update(id, { state: 'normal', focused: true }), source.windowId);
        if (secondWindow) await evaluate(id => chrome.windows.remove(id), secondWindow.id);
        await evaluate(id => chrome.tabs.remove(id).catch(() => {}), source.id);
      }
    }
  }
  console.log(`${scenarios.length - failures}/${scenarios.length} headed scenarios passed`);
  if (failures) process.exitCode = 1;
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    await cdp?.('Browser.close').catch(() => {});
    socket.close();
  }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise(resolve => browser.once('exit', resolve)), delay(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  server.close();
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}

async function verifyCapture(url, height, view) {
  const { listCaptures, getCapture } = await import('/shared/storage.js');
  const { buildPreview } = await import('/editor/preview.js');
  const { raster } = await import('/workers/raster.js');
  const summary = (await listCaptures()).find(r => r.url === url);
  if (!summary) throw new Error('Capture did not save a record');
  const record = await getCapture(summary.id);
  const start = performance.now();
  let decodeMs = 0;
  const decode = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (...args) => {
    const t = performance.now();
    try {
      return await decode(...args);
    } finally {
      decodeMs += performance.now() - t;
    }
  };
  const { tiles, W, H } = await buildPreview(record, document.createElement('div'));
  const previewMs = Math.round(performance.now() - start);
  const previewDecodeMs = Math.round(decodeMs);
  const expectedWidth = Math.round(view.clientWidth * view.dpr);
  const expectedHeight = Math.round(height * view.dpr);
  const matches = (pixel, index, r, g, b, tolerance = 2) =>
    Math.abs(pixel[index] - r) <= tolerance &&
    Math.abs(pixel[index + 1] - g) <= tolerance &&
    Math.abs(pixel[index + 2] - b) <= tolerance;
  let firstMismatch = -1,
    mismatchColor,
    stickyRows = 0,
    lazyRows = 0;
  const stitchStart = performance.now();
  const matchesMarker = (pixel, i, marker) =>
    matches(
      pixel,
      i,
      24 + 30 * (marker % 8),
      24 + 30 * (Math.floor(marker / 8) % 8),
      24 + 30 * Math.floor(marker / 64),
      10,
    );
  // Use the production export rasterizer in bands, including at >32k rows.
  for (let y = 0; y < H; y += 2048) {
    const h = Math.min(2048, H - y);
    const canvas = await raster(tiles, W, 0, y, W, h, 1, { readback: true });
    const ctx = canvas.getContext('2d');
    const pixels = ctx.getImageData(Math.floor(W / 3), 0, 1, h).data;
    const secondMarker = ctx.getImageData(Math.floor((W * 2) / 3), 0, 1, h).data;
    const edge = ctx.getImageData(W - 12, 0, 1, h).data;
    for (let row = 0; row < h; row++) {
      const i = row * 4;
      const marker = Math.floor(((y + row) * record.height) / H / 20);
      if (
        firstMismatch < 0 &&
        !(matchesMarker(pixels, i, marker % 512) && matchesMarker(secondMarker, i, Math.floor(marker / 512)))
      ) {
        firstMismatch = y + row;
        mismatchColor = Array.from(pixels.slice(i, i + 3));
      }
      if (matches(edge, i, 240, 193, 26)) stickyRows++;
      if (matches(edge, i, 222, 113, 171)) lazyRows++;
    }
    canvas.width = canvas.height = 1;
  }
  globalThis.createImageBitmap = decode;
  return {
    width: W,
    expectedWidth,
    expectedHeight,
    height: record.height,
    nativeHeight: H,
    requested: height,
    frames: record.frames.length,
    warning: record.warning,
    firstMismatch,
    mismatchColor,
    stickyRows: Math.round((stickyRows * record.height) / H),
    lazyRows: Math.round((lazyRows * record.height) / H),
    previewMs,
    previewDecodeMs,
    rasterMs: Math.round(performance.now() - stitchStart),
    rasterDecodeMs: Math.round(decodeMs) - previewDecodeMs,
  };
}
