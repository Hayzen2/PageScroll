<p align="center">
  <a href="../../releases/tag/v1.0.0-beta.1">
    <img src="https://img.shields.io/badge/Download_PageScroll-v1.0.0--beta.1-9d4c35?style=for-the-badge&logo=github&logoColor=white" alt="Download PageScroll" height="40">
  </a>
</p>
<p align="center">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT License">
  </a>
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Tailwind_CSS-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
</p>
<h1 align="center">
  <img src="src/icons/48.png" alt="PageScroll logo" width="64">
  <br>
  PageScroll
</h1>

Capture full webpages, crop what you need, and export to PDF or PNG. PageScroll keeps your screenshots in a local library so you can revisit them anytime.

**Version:** 1.0.0 · **Status:** In active development · **License:** MIT

## ✨ Features

- Full-page scrolling capture, including internal scroll areas and Google Docs.
- Capture while browsing other tabs; stop at any time to save the captured portion.
- Crop, zoom, and detect or manually select document pages.
- Export as PNG or PDF (original paper pages, content blocks, A4, Letter, or one long page).
- Choose image quality and see the calculated PDF size before downloading.
- Search, sort, reopen, and delete captures in your local library.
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
3. Pin PageScroll, open a webpage, and choose **Capture page**. You can switch tabs during capture.
4. When the capture finishes, open **View library** if you are on another tab. The toolbar shows a check mark when it is saved.

If you already have a built extension, load the extracted folder containing `manifest.json` instead. No Node.js installation is needed.

## Development

Built with strict TypeScript (compiled to native JavaScript ES modules), HTML, Tailwind CSS 4, and Chrome Manifest V3. IndexedDB handles storage; Canvas and Web Workers handle image processing and exports. No backend or runtime npm dependencies are required.

| Command | Description |
| --- | --- |
| `npm run build` | Build the extension into `dist/` |
| `npm run typecheck` | Check TypeScript without emitting files |
| `npm test` | Compile and run automated tests |
| `npm run check` | Build, validate extension files, and run tests |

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

Edit `src/`, rebuild, then reload the extension in Chrome. Do not edit `dist/` directly. TypeScript sources use `.js` import specifiers because Chrome runs the emitted ES modules. The local Chrome API declarations cover only APIs used by PageScroll.

## 🔒 Local storage and privacy

Captures, page titles, and URLs are stored in your browser using IndexedDB. Nothing is uploaded by PageScroll. Captures remain until deleted or browser storage is cleared; crop edits and manually selected pages are session-only.

When updating, replace the files in the same extension directory and reload it. Do not uninstall it or change its ID if you want to keep your library. Downloaded PDFs and PNGs are separate files.

The `debugger` permission is required for tab-specific screenshots. Chrome displays its own debugging banner while a capture is running. PageScroll attaches only to the user-selected tab, requests PNG screenshots, and detaches when the job ends. `activeTab` and `scripting` are used for scrolling and measuring the same document. No all-sites host permission is required.

## Content blocks

Choose **Content blocks · 1 per page** for vertically stacked images or question panels. Auto-detect scans the current crop for whitespace between blocks, not paper edges. Review the outlines before exporting; use Add page, Remove last or Clear all to adjust them. Detection is visual, so adjacent images without a gap or images containing large white bands may need manual selection.

## Known limitations

- Restricted Chrome pages cannot be captured. Keep the source tab open; navigation, closing the tab, browser policies or cancelling the debugging banner can interrupt a capture. Collected frames are saved when possible.
- Background rendering may be slower or incomplete on dynamic or lazy-loaded pages; verify the result in the library.
- Google Docs page detection works best with both page edges visible. Use manual selection or A4 if detection fails.
- PDFs contain screenshot images, not editable text. Lossless export cannot restore missing detail.
- Background capture uses Chrome DevTools Protocol (CDP); full installed-extension and live Google Docs integration are still being tested.

## License

Released under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependency licenses.
