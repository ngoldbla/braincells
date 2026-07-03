# Brain Cells

A free, open-source, local-first AI spreadsheet: import a dataset, describe a
new column in natural language, and generate its cells through OpenRouter's
free models — entirely in your browser.

Brain Cells is a static web page with no backend, no accounts, and no
server-side state. Your sheets live in your browser's own storage (DuckDB-WASM
persisted to the Origin Private File System), imports and exports are parsed
and generated client-side, and the only external service it talks to is
OpenRouter — if and when you choose to connect it. Nothing you put in a sheet
is ever sent to, or stored by, anything we operate, because there is nothing
we operate.

![Brain Cells sheet view: a 100,000-row customer-feedback table in an editable data grid, with an AI column button, column tools, and CSV/XLSX/Parquet export buttons in the toolbar](docs/screenshots/sheet-grid.png)

## What works today

Everything below is covered by an end-to-end browser test suite that runs on
every PR:

- **AI columns**: add a column, describe it in natural language — reference
  other columns as `{{column}}` (e.g. *"Classify the sentiment of
  {{comment}} as positive, negative, or mixed"*) — pick one of OpenRouter's
  `:free` models, and generate. The scheduler is budget-aware for the free
  tier: it packs multiple rows into each request, throttles under the
  requests-per-minute cap, backs off on 429s, shows how many of today's free
  requests remain, and stops cleanly when they run out. Results are written
  as they arrive, and every run is a persistent job stored next to the data:
  close the tab mid-run or run out of budget, and generation resumes on its
  own the next time you open the sheet — no button to press.
- **Validate to teach**: right-click a generated cell to mark it as correct
  (or just fix it by hand — an edit in an AI column counts as validation).
  Validated cells are tinted green, are never regenerated, and ride along as
  few-shot examples in every later prompt for that column, steering the model
  toward the answers you approved.
- **Import** CSV, TSV, XLSX (every worksheet), and Parquet files by
  drag-and-drop or file picker, parsed entirely client-side (DuckDB for
  CSV/TSV/Parquet, SheetJS for XLSX). Blank sheets can be created from
  scratch.
- **Edit** in a virtualized canvas grid
  ([Glide Data Grid](docs/decisions/0001-grid.md)) that stays responsive on
  100,000-row sheets: edit cells, add and rename and delete columns, resize
  columns (widths persist), append rows.
- **Persist** across browser restarts: the whole database is a single DuckDB
  file in OPFS. If OPFS is unavailable (some private-browsing modes), the app
  falls back to in-memory and tells you your data won't survive the tab.
- **Export** any sheet as CSV, XLSX, or Parquet, generated in the browser —
  no upload.
- **Back up and restore**: one click downloads a zip of every sheet as
  Parquet plus a manifest (including timestamps, AI column configurations,
  validated cells, and generation queue state — an interrupted run resumes
  on the machine you restore to); dropping that zip into the app on any
  machine restores everything. Restoring on the browser that made the backup replaces the
  matching sheets instead of duplicating them. A storage meter shows quota
  usage.
- **Connect OpenRouter** with one click via its OAuth PKCE flow (or paste a
  key manually — it's validated on the spot). The key is created by
  OpenRouter, exchanged entirely in the browser, and stored only in
  localStorage. Disconnecting deletes the key locally.

![Brain Cells home screen with imported sheets listed, row counts and sizes, storage meter, backup and restore buttons, and an OpenRouter connection card](docs/screenshots/home-populated.png)

## What doesn't exist yet

Brain Cells is still early:

- **On-device models** (WebLLM / transformers.js over WebGPU) — the zero-key
  mode where generation needs no OpenRouter account at all — are Phase 2.

The full plan, requirements, and reasoning are in the
[product requirements document](docs/BRAIN_CELLS_PRD.md) (see §10 for the
phased rollout).

## Using it

Brain Cells builds to a pure static site — a folder of HTML, JS, and CSS with
no server functions and no environment variables. To run your own copy:

```bash
pnpm install
pnpm build     # static export into out/
pnpm start     # serve out/ locally
```

Then deploy `out/` to any static host: Vercel (Hobby tier is enough by
design), Cloudflare Pages, GitHub Pages, or a plain file server. There is
nothing else to configure — no database, no secrets.

On first visit you get a blank slate; import a file or create a blank sheet
and everything persists in that browser until you delete it.

![Brain Cells home screen on first visit: a headline, a New blank sheet button, and a drag-and-drop import area for CSV, TSV, XLSX, and Parquet files](docs/screenshots/home-empty.png)

Since your data lives only in one browser profile, the app asks for
persistent storage (`navigator.storage.persist()`) and puts backup and export
one click away — download a backup before clearing browser data or switching
machines.

### Browser requirements

A recent Chrome, Edge, Firefox, or Safari. The app needs OPFS for
persistence (without it, sheets work but don't survive the tab) and
WebAssembly for DuckDB. The DuckDB-WASM runtime is served from the app's own
origin (staged from the pinned npm package at build time — no runtime CDN);
only DuckDB's Parquet extension loads from extensions.duckdb.org. Both are
overridable for air-gapped deployments via the globals documented in
[`src/lib/duckdb/engine.ts`](src/lib/duckdb/engine.ts).

## Development

Requirements: Node ≥ 20 and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev        # dev server at http://localhost:3000
pnpm test       # unit tests (Vitest)
pnpm lint       # Biome (format + lint); pnpm lint:fix to auto-fix
pnpm typecheck  # tsc --noEmit
pnpm build      # static export into out/
pnpm e2e        # end-to-end browser checks (run pnpm build first)
```

The e2e harness ([`e2e/verify.mjs`](e2e/verify.mjs)) serves the built `out/`
directory and drives headless Chromium through the real flows: DuckDB boot, a
100,000-row CSV import, cell edits, OPFS persistence across a reload,
CSV/XLSX/Parquet export, backup download/replace/delete-and-restore, the
OpenRouter PKCE round-trip, and AI column generation with batched
completions — with openrouter.ai mocked at the network layer. After the
first run (which caches the Parquet extension) it works fully offline. CI
runs the whole suite on every PR.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules and
[SECURITY.md](SECURITY.md) for the threat model (short version: no backend
means the client is everything — untrusted content always renders as plain
text, and a CSP confines network egress).

## Architecture

```
Browser (all state lives here)
├── Next.js (App Router, static export) + React 19
├── Glide Data Grid — canvas-based, virtualized, editable
├── DuckDB-WASM in a Web Worker — each sheet is a table in one
│   OPFS-backed database file (opfs://brain-cells.db)
├── AI columns (src/lib/ai) — {{column}} templating, row batching,
│   budget-aware scheduling against the free tier's rate limits
├── localStorage — OpenRouter key, connection state, daily budget
└── direct HTTPS to openrouter.ai — OAuth PKCE + completions,
    :free models only (no proxy in between)
```

Key decisions are recorded as ADRs in [`docs/decisions/`](docs/decisions/):
the [grid choice](docs/decisions/0001-grid.md) and the
[DuckDB-WASM version pin](docs/decisions/0002-duckdb-wasm-version.md). The
broader design — privacy model, durability plan, free-tier budget handling,
risks — is in the [PRD](docs/BRAIN_CELLS_PRD.md).

## License and attribution

Brain Cells is licensed under [Apache 2.0](LICENSE).

It began as a rebuild inspired by
[Hugging Face AI Sheets](https://github.com/huggingface/aisheets): Brain
Cells reuses its concept and UX model and adapts its DuckDB data model, but
the runtime code is written from scratch for a browser-only architecture.
See [`NOTICE`](NOTICE) for the attribution. The original AI Sheets codebase
was kept in-tree under `legacy/` during the rebuild and remains available in
this repository's git history and upstream.
