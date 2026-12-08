# Third-party notices

PageScroll's original project code is offered under the MIT License (see [LICENSE](LICENSE)). Third-party material retains its own copyright and license notices.

## Tailwind CSS

- Component: Tailwind CSS, version 4.1.10
- Copyright: Tailwind Labs, Inc.
- License: MIT
- Project: https://github.com/tailwindlabs/tailwindcss
- Full license text: [TAILWIND-LICENSE.txt](TAILWIND-LICENSE.txt)

Tailwind CSS is a development dependency used to compile the extension's stylesheet. The generated stylesheet includes Tailwind CSS material. Retain the original Tailwind license text in both the source and distributed extension.

## Be Vietnam Pro

- Component: Be Vietnam Pro typeface, weights 400, 500 and 600 (WOFF2 via `@fontsource/be-vietnam-pro` 5.3.1)
- Copyright: 2021 The Be Vietnam Pro Project Authors
- License: SIL Open Font License, Version 1.1
- Project: https://github.com/bettergui/BeVietnamPro
- Full license text: `BE-VIETNAM-PRO-LICENSE.txt` in the built extension (copied from the npm package)

The font files are bundled in the extension under `assets/fonts/` and loaded locally. They are not sold separately and are not modified.

## Development-only tooling

- Playwright (`@playwright/test` 1.65.2) — Apache-2.0; https://playwright.dev (browser tests only)
- sharp 0.34.1 — Apache-2.0; https://sharp.pixelplumbing.com (build-time SVG rasterization; native dependencies remain development-only)
- TypeScript 5.8.3 — Apache-2.0; https://github.com/microsoft/TypeScript
- Node.js type definitions (`@types/node` 25.1.0) — MIT; https://github.com/DefinitelyTyped/DefinitelyTyped
- `undici-types` 7.16.0 (transitive type dependency) — MIT; https://github.com/nodejs/undici

These packages are used only during development. Their compiler, declaration files and package contents are not distributed in the Chrome extension. When installing dependencies, retain the license notices included in their npm packages.

PageScroll declares no runtime npm dependencies. Review new dependencies, assets and bundled third-party material before publication. This notice is not a comprehensive legal audit.
