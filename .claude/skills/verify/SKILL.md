---
name: verify
description: Build, run, and drive Brain Cells to verify a change end-to-end.
---

# Verifying Brain Cells

Static-export Next.js app; everything runs in the browser (DuckDB-WASM, OPFS).

## Full e2e suite (preferred when the change touches core flows)

```bash
pnpm install
pnpm build              # stages DuckDB bundles into out/
node e2e/verify.mjs     # serves out/ on :4173, drives real flows in headless Chromium
```

The suite covers engine boot, CSV import, grid scroll/edit, persistence
across reload, exports, backup/restore, and mocked OpenRouter + AI columns.
It binds port 4173 — make sure nothing else is serving there.

## Ad-hoc driving (UI/layout changes)

```bash
pnpm build && npx serve out -l 4173
```

Then drive with Playwright using the repo's own dependency. Gotchas learned
the hard way:

- Import playwright by absolute path in a scratch script outside the repo:
  `import { chromium, devices } from '<repo>/node_modules/playwright/index.mjs'`
  (ESM ignores NODE_PATH).
- The preinstalled browser is at
  `/opt/pw-browsers/chromium-1194/chrome-linux/chrome` (the `chromium`
  symlink resolves there); pass it as `executablePath`, never
  `playwright install`.
- Flow to reach the grid: home page → tap "New blank sheet" → tap the
  "Untitled sheet" link → `/sheet/?id=…`; wait for the `canvas` (the grid is
  Glide Data Grid painting to canvas, so assert via bounding boxes /
  screenshots, not DOM text).
- Mobile checks: `devices['iPhone 14']` context; the header wraps on narrow
  viewports and the sheet page must fill exactly the dynamic viewport
  (`h-dvh`) — compare `document.documentElement.scrollHeight` with
  `window.innerHeight`.
