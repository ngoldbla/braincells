# Brain Cells

A free, open-source, local-first spreadsheet for building and transforming
datasets in the browser — with AI assistance on the roadmap.

Brain Cells is a static web page with no backend, no accounts, and no
server-side state. Your sheets live in your browser's own storage (DuckDB-WASM
persisted to the Origin Private File System), imports and exports are parsed
and generated client-side, and the only external service it talks to is
OpenRouter — if and when you choose to connect it. Nothing you put in a sheet
is ever sent to, or stored by, anything we operate, because there is nothing
we operate.

![Brain Cells sheet view: a 100,000-row table in an editable data grid, with column menus and CSV/XLSX/Parquet export buttons in the toolbar](docs/screenshots/sheet-grid.png)

## What works today

Phase 0 (the walking skeleton) is implemented and covered by an end-to-end
browser test suite:

- **Import** CSV, TSV, XLSX, and Parquet files by drag-and-drop or file
  picker, parsed entirely client-side (DuckDB for CSV/TSV/Parquet, SheetJS
  for XLSX). Blank sheets can be created from scratch.
- **Edit** in a virtualized canvas grid
  ([Glide Data Grid](docs/decisions/0001-grid.md)) that stays responsive on
  100,000-row sheets: edit cells, add and rename and delete columns, append
  rows.
- **Persist** across browser restarts: the whole database is a single DuckDB
  file in OPFS. If OPFS is unavailable (some private-browsing modes), the app
  falls back to in-memory and tells you your data won't survive the tab.
- **Export** any sheet as CSV, XLSX, or Parquet, generated in the browser —
  no upload.
- **Back up and restore**: one click downloads a zip of every sheet as
  Parquet plus a manifest; dropping that zip into the app on any machine
  restores everything. A storage meter shows quota usage.
- **Connect OpenRouter** with one click via its OAuth PKCE flow (or paste a
  key manually). The key is created by OpenRouter, exchanged entirely in the
  browser, and stored only in localStorage. The app lists OpenRouter's
  `:free` models and runs a test completion to prove the connection works.
  Disconnecting deletes the key locally.

![Brain Cells home screen with imported sheets listed, row counts and sizes, storage meter, backup and restore buttons, and an OpenRouter connection card](docs/screenshots/home-populated.png)

## What doesn't exist yet

Brain Cells is early. The "AI" part of the AI spreadsheet is **not shipped**:

- **AI columns** — describe a column in natural language and generate cells
  through OpenRouter's free models, with a budget-aware scheduler for the
  free tier's rate limits — are Phase 1.
- **On-device models** (WebLLM / transformers.js over WebGPU, no key at all)
  are Phase 2.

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
WebAssembly for DuckDB. The DuckDB-WASM bundles load from jsDelivr and the
Parquet extension from extensions.duckdb.org, so the first load needs network
access; deployments that can't reach a CDN can self-host those assets via the
overrides documented in [`src/lib/duckdb/engine.ts`](src/lib/duckdb/engine.ts).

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
CSV/XLSX/Parquet export, backup download and restore, and the OpenRouter
PKCE round-trip with openrouter.ai mocked at the network layer. It stages the
DuckDB assets same-origin, so after the first run it works fully offline.

## Architecture

```
Browser (all state lives here)
├── Next.js (App Router, static export) + React 19
├── Glide Data Grid — canvas-based, virtualized, editable
├── DuckDB-WASM in a Web Worker — each sheet is a table in one
│   OPFS-backed database file (opfs://brain-cells.db)
├── localStorage — OpenRouter key and connection state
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
is preserved unmodified in [`legacy/`](legacy/) for reference and is excluded
from builds.
