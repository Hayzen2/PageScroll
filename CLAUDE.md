# PageScroll

Local-first Chrome extension (Manifest V3): full-page scrolling screenshots, a local library, crop, and PDF/PNG export. Strict TypeScript compiled to native ES modules, Tailwind CSS 4, IndexedDB, Canvas and Web Workers. No backend, no runtime npm dependencies.

## Commands

| Command                                   | Use                                                                                    |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| `npm run check`                           | Lint, format check, build, validate `dist/`, unit tests. Run before calling work done. |
| `npm run typecheck`                       | Types for `src/`, `scripts/`, `tests/` and `e2e/`                                      |
| `npm run lint` / `npm run lint:fix`       | ESLint (flat config, typescript-eslint)                                                |
| `npm run format` / `npm run format:check` | Prettier                                                                               |
| `npm test`                                | Unit tests only (Node test runner)                                                     |
| `npm run test:e2e`                        | Build, then Playwright browser tests (needs `npx playwright install chromium` once)    |

Run a single browser test: `npx playwright test --project=desktop e2e/library.spec.ts -g "search"`.

## Layout

- `src/popup*`, `src/library*`, `src/editor*`: the three views. Each has `elements.ts` mapping element ids to DOM types; add new ids there.
- `src/background/`: capture engine (service worker, CDP screenshots). `src/workers/`: raster, page detection, PDF export.
- `src/shared/`: storage, formatting, deletion lifecycle, the confirm dialog. `src/styles/tailwind.css`: design tokens and component classes.
- `tests/`: unit tests. `e2e/`: Playwright, with `fixtures.ts` providing the `chrome.*` stand-in, IndexedDB delay/failure injection, `seed()` for real captures, `cls()` and `expectNoHorizontalOverflow()`.
- `dist/` and `.build/` are generated. Never edit them.

## Hard rules

- **Nothing leaves the browser.** No network requests, remote fonts, CDNs, analytics or telemetry. Assets (including fonts) are bundled locally.
- **Keep the release at 1.0.0** in `manifest.json`, `package.json` and the `data-app-version` labels until the owner asks for a change. `scripts/check.ts` enforces it.
- **No runtime dependencies.** Dev dependencies need a reason; add a line for anything bundled to `THIRD_PARTY_NOTICES.md`.
- **Import specifiers end in `.js`** in TypeScript sources: Chrome runs the emitted ES modules directly.
- **Do not widen permissions** in `manifest.json` (no all-sites host permission).
- Treat page titles and URLs as user data: render with `textContent`, never `innerHTML`. Normalize display text with `displayTitle()` / `searchKey()` (NFC) so Vietnamese titles render and search correctly.
- Deletions go through `deleteWithConfirmation()` with `confirmDialog()`; never report success before storage completes.

## Styling

- Tailwind classes must be **complete static strings** in HTML or TS. The build scans for them, so never build class names by concatenation.
- Use the tokens in `tailwind.css` (`bench`, `surface`, `sunken`, `ink`, `muted`, `line`, `edge`, `mark`, `guide`, `danger`, `caution`, `chrome`). No raw hex in markup or TS.
- Colour roles: `mark` (process magenta) is only for what the person acts on: primary action, crop selection, chosen option. `guide` (non-photo blue) is for page outlines. `danger` is for deletion and for errors only, always with an icon or text; never for routine actions such as Stop. Flat colour; no gradients, glows or glassmorphism.
- Reuse the component classes: `btn` + `btn-primary | btn-secondary | btn-quiet | btn-danger | btn-chrome`, `field`, `icon`, `skeleton`, `slot`, `section-title`. Component classes cannot take Tailwind variants (`max-sm:btn-icon` does nothing); write the utilities instead.
- Dark mode is CSS-only via `prefers-color-scheme`. Add a dark value for any new colour token.
- Text is at least `text-sm` (14px). `text-xs` and 10–13px sizes are rejected by the unit tests.
- Icons are inline SVG at 24×24 with `class="icon"` and `aria-hidden="true"`. No emoji as icons.

## Layout stability (required)

- Status text goes in a fixed-height `.slot` (single line, truncates, full text in `title`). Do not toggle `hidden` on status lines; change their text.
- Progress bars keep their space: toggle visibility (`setProgress`), animate with `transform`, never width.
- Buttons whose label changes stack every label in one grid cell and swap them with `group-aria-pressed:` / `group-aria-busy:`, so the width never changes. Do not set `textContent` on those buttons.
- Alternatives that replace each other (e.g. Download PDF / Use A4 instead) share one grid cell of fixed height.
- Right-aligned dynamic text needs a fixed-width box, or its left edge moves when the text changes.
- Async content gets a skeleton matching the final geometry. Never show an empty state while the first load is pending. Background refreshes keep current content.
- Media get explicit dimensions or `aspect-ratio`.

## Accessibility

- Keyboard reaches everything in visual order. Visible focus everywhere (white ring inside `.chrome`, magenta elsewhere).
- Icon-only buttons need `aria-label`. Live updates use `<output>` or `aria-live="polite"`.
- Touch targets are 40px, 44px on coarse pointers (the `btn`/`field` classes handle it).
- Never convey state by colour alone.

## Definition of done

1. `npm run check` passes and `npm run typecheck` is clean.
2. UI changes: `npm run test:e2e` passes, and you have looked at the screenshots in `e2e-screens/` at mobile and desktop sizes, not just the assertions.
3. New UI states (loading, empty, error, retry, disabled) have e2e coverage, including a layout-shift check where content changes.
4. User-visible behaviour changes are reflected in `README.md`.

## Writing UI copy

Sentence case, plain verbs, and buttons that say what happens ("Delete capture", not "OK"). Errors say what went wrong and what to do next. Keep the same name for an action across the flow.
