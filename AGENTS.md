# AGENTS.md

Brain Cells is a local-first, browser-only AI spreadsheet: a pure static Next.js 16 (App Router, React 19) export with no backend, no accounts, and no env vars. Sheet data lives in DuckDB-WASM/OPFS in the browser; inference goes browser-direct to OpenRouter (free models only), on-device via WebLLM/WebGPU, or to a local OpenAI-compatible server.

## Commands

Use pnpm (if it is not on PATH, `corepack pnpm` works and self-provisions it). Verified on Windows Node 22:

```bash
pnpm install --frozen-lockfile
pnpm dev            # predev stages DuckDB into public/duckdb-dist; http://localhost:3000
pnpm typecheck      # tsc --noEmit
pnpm lint           # biome check . (pnpm lint:fix to auto-format)
pnpm test           # vitest run (single file: pnpm vitest run src/lib/ai/batch.test.ts)
pnpm build          # prebuild stages DuckDB; static export into out/
pnpm e2e            # node e2e/verify.mjs — run pnpm build first; binds :4173
pnpm smoke:local    # real WebLLM on-device smoke (WebGPU; not in CI; binds :4174)
pnpm electron:dev   # build + open in Electron shell
pnpm electron:build # native installers into release/ (unsigned)
```

CI (`.github/workflows/ci.yml`) runs typecheck -> lint -> test -> build -> e2e in that order. Before a PR, run all five.

## Windows / environment gotchas

- **`pnpm lint` fails on CRLF checkouts.** Biome enforces LF, and a Windows `core.autocrlf=true` clone turns every file into CRLF, producing dozens of formatting errors. `.gitattributes` now forces `eol=lf`; in an old CRLF worktree run `pnpm lint:fix` (or re-checkout) once. Git then reports no content diff.
- **e2e browser:** Playwright's `pnpm exec playwright install chromium` is the normal setup. On this machine the matching build was absent; pass an existing Chrome via `E2E_CHROMIUM=/path/to/chrome` (on Windows, e.g. `$env:LOCALAPPDATA\ms-playwright\chromium-*\chrome-win64\chrome.exe`) without changing the script. `.claude/skills/verify/SKILL.md` has additional ad-hoc driving notes (Linux paths).
- **e2e servers itself** by running `node_modules/serve/build/main.js` directly (the old `spawn('npx', ...)` failed with `ENOENT` on Windows).
- **pnpm 12** reads overrides/allowBuilds from `pnpm-workspace.yaml`; the `pnpm` field in `package.json` is ignored.
- **Do not hand-edit `version` in `package.json`** — the release workflow owns it (each push to `main` cuts a patch release).

## Architecture and where things live

- `src/app/page.tsx` — home: sheet list, import/create (imports and new blank sheets navigate straight to `/sheet/?id=...`), paste-to-import (`src/lib/importText.ts` + `PasteTableDialog.tsx`), backup/restore, storage meter, OpenRouter card.
- `src/app/sheet/page.tsx` — sheet view: compact header with one primary `+ AI column` action and a **⋯** overflow menu (add column/rows, exports, replay guide), generation/settlement banners, and the first-run `GuidedTour` (`src/lib/guide.ts`, shown once; deep-linked starter dialogs wait until it closes). `src/app/connect/openrouter/callback/page.tsx` — OAuth callback (static route). The AI column dialog (`AIColumnDialog.tsx` + shared `ModelPicker.tsx`) has Step 1 model choice (on-device temporary cache / OpenRouter / endpoint), Step 2 starters + no-reference ideas, and folded advanced options (batch size, overwrite). Prompt preview (`src/lib/ai/promptPreview.ts` + `PromptDialog.tsx`) lives here.
- `src/components/SheetGrid.tsx` — Glide Data Grid (canvas, virtualized) wired to DuckDB paging (500-row page cache, LRU 60). Glide is pinned at `6.0.4-alpha24` (ADR 0001); assertions about grid content must use canvas/screenshot or backing data, not DOM text. Supports multi-cell clipboard paste (auto-adds columns/rows via `addColumn`/`appendRows`), Delete/Backspace range clearing (`clearColumnRanges`), copy via `getCellsForSelection`, and right-click validate/prompt actions on AI columns.
- `src/lib/duckdb/engine.ts` — typed main-thread API over DuckDB-WASM in a Web Worker. One OPFS file `opfs://brain-cells.db`; `_sheets` catalog; each sheet is table `sheet_<32-hex>` with hidden `_bc_row_id`. `_meta` holds `schema_version`; bump `SCHEMA_VERSION` and add an entry in `MIGRATIONS` for schema changes. `getEngineMode()` returns `persistent | indexeddb | memory | locked`. WebKit UAs (`src/lib/duckdb/storagePreference.ts`) always use the versioned IndexedDB Arrow snapshot backend (`src/lib/duckdb/idbSnapshot.ts`, refreshed on every commit) and skip the OPFS Web Lock entirely so lingering tabs/session restore can't lock them out; Chromium/Firefox use OPFS with a Web Lock (`braincells-db`) enforcing single-writer tabs (released if OPFS open fails). Worker boot polyfills `FileSystemSyncAccessHandle`/`FileSystemFileHandle` duck types for WebKit. Multi-statement mutations run in transactions; checkpoint failures surface through `subscribeEngineIssues()`. `src/lib/duckdb/sql.ts` — always quote identifiers via `ident()` and literals via `lit()`; never interpolate sheet/column names raw into SQL.
- `src/lib/ai/` — `template.ts` (`{{column}}` refs), `starters.ts` (row-based starters from any chosen source column + `INDEPENDENT_IDEAS` no-reference prompts), `dialogDraft.ts` (OAuth-return draft in sessionStorage; walkthrough copy/flag lives in `src/lib/guide.ts`), `batch.ts` (prompts, schemas, list/batch parsing, few-shot), `generate.ts` (budget-aware scheduler: batches rows, ~3.1s RPM throttle, 429/5xx backoff, stops on budget-exhausted or too-many-failures, writes each batch as it arrives; resumable because pending rows are selected in SQL), `budget.ts` (localStorage daily counter, free cap 50 / unlocked 1000, Web-Locks serialized), `lifecycle.ts` (persistent generation jobs), `provider.ts` (routes by model-id prefix: `local/` -> WebLLM/WebGPU via `local.ts`, `endpoint/` -> local OpenAI-compatible server via `endpoint.ts`, `gemini/`/`groq/` -> bring-your-own free cloud endpoints via `cloudEndpoint.ts`, otherwise OpenRouter). Column config stores this prefixed model id. `local.ts` detects WebGPU `shader-f16` support (`detectLocalModelMode`) and selects either the curated q4f16 models or the q4f32 compatibility model; it also retries a q4f16 failure with the q4f32 counterpart. `endpoint.ts` stores the configurable server URL (default `http://localhost:8080/v1`, localhost/127.0.0.1 only) and optional bearer key in localStorage (`braincells.ai.endpointUrl` / `braincells.ai.endpointKey`). `cloudEndpoint.ts` stores per-provider free API keys locally (`braincells.ai.cloud.gemini.key`, `braincells.ai.cloud.groq.key`), probes `/models` (filtering non-chat models), and posts OpenAI-compatible completions; NVIDIA NIM is excluded because its API sends no CORS headers. `modelPrefs.ts` remembers `braincells.ai.lastModel`. `promptPreview.ts` reconstructs the exact prompt for a cell (instruction + row values + validated examples or list-mode used values).
- `src/lib/openrouter/` — OAuth PKCE flow (`connection.ts`, `pkce.ts`), browser-direct API client (`client.ts`), account tier lookup (`account.ts`). API key lives only in `localStorage` under `braincells.openrouter.key`.
- `src/lib/backup.ts` — backup zip (per-sheet Parquet + manifest with columns/jobs/validations); restore replaces matching sheets.
- `electron/` — Electron wrapper serving the built `out/` from an embedded `http://127.0.0.1` server (`static-server.cjs`), never `file://`; OAuth/WebGPU need that origin.
- `scripts/stage-duckdb.mjs` — copies DuckDB-WASM bundles from `node_modules` into `public/duckdb-dist/` (gitignored) before dev/build; the app serves them same-origin.
- `docs/` — `BRAIN_CELLS_PRD.md` (requirements/R#), `ROADMAP.md` (current sequencing; wins over PRD §10 rollout), `BLUEPRINT.md` (hardening plan), `decisions/` ADRs.

## Test and e2e quirks

- Unit tests are Vitest in node env, colocated as `src/**/*.test.ts`, with `@/` alias; pure logic is tested directly (SQL helpers, prompts/batching, budget, client, PKCE, backup).
- `e2e/verify.mjs` is the definition of "works today" and CI runs it on every PR: it serves `out/`, drives headless Chromium through 100k-row CSV and format imports (which now open the sheet), grid edit/paste/delete, OPFS persistence, exports (from the sheet's More menu), backup/restore, paste-to-import, OAuth PKCE round-trip, batched AI generation, validate-to-teach, prompt inspection, job auto-resume, on-device zero-key path (stubbed via `BRAINCELLS_LOCAL_ENGINE_FACTORY`), configurable local-server endpoint + bearer auth (mocked), free Gemini/Groq cloud endpoints with mocked CORS/CSP responses, the first-run guided walkthrough and replay, phone-width header + quick-generate dialog (source column switching, no-reference ideas), WebGPU shader-f16 compatibility dialog, mobile layout, and failure paths. Most scenarios pre-mark the guide seen via `skipGuide`; dedicated tests run without it. OpenRouter, Gemini, Groq, and the local server are mocked at the network layer. Any user-visible feature needs an e2e check.
- The suite self-hosts DuckDB's Parquet extension into `out/extensions/v1.4.3/wasm_eh/` from `e2e/.cache` (first run downloads it) and points the app at it via `BRAINCELLS_DUCKDB_EXTENSION_REPO`; DuckDB bundles can be overridden with `BRAINCELLS_DUCKDB_BUNDLES`.
- DuckDB-WASM is pinned to stable `1.32.0` because `latest` dev builds break OPFS persistence (ADR 0002). On upgrades update `DUCKDB_LIB_VERSION` in `e2e/verify.mjs` (check `PRAGMA version`) and re-run e2e.

## Product and security invariants

- Three load-bearing rules (CONTRIBUTING.md): **always free** (no paid inference/operator-billed services; demo stays on Vercel Hobby), **local-first** (no backend; data never goes to anything we operate), **no accounts**.
- `SECURITY.md`: sheet/model content is untrusted and always renders as plain React text or canvas — never `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or markdown-to-HTML. The CSP meta tag in `src/app/layout.tsx` restricts network egress to OpenRouter, Google Gemini/Groq (optional bring-your-own endpoints), DuckDB extensions, Hugging Face/raw.githubusercontent (WebLLM), and localhost inference; update the CSP if a new outbound host is added.
- Keep dependencies few and pinned; adding one is a design decision.
