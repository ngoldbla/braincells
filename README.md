# Brain Cells

**The free, open-source, local-first AI spreadsheet.**

Brain Cells lets you build, enrich, and transform datasets with no code — and no
account. Everything runs in your browser: your sheets live in local browser storage
(DuckDB-WASM on OPFS), AI generation runs through free models on OpenRouter connected
with one click (or, later, fully on-device via WebGPU), and the site itself is a
static page with zero server-side state. We can't lose, sell, or leak your data,
because we never have it.

See the full product spec in [`docs/BRAIN_CELLS_PRD.md`](docs/BRAIN_CELLS_PRD.md).

## Status

Phase 0 (skeleton) — see [§10 of the PRD](docs/BRAIN_CELLS_PRD.md) for the roadmap:

- ✅ Next.js static-export app (deploys to Vercel Hobby, Cloudflare Pages, or GitHub Pages)
- ✅ DuckDB-WASM data engine in a Web Worker, persisted to OPFS
- ✅ Client-side import (CSV/TSV/XLSX/Parquet) and export (CSV/XLSX/Parquet)
- ✅ Virtualized grid (Glide Data Grid — see [`docs/decisions/0001-grid.md`](docs/decisions/0001-grid.md)) with editable cells
- ✅ Sheet management: create/rename/delete, storage meter, full backup & restore
- ✅ "Connect OpenRouter" (OAuth PKCE, browser-direct) + free-model test completion
- ⬜ Phase 1: AI columns with prompt loop and the budget-aware scheduler
- ⬜ Phase 2: zero-key on-device models (WebLLM / transformers.js)

## Development

Requirements: Node ≥ 20 and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev        # dev server at http://localhost:3000
pnpm test       # unit tests (Vitest)
pnpm lint       # Biome (format + lint)
pnpm typecheck  # tsc --noEmit
pnpm build      # static export into out/
pnpm start      # serve the static export locally
pnpm e2e        # browser end-to-end checks against out/ (build first)
```

The e2e suite (`e2e/verify.mjs`) drives headless Chromium through the real
flows — 100k-row import, cell edits, OPFS persistence across reload, exports,
backup/restore, and the OpenRouter PKCE round-trip (OpenRouter mocked at the
network layer). It self-hosts the DuckDB assets, so it runs fully offline.

The build is a pure static export (`output: 'export'`): no server functions, no
environment variables, no database. Deploy `out/` to any static host.

Note: DuckDB-WASM is loaded from jsDelivr and OPFS is used for persistence, so the
app needs a modern browser (recent Chrome, Edge, Firefox, or Safari) and network
access on first load.

## Architecture (short version)

```
Browser (all state lives here)
├── Next.js/React UI + Glide Data Grid (canvas, virtualized)
├── DuckDB-WASM in a Web Worker — sheets as tables, persisted to OPFS
├── localStorage — OpenRouter API key, preferences
└── direct HTTPS → OpenRouter (:free models; OAuth PKCE + completions)
```

There is no backend. The OpenRouter API key is created by OpenRouter's own OAuth
flow and stored only in your browser; disconnecting deletes it locally (revoke it
any time on openrouter.ai).

## License

[Apache 2.0](LICENSE). Brain Cells is a rebuild inspired by
[Hugging Face AI Sheets](https://github.com/huggingface/aisheets) — see
[`NOTICE`](NOTICE). The original AI Sheets codebase is preserved for reference in
[`legacy/`](legacy/) and is excluded from builds.
