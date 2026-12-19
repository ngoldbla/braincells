# Contributing to Brain Cells

Thanks for your interest! Brain Cells is early and contributions of every size
are welcome — bug reports, docs fixes, features from the
[roadmap](ROADMAP.md) (requirements and reasoning in the
[PRD](docs/BRAIN_CELLS_PRD.md)).

## Ground rules

Three product principles are load-bearing; PRs that break them won't land:

1. **Always free** — no paid inference, no operator-billed services. The demo
   deployment must keep costing $0/month (Vercel Hobby tier).
2. **Local-first** — user data lives in the browser (DuckDB-WASM/OPFS) and is
   never sent to, or stored by, anything we operate. There is no backend, and
   we don't add one.
3. **No accounts** — the browser is the identity.

Also read [SECURITY.md](SECURITY.md) before touching anything that renders
sheet or model content: untrusted content renders as plain text, always.

## Getting started

Requirements: Node ≥ 20 and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev        # dev server at http://localhost:3000
```

Before opening a PR, make sure all of these pass:

```bash
pnpm typecheck  # tsc --noEmit
pnpm lint       # Biome (pnpm lint:fix to auto-format)
pnpm test       # Vitest unit tests
pnpm build      # static export into out/
pnpm e2e        # browser end-to-end suite (run pnpm build first)
```

The e2e suite drives real product flows in headless Chromium with
openrouter.ai, Google Gemini, Groq, and the local server mocked at the network
layer; it's the best documentation of how the app is supposed to behave. It
also checks the landing page's actual screenshots and runnable examples, and
that a local server or a saved free cloud key is picked up automatically. If
you add a user-visible feature, add a check there. CI runs all of the above on
every PR.

The landing-page screenshots live in `public/showcase/` and are regenerated
from the built app with scripted on-device outputs:
`pnpm build && node e2e/showcase-shots.mjs`. `node e2e/screenshots.mjs`
refreshes the README captures in `docs/screenshots/`.

### Desktop app

The Electron shell lives in `electron/` and wraps the static `out/` export,
serving it from an embedded `http://127.0.0.1` server (not `file://`) so OAuth,
same-origin assets, and the page CSP behave exactly as in a browser.

```bash
pnpm electron:dev        # build the export and open the desktop window
pnpm electron:build      # build native installers into release/ (unsigned)
pnpm electron:build:dir  # fast unpacked build for local testing
```

Releases are automated: each merge to `main` auto-bumps the patch version
(`.github/workflows/release.yml`), tags it, and publishes installers to a
GitHub Release. **Don't hand-edit `version` in `package.json`** — the release
job owns it.

If Playwright complains about a missing browser, run
`pnpm exec playwright install chromium webkit`, or point the suite at an
existing Chrome binary with `E2E_CHROMIUM=/path/to/chrome node e2e/verify.mjs`.
The suite includes real WebKit checks for the IndexedDB persistence backend
(Safari/iPhone behavior), including that a lingering tab holding the OPFS lock
cannot lock a new WebKit tab out of saved sheets.

After changing the on-device (`src/lib/ai/local.ts`) or generation path, also
run the real-model smoke test on a WebGPU machine: `pnpm build && pnpm smoke:local`
(after `E2E_CHROMIUM=...` if needed). It downloads the smallest model once into
a browser profile (`SMOKE_PROFILE` to reuse or relocate it) and verifies the
first-run example flow plus real fill output and CSV export; set `SMOKE_MODEL=local/Qwen2.5-1.5B-Instruct-q4f16_1-MLC`
or `local/SmolLM2-1.7B-Instruct-q4f16_1-MLC` to verify the larger catalog
models (SmolLM2 may need a few Generate again retries and can occasionally
stop around 17-18 distinct values; set `SMOKE_MIN_CITIES=15` to still verify
the rest of the path). The mocked CI e2e suite can't catch runtime-only
WebLLM regressions.

## Layout

```
src/lib/duckdb/    data engine: DuckDB-WASM, OPFS persistence, sheet catalog
src/lib/openrouter OAuth PKCE flow + API client (key stays in the browser)
src/lib/ai/        AI columns: templating, batching, budget, scheduler
src/components/    React components (grid, dialogs, cards)
src/app/           Next.js App Router pages (static export)
e2e/verify.mjs     end-to-end browser suite (mocked network + stubbed WebLLM)
e2e/smoke-local.mjs real WebLLM on-device smoke test (WebGPU machine)
e2e/showcase-shots.mjs regenerates public/showcase/ landing screenshots from out/
e2e/screenshots.mjs regenerates docs/screenshots/ README captures from out/
docs/              PRD and architecture decision records
```

Significant design choices get a short note in `docs/decisions/`.

## Style

- TypeScript, formatted and linted by Biome (`pnpm lint:fix`).
- Comments explain constraints and intent, not what the next line does.
- Keep dependencies few and pinned; adding one is a design decision.
