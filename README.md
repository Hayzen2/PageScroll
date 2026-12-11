<h1 align="center">
  <img src="src/icons/pagescroll.svg" alt="PageScroll logo" width="64">
  <br>
  PageScroll
</h1>

Capture full webpages, crop what you need, and export to PDF or PNG. PageScroll keeps your screenshots in a local library so you can revisit them anytime.

**Version:** 1.0.0 · **Status:** In active development · **License:** MIT

## ✨ Features

- Full-page scrolling capture, including internal scroll areas and Google Docs.
- Visible-area capture for a single screen at the current scroll position.
- Region capture for saving a selected rectangle directly from the page.
- Capture while browsing other tabs; stop to save and open the captured portion.
- Recover partial captures from periodically saved frames when a browser or extension restart interrupts capture.
- Crop, zoom, and detect or manually select document pages.
- Draw solid redactions in the editor and apply them to PNG and PDF exports. The original capture is stored locally in the library.
- Use **Edit redactions** to select a box, change its pixel coordinates, or remove it.
- Export as PNG or PDF (original paper pages, content blocks, A4, Letter, or one long page).
- Cancel an export in progress. Tall PNG exports download as a ZIP of numbered, full-resolution parts.
- Use **Copy PNG** to put the current crop and its redactions on the clipboard.
- Choose image quality and see the calculated PDF size before downloading.
- Search, sort, reopen, and delete captures in your local library.
- Back up and restore the library locally, including original screenshots and saved edits.
- Responsive interface with Vietnamese text support.

## 🛠 Getting started

**Requirements:** Chrome 118+, Node.js 20+ and npm (for development).

From the project directory, run:

```bash
npm install
npm run build
```

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `dist/` folder.
3. Pin PageScroll, open a webpage, and choose **Capture full page**, **Capture visible area**, or **Capture region**. For region capture, drag over the area to save or press Esc to cancel.
4. When the capture finishes, choose **Open library** if you are on another tab. The toolbar shows a check mark for up to 10 seconds when it is saved. To stop a scrolling capture early, use **Stop and save** or **Cancel** in Chrome’s debugging banner. Both open the saved portion in the editor, even from another tab, if at least one screenshot was collected.

If you already have a built extension, load the extracted folder containing `manifest.json` instead. No Node.js installation is needed.

## Development

Built with strict TypeScript (compiled to native JavaScript ES modules), HTML, Tailwind CSS 4, and Chrome Manifest V3. IndexedDB handles storage; Canvas and Web Workers handle image processing and exports. No backend or runtime npm dependencies are required.

| Command                | Description                                                            |
| ---------------------- | ---------------------------------------------------------------------- |
| `npm run build`        | Build the extension into `dist/`                                       |
| `npm run typecheck`    | Check TypeScript without emitting files                                |
| `npm test`             | Compile and run automated tests                                        |
| `npm run lint`         | Lint with ESLint                                                       |
| `npm run format`       | Format with Prettier (`format:check` to verify only)                   |
| `npm run check`        | Lint, check formatting, build, validate extension files, and run tests |
| `npm run test:e2e`     | Build, then run the Playwright browser tests                           |
| `npm run test:capture` | Build, then run headed Chromium capture and pixel-integrity tests      |

```text
src/
├── background/   # Capture engine
├── editor/       # Crop and export controls
├── library/      # Saved captures
├── popup/        # Toolbar menu
├── shared/       # Storage and utilities
├── workers/      # Image processing and PDF export
├── types/        # Capture, worker and Chrome API contracts
└── styles/       # Tailwind design system
scripts/          # Build and validation
tests/           # Automated tests
```

### Browser tests

The Playwright suite in `e2e/` checks the popup, library and editor in Chromium at desktop (1280px) and mobile (375px) sizes, plus a responsive sweep from 320px to 1920px. It covers loading, empty, error and retry states, slow storage, layout shifts (via `PerformanceObserver`), horizontal overflow, dialogs, keyboard order, long content, downloads and dark mode. The extension pages are served from `dist/` with a small `chrome.*` stand-in, and captures are real PNG frames written to IndexedDB. One smoke test loads the actual unpacked build from `dist/`.

```bash
npx playwright install chromium   # once
npm run test:e2e                  # build, then run all browser tests
npx playwright test --project=desktop e2e/library.spec.ts   # one file, one size
npx playwright show-report        # open the last HTML report
```

Failures keep a screenshot and a trace in `test-results/`. Review screenshots for every page and width are written to `e2e-screens/`.

```bash
npm run test:capture
npm run test:capture -- foreground:10000 repeat:10000 cancel:10000
```

The capture suite launches a headed Chromium process with a temporary profile and normal background rendering settings. Its test copy grants script access to loopback fixtures so it can start captures without clicking the toolbar. It uses the real debugger, page script, storage, preview and export rasterizer. The runner reports tab visibility, selection, window focus and stage timings, and checks row order, dimensions, sticky content, and a lazy-loaded marker on 10,000, 40,000 and 60,000 CSS-pixel fixtures. The full run can take several minutes. Set `CAPTURE_CHROMIUM` to select a Chromium or Chrome for Testing executable, or `CAPTURE_TRACE=1` to print individual events.

On Windows, `npm run test:capture -- app:10000` checks focus transfer to a temporary desktop app. Run it on an interactive desktop that permits the app to take focus.

Edit `src/`, rebuild, then reload the extension in Chrome. Do not edit `dist/` directly. TypeScript sources use `.js` import specifiers because Chrome runs the emitted ES modules. The local Chrome API declarations cover only APIs used by PageScroll. The single icon source is `src/icons/pagescroll.svg`; the build generates the PNG sizes required by Chrome using sharp (development only).

## 🔒 Local storage and privacy

Captures, page titles, and URLs are stored in your browser using IndexedDB. Nothing is uploaded by PageScroll. Captures remain until deleted or browser storage is cleared. Reopening a capture restores its crop, selected pages, PDF layout, and image quality.

Use **Back up library** to download a `.pagescroll` file and **Restore backup** to add its captures to a library. The backup contains original screenshots and their saved redaction settings. Keep the file private if the source captures contain sensitive information.

When updating, replace the files in the same extension directory and reload it. Do not uninstall it or change its ID if you want to keep your library. Downloaded PDFs and PNGs are separate files.

The `debugger` permission is required for tab-specific screenshots. Chrome displays its own debugging banner while a capture is running. PageScroll attaches only to the user-selected tab, requests PNG screenshots, and detaches when the job ends. `activeTab` and `scripting` are used for scrolling and measuring the same document. No all-sites host permission is required.

## Content blocks

Choose **Content blocks · 1 per page** for vertically stacked images or question panels. Auto-detect scans the current crop for whitespace between blocks, not paper edges. Review the outlines before exporting; use Add page, Remove last or Clear all to adjust them. Detection is visual, so adjacent images without a gap or images containing large white bands may need manual selection.

## Known limitations

- Restricted Chrome pages cannot be captured. Keep the source tab open; navigation, closing the tab or browser policies can interrupt a capture. Collected frames are saved when possible. Cancelling before the first screenshot leaves no saved capture.
- Background rendering may be slower or incomplete on dynamic or lazy-loaded pages; verify the result in the library.
- Google Docs page detection works best with both page edges visible. Use manual selection or A4 if detection fails.
- PDFs contain screenshot images, not editable text. Lossless export cannot restore missing detail.
- Chrome can delay screenshots when a tab or window is in the background. You can stop while a screenshot is pending. If one screenshot attempt takes three minutes, the capture ends and any collected portion is marked as interrupted.

## License

Released under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependency licenses.
