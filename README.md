# PageScroll Capture

PageScroll is a local-first Chrome extension that captures scrolling webpages, keeps a reusable screenshot library, and exports cropped images or PDFs. It uses native browser APIs rather than a server or cloud screenshot service.

**Version:** 1.0.0 · **Platform:** Chromium / Chrome, Manifest V3 · **Minimum Chrome:** 111

## Quick start (no development tools needed)

1. Extract `PageScroll-Capture-v1.0.0.zip`.
2. Open `chrome://extensions/` in Chrome and enable **Developer mode**.
3. Select **Load unpacked**, then select the extracted `fullpage-capture` folder (the folder containing `manifest.json`).
4. Pin PageScroll, open a normal webpage, and choose **Capture page** from its toolbar popup.
5. Keep the source tab selected while the extension scrolls. Reopen the popup to see progress or stop and keep the captured portion.
6. In the editor, choose a crop, PDF layout and quality. The file-size display is calculated by the same PDF encoder used for download.
7. Choose **View library** from the popup to revisit or delete previous captures.

### Update an existing installation without losing captures

**Do not uninstall PageScroll.** Uninstalling may delete its IndexedDB database.

- Close editor/library tabs and stop any capture first.
- Open your existing unpacked extension directory (see the extension's details on `chrome://extensions/`). Back up the directory and export any important screenshots first.
- Copy the **contents** of the new `fullpage-capture/` directory into the existing directory, replacing matching files. Do not move the existing installation or nest the new directory inside it.
- Click **Reload** on the extension card. Refresh any source webpage and reopen the popup.
- Verify that the extension ID remains the same and that the library opens. If the ID changes, the new extension cannot see the old extension's IndexedDB.

Legacy root-level JS and CSS files from older builds are no longer referenced and may be removed after a successful update. The new manifest, HTML pages, icons, `assets/`, `background/`, `editor/`, `library/`, `popup/`, `shared/`, and `workers/` must remain. The database name and schema are unchanged from earlier builds.

## Version policy

The owner has requested that all builds remain at **1.0.0** until explicitly approving a version change. The manifest, package metadata, popup and library labels use this value; `npm run check` rejects a mismatch. The IndexedDB version is independent and stays unchanged to preserve saved captures.

## Features

- Full-page scrolling capture with support for ordinary pages and large internal scroll containers; Google Docs-specific detection is included.
- Popup controls: capture, library, live progress, stop and retain a partial capture.
- Original screenshot tiles saved in a persistent local library, with thumbnails, search, sort and deletion.
- Native-pixel preview, zoom, crop, and manual crop coordinates.
- PDF layouts: original document pages (1:1), A4, Letter, and a single continuous page.
- Automatic page-edge suggestions plus manual page marking when page detection is unavailable.
- Lossless RGB or three JPEG quality levels, actual encoded PDF byte counts, and PNG export.
- Cancellable background size calculations; PNG and PDF encoding run off the editor UI thread.

## Technology stack

| Layer | Technology |
| --- | --- |
| Language | JavaScript (ES modules, modern ES syntax) |
| UI | Semantic HTML, Tailwind CSS 4.1.10, native DOM APIs |
| Browser integration | Chrome Extensions API, Manifest V3 service worker |
| Image processing | Canvas 2D, OffscreenCanvas, ImageBitmap, Web Workers |
| PDF | Local image-based PDF 1.4 writer, JPEG and Flate RGB streams |
| Storage | IndexedDB, database `pagescroll-local-v1`, store `captures` |
| Development | Node.js 20+ and npm; Node built-in test runner |

No React, bundler, server, external font, CDN, telemetry, API key or runtime npm dependency is required. The warm palette and serif headings retain the earlier editorial design. Captured titles use a Vietnamese-capable system sans-serif stack with normal letter spacing, not the decorative serif. Display and search normalize Unicode to NFC; stored titles are not rewritten. No fonts are downloaded or bundled.

## Interface and accessibility

- Base UI text and controls use 16px; supporting details use at least 14px. Serif is reserved for fixed English headings, and captured Vietnamese titles use a system sans-serif stack.
- Controls use visible borders, 44px minimum target height, distinct primary and destructive treatments, and keyboard-visible focus.
- Below the `lg` breakpoint (1024 CSS pixels), the editor stacks its preview and export tools. The library keeps Open and Delete visible, wraps metadata, and stacks search and actions on small screens. The popup fits its available width.
- Deletion asks for confirmation and preserves downloaded PDF/PNG files. Successful editor deletion returns to the library; failed deletion leaves the record available.
- Responsive styling targets narrow browser windows, browser zoom, and touch-friendly layouts. It does not add extension support to mobile Chrome, which does not run standard desktop extensions. Actual font rendering depends on the device and installed fonts.

## Development

The separate source archive is `PageScroll-Capture-v1.0.0-source.zip`. Extract it and run these commands from the project directory:

```sh
npm install
npm run check
```

`npm install` downloads the pinned Tailwind package and creates a local dependency lockfile. Node.js and npm are only required to change/build the source, not to install the ready-made extension. The fresh registry install was not testable in the restricted build environment; the supplied build was generated using the installed Tailwind 4.1.10 package.

| Command | Purpose |
| --- | --- |
| `npm run build` | Compile Tailwind and copy extension modules/assets into `dist/` |
| `npm test` | Run the automated unit/regression tests |
| `npm run check` | Check source syntax, local imports, manifest assets, tests, and build |

After building, load `dist/` as an unpacked extension or copy its contents into your existing unpacked installation directory. Reload the extension after code changes. Never load the unbuilt `src/` folder because it does not contain generated `assets/app.css`.

`dist/` is generated and should not be edited by hand. `node_modules/` and `dist/` are not part of the source archive. There is one development dependency, pinned in `package.json`. The build script uses Tailwind's compiler API and scans static class strings in the HTML and JavaScript. Keep utility class names as complete literal tokens; avoid assembling utility names dynamically. Dynamic pixel positions and zoom use inline style values, not generated classes.

## Project structure

```text
pagescroll-1.0.0/
├── package.json
├── README.md
├── scripts/
│   ├── build.mjs              # Compile Tailwind, assemble dist/
│   └── check.mjs              # Check syntax and local entry points
├── tests/
│   ├── export-worker.test.js  # Canvas readback and worker regression tests
│   ├── pagination.test.js     # PDF geometry, writer, sizes
│   └── ui.test.js             # Vietnamese text, deletion, responsive contracts
└── src/
    ├── manifest.json
    ├── popup.html
    ├── library.html
    ├── editor.html
    ├── icons/
    ├── background/
    │   ├── index.js           # Capture lifecycle and popup messages
    │   └── page-command.js    # Self-contained script injected into source tab
    ├── popup/
    │   └── index.js           # Toolbar menu and progress polling
    ├── library/
    │   └── index.js           # Search, sorting, rendering and deletion
    ├── editor/
    │   ├── index.js           # Editor state, crop, page marking and actions
    │   ├── preview.js         # Native-pixel tile geometry and preview
    │   ├── size-controller.js # Debounced size calculations and cancellation
    │   └── worker-client.js   # Worker creation and one-shot export requests
    ├── shared/
    │   ├── storage.js         # IndexedDB transactions and record schema
    │   ├── format.js          # Shared formatting and Unicode normalization
    │   ├── delete-action.js   # Confirmed deletion lifecycle
    │   ├── pagination.js      # Pure page geometry
    │   └── pdf-writer.js       # Binary PDF object/xref serialization
    ├── workers/
    │   ├── export.js          # Export worker message dispatcher
    │   ├── raster.js          # Rasterize requested screenshot band
    │   ├── image-encoding.js  # JPEG and streaming lossless RGB compression
    │   └── page-edges.js      # Conservative page-edge suggestions
    └── styles/
        └── tailwind.css       # Design tokens and reusable Tailwind controls
```

### Architecture and data flow

```text
Toolbar popup ── runtime messages ──► MV3 service worker
                                      │ scroll/measure + captureVisibleTab
                                      ▼
                              PNG screenshot tiles
                                      │ saveCapture()
                                      ▼
                               Local IndexedDB
                              ╱               ╲
                       Library page        Editor page
                                               │ crop + layout + quality
                                               ▼
                                      Export Web Worker
                                      ├─ page edge suggestions
                                      ├─ exact PDF size count
                                      ├─ PDF blob
                                      └─ PNG blob
```

The service worker injects a standalone page function using `chrome.scripting.executeScript`; keep its helpers inside `pageCommand`, since Chrome serializes that function and does not serialize its external closure. A capture token prevents different captures from sharing page state. The service worker tracks the scrolling job and restores page styles and scroll position on completion/stop/error. `activeTab` is granted by a user interaction with the toolbar icon; `scripting` enables the injected scroll code. The manifest requests no broad host permissions.

The editor converts CSS-pixel frame metadata into a shared native-pixel tile geometry. The export worker renders only the requested page/crop region rather than assembling one unbounded canvas. Document page rectangles are intersected with the crop, while A4 and Letter split it into bands. The PDF writer accepts the same image descriptors for size-only counting and actual file creation, avoiding independent approximate-size math.

### Canvas2D readback optimization

Previous versions created an ordinary 2D canvas and then performed repeated `getImageData()` calls during lossless RGB compression. Chrome's readback hint must be provided when the context is **first created**, not added afterward.

```js
const context = canvas.getContext('2d', {
  alpha: false,
  willReadFrequently: readback,
});
```

`workers/raster.js` creates a readback-enabled context for lossless export and for size calculations that include lossless encoding. JPEG-only and PNG rasterization do not need that hint. Edge detection already uses a readback-enabled context. The compression path reads 64-row bands to limit transient RGBA allocation. The hint can trade drawing speed for faster CPU readback, so it is not set indiscriminately. The regression tests enforce the first-context rule and compare decompressed RGB bytes.

When cropping, old size calculations are cancelled immediately; a new calculation begins after the drag ends. The editor can request a file directly without waiting for all size calculations. PDF sizing still needs to encode each page for each quality, so very long captures can take time. No fixed speedup is promised.

## Local data and privacy

The extension stores original PNG screenshot blobs, document/page geometry, capture timestamp, title and URL in IndexedDB, in the Chrome profile for this extension's ID. Existing captures are not auto-expired. Opening or downloading a capture does not make a second stored PDF or PNG. Crop edits and manually marked pages are session-only at present; the original tiles stay unchanged. The displayed library size is the sum of image blob sizes, not total database overhead.

PDF/PNG exports are regular browser downloads; deletion from the library does not delete the downloaded files. The library supports deleting one capture or all captures. The editor header also has a labeled Delete capture button; after confirmation and successful deletion it returns to the library. Uninstalling the extension, clearing its browser storage, using a different Chrome profile, or changing the unpacked extension ID can remove access to captures. Export important captures as backups. No network upload, cloud synchronization or analytics is implemented. Browser storage quota and eviction rules still apply.

## Testing and limitations

Automated checks cover PDF pagination, crop intersections, the PDF writer's byte count, unit formatting, repeated pixel readback with the correct first-context option, lossless RGB data, worker messages, and simulated PDF/PNG payload export. An earlier native-canvas integration check encoded real JPEG/PNG data, detected three synthetic document pages, and rendered a three-page lossless PDF with a PDF renderer. This update recovers reliable page rectangles from frame metadata, including older partial captures. It distinguishes missing boundaries, edge detection, and PDF size calculation in the editor.

The export-worker tests use a Canvas API double; they do not simulate the full Chrome extension environment or validate browser-native codec behavior. UI regression tests check Unicode normalization, confirmed deletion ordering, version labels, and static responsive contracts; they do not constitute a rendered browser or mobile-device test. The managed Chromium environment blocked extension loading and local test navigation during development. **Live Chrome toolbar capture, Google Docs, and the visual UI have not been verified for this release.**

Manual smoke-test checklist for a local Chrome installation:

- Load the unpacked extension and check `chrome://extensions/` for errors.
- Capture an ordinary long page; verify no duplicated or missing rows and that scrolling is restored.
- Capture an internal scroll viewer and a paged Google Docs document (both page edges visible).
- Stop midway from the popup; confirm a partial capture is stored and the source scroll position restored.
- Reopen the library after browser restart; search, sort, open, and delete captures.
- Choose original document pagination; review outlines, mark pages manually if required, and verify PDF page count.
- Change quality and crop; confirm size labels match the downloaded PDF byte count (rounded display).
- Export lossless PDF, JPEG-quality PDF, and PNG. Check the editor/worker console for the reported Canvas2D warning.
- Test 320, 375, 768, 1024, and 1440 CSS-pixel widths and 200% browser zoom; check that the main page does not overflow horizontally, controls remain reachable, and only the preview scrolls horizontally at actual-pixel zoom.
- Capture a page titled “Đề MoMo 2026 - Google Tài liệu”; verify stacked Vietnamese diacritics in the popup, library and editor, and search for “Tài liệu”.
- Open a saved capture, cancel deletion once, then confirm; verify return to the library and that downloaded files remain.
- Check keyboard navigation, disabled controls, and loading states.

Capture is limited to 240 visible frames. Chrome-internal pages, the Chrome Web Store, unsupported frames and restricted URLs cannot be captured. Infinite-scroll sites, sticky/fixed elements, virtualized viewers, horizontally clipped documents, lazy content and page changes can cause incomplete results. Original-page mode uses detected or manually marked rectangles; stopped captures can export visible portions of original pages when saved geometry is coherent. If geometry is missing or ambiguous, the editor offers manual marking and an explicit A4 fallback rather than inventing page breaks. It does not recover source paper dimensions or editable text. Lossless export preserves screenshot pixels, not original document vectors. Oversized single canvases may be rejected or downscaled in JPEG modes. Use multipage output for long captures.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Capture stops at one screen | Refresh source page; confirm the document uses a scrollable paged viewer. Try zooming out. |
| Original-page mode has no PDF pages | Wait for Auto-detect to finish; add pages manually or click Use A4 instead. PNG export remains available. |
| Size labels take time | Long images require encoding; adjust the crop or choose a smaller region. You can export before all labels finish. |
| PDF looks soft | Select Lossless and use native-pixel zoom; existing screenshot blur cannot be recovered. |
| Missing library after update | Confirm the same Chrome profile, unpacked path and extension ID. Do not uninstall the original extension. |
| Manifest not found | Select the built folder that directly contains `manifest.json`, not the ZIP or unbuilt source root. |

### Original-page recovery and popup sizing

The toolbar popup uses a fixed 380 CSS-pixel root width rather than a viewport-relative maximum, which can shrink the popup during Chrome’s intrinsic sizing. The menu uses compact descriptions and content-sized height.

`shared/document-pages.js` validates metadata from both capture records and individual frames, deduplicates page tops, rejects missing interior ranges, and clips partially captured pages to the saved image. `shared/capture-warning.js` condenses older warning strings for display. The editor reports edge detection and exact PDF size calculations in a single reserved progress strip, so the controls do not move when work starts or finishes. If detection fails or times out, use manual page outlines or the explicit A4 fallback. Neither mode reconstructs missing pixels. Existing IndexedDB records remain compatible.

Regression tests cover legacy stopped captures, clipped boundaries, missing interior pages, warning copy, and simulated transitions between detection, unavailable geometry, and size results. The version remains **1.0.0**.

### Compact document-page controls

In Original document pages mode, use **Auto-detect** to suggest outlines, **Add page** to draw rectangles in the preview, and the same button (**Done**) to exit manual selection. **Remove last** removes the bottommost outline; **Clear all** removes outlines only, leaving the saved screenshot untouched. Page controls retain their positions even when disabled. The progress track stays in the layout and changes visibility rather than display. PDF and A4 fallback actions occupy the same slot; calculated sizes remain above Download PDF.

For a visual regression check, open a saved capture in Chrome at narrow and desktop widths. Compare the positions of page buttons, quality rows and download actions while starting/completing detection, adding/removing/clearing pages, and during size recalculation. The track and labels should update without moving adjacent controls. Layout changes caused by explicitly selecting a different page layout or resizing the window are expected.

## License

PageScroll is licensed under the [MIT License](LICENSE). Third-party components retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
