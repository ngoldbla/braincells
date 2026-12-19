# Brain Cells

A free, open-source, local-first AI spreadsheet: import a dataset, describe a
new column in natural language, and generate its cells — through OpenRouter's
free models, a small model running entirely on your own device, or a
bring-your-own endpoint (local server or free Google Gemini / Groq key).

The home page shows the real app at work: an actual screenshot of the example
sheet after its AI column filled, four runnable example tables (customer
reviews, support tickets, a product catalog, meeting notes) captured from the
app, and a copyable list of prompts to spark ideas for your own data.

Brain Cells is a static web page with no backend, no accounts, and no
server-side state. Your sheets live in your browser's own storage (DuckDB-WASM
persisted to the Origin Private File System in Chromium/Firefox, and to a
versioned IndexedDB snapshot on WebKit browsers such as Safari on iPhone,
where OPFS isn't reliable). Imports and
exports are parsed and generated client-side. Sheet data only ever goes to the
model provider you explicitly choose — OpenRouter, a local server, or a cloud
endpoint key you added yourself — and in the zero-key on-device mode it goes
nowhere at all. Nothing you put in a sheet is ever sent to, or stored by,
anything we operate, because there is nothing we operate.

![Brain Cells sheet view: a 100,000-row customer-feedback table in an editable data grid under a compact header with a back link, sheet name, row count, + AI column button, and overflow menu for exports](docs/screenshots/sheet-grid.png)

## What works today

Everything below is covered by an end-to-end browser test suite that runs on
every PR:

- **AI columns**: the sheet header keeps one primary **+ AI column** action
  (columns, rows, and CSV/XLSX/Parquet exports live in the **⋯** menu). The
  dialog starts with **Step 1 · Choose where AI runs** — on-device, OpenRouter,
  or your own endpoint — then lets you describe the column in natural
  language. Reference other columns as `{{column}}` (e.g. *"Classify the
  sentiment of {{comment}} as positive, negative, or mixed"*) to generate from
  the meaning of each row's cells, or use a **No reference — standalone** idea
  to generate a small column (test data, names, city lists) from the model's
  own knowledge. Starters, Summarize/Extract/Translate, source-column
  switching, and reference chips are one click away. The scheduler is
  budget-aware for the free tier: it packs multiple rows into each request,
  throttles under the requests-per-minute cap, backs off on 429s, shows how
  many of today's free requests remain, and stops cleanly when they run out.
  Results are written as they arrive, and every run is a persistent job stored
  next to the data: close the tab mid-run or run out of budget, and generation
  resumes on its own the next time you open the sheet — no button to press.
- **Guided first run and one-click examples**: a first visit to any sheet shows
  a quick 4-step walkthrough explaining how AI columns read referenced cells,
  how standalone columns work with no reference, and that choosing a model is
  step one. The home page leads with an actual screenshot of the app filling
  the example sheet and a gallery of **four runnable examples** — customer
  reviews (Classify), support tickets (Summarize), a product catalog
  (Translate), and meeting notes (Extract). Each tile shows a real capture of
  the filled sheet, its ready prompt, and an **Open this example** button that
  creates that sheet with the matching starter pre-filled; *Try an example*
  does the same for customer reviews so a first visit fills a real column in
  one click. Below the gallery, **Steal these prompts** offers eight copyable
  prompt templates to adapt to your own columns. In browsers without WebGPU
  (no on-device model), the dialog offers one-click OpenRouter connect, a free
  Gemini/Groq key shortcut, and any detected local server. Replay the
  walkthrough any time from **⋯ → How this works**.
- **On-device models (zero-key)**: on a WebGPU-capable browser, the model
  picker offers models that run entirely on your machine via
  [WebLLM](https://github.com/mlc-ai/web-llm) — Qwen 2.5 0.5B, Qwen 2.5 1.5B,
  SmolLM2 1.7B — with no OpenRouter account, no request budget, and no sheet
  data leaving the device. The first use downloads the model once (0.3-1.1 GB,
  from Hugging Face's CDN) into the browser's temporary cache; later runs reuse
  it. Verified in a real
  browser: Qwen 0.5B and Qwen 1.5B fill a 20-row list prompt in one pass and
  classify sentiment accurately; SmolLM2 1.7B classifies sentiment accurately
  and fills the 20-city list across up to a few one-click Generate again
  retries (it can exhaust distinct values around 17-19 in a single pass,
  with the banner explaining the blanks). Adapters without `shader-f16`
  automatically get a 32-bit compatibility model instead of failing on a
  shader compile.
- **Local server models (zero-key)**: run an OpenAI-compatible server on
  your machine — llama.cpp's `llama-server`, LM Studio, or Ollama — and open
  **Your endpoint → Local server** in the AI column dialog. The app also probes
  the common ports (`8080`, `11434`, `1234`) automatically and selects a
  responding local server for you when no key or WebGPU is available; a
  detected server shows its URL and model count in the dialog. The URL
  defaults to `http://localhost:8080/v1`, presets fill Ollama
  (`http://localhost:11434/v1`) or LM Studio (`http://localhost:1234/v1`), and
  the model picker lists whatever the server has loaded. Only localhost /
  127.0.0.1 is allowed. This unlocks models the browser runtime can't
  execute, like the 1-bit/ternary
  [Bonsai](https://github.com/PrismML-Eng/Bonsai-demo) family
  (`llama-server -hf prism-ml/Bonsai-4B-gguf:Q1_0`), which fits 27B-class
  models into laptop memory. Free, unmetered, fully local. (The 1-bit `Q1_0`
  quants run on stock llama.cpp; the ternary `Q2_0` g128 files need
  [PrismML's fork](https://github.com/PrismML-Eng/Bonsai-demo).)
- **Bring your own free cloud endpoint**: on phones or devices without
  WebGPU, paste your own free **Google Gemini** (Google AI Studio) or **Groq**
  API key under **Your endpoint**, or take the **Use a free Gemini or Groq key**
  shortcut offered in the dialog. Both are OpenAI-compatible and allow direct
  browser calls, so the app stays backend-free; the key is stored only in this
  browser's localStorage, and referenced cell values go straight to that
  provider. A saved key is picked up automatically next time the dialog opens
  on a device without WebGPU. The CSP allowlists those two hosts. NVIDIA NIM is
  not included because its API does not send CORS headers, so a browser-only
  static app cannot call it directly.
- **Validate to teach**: right-click a generated cell to mark it as correct
  (or just fix it by hand — an edit in an AI column counts as validation).
  Validated cells are tinted green, are never regenerated, and ride along as
  few-shot examples in every later prompt for that column, steering the model
  toward the answers you approved. Right-click → *View prompt…* shows the
  exact system and user prompt that applies to a cell, including those
  few-shot examples, without guessing.
- **Import** CSV, TSV, XLSX (every worksheet), and Parquet files by
  drag-and-drop or file picker, parsed entirely client-side (DuckDB for
  CSV/TSV/Parquet, SheetJS for XLSX). You can also **paste a table** copied
  from a spreadsheet or web page and name the new sheet. Imports open
  directly in the grid, and blank sheets can be created from scratch.
- **Edit** in a virtualized canvas grid
  ([Glide Data Grid](docs/decisions/0001-grid.md)) that stays responsive on
  100,000-row sheets: edit cells, paste multi-cell ranges (auto-adding the
  columns/rows needed), copy selections, clear selected cells with
  Delete/Backspace, add and rename and delete columns, resize columns (widths
  persist), append rows.
- **Persist** across browser restarts: the whole database is a single DuckDB
  file in OPFS. WebKit browsers (Safari, including every browser on iOS) use
  a versioned IndexedDB snapshot that refreshes on every commit instead, so
  sheets and generated cells survive reloads there too. Only if both are
  unavailable (some private-browsing modes) does the app fall back to memory
  and tell you your data won't survive the tab.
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

![Brain Cells workspace: a sheet list with one imported sheet, a drag-and-drop import area, the storage meter with backup and restore buttons, and the OpenRouter connection card](docs/screenshots/home-populated.png)

## What doesn't exist yet

Brain Cells is still early:

- **On-device without WebGPU**: the zero-key on-device mode needs a WebGPU
  browser; devices without it use OpenRouter's free tier or their own free
  Gemini/Groq endpoint. WebGPU without `shader-f16` does get the 32-bit
  compatibility model. There is no transformers.js CPU fallback yet.
- **Managed or operator-hosted models**: Brain Cells has no server and no
  shared API keys, so there is no Brain Cells–run model endpoint. Plug-and-play
  means a pre-selected on-device default, auto-detected local Ollama / LM
  Studio / llama.cpp servers, one-click OpenRouter free models, and
  bring-your-own free Gemini or Groq keys — all stored in your browser. A
  hosted relay would require a backend, accounts, and operator-funded
  inference, which the product deliberately avoids.
- **Cross-device sync**: jobs and validations resume on the same browser, or
  on another machine via a backup zip — there's no live sync.

What's shipped, what's next, and in what order is tracked in the
[roadmap](ROADMAP.md); the requirements and reasoning behind it are in the
[product requirements document](docs/BRAIN_CELLS_PRD.md).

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

On first visit the home page shows what the app actually does: a real capture
of the example sheet after its AI column filled, four runnable example tables
with one-click prompts, and a list of prompts to copy. Click **Try an example**
to start from the small customer-reviews sheet, pick any example tile, import a
file, or create a blank sheet — and everything persists in that browser until
you delete it.

![Brain Cells landing page: a headline, Try an example and other import actions, a real screenshot of the app with the customer reviews example filled by AI, and four runnable example tables below](docs/screenshots/home-empty.png)

Since your data lives only in one browser profile, the app asks for
persistent storage (`navigator.storage.persist()`) and puts backup and export
one click away — download a backup before clearing browser data or switching
machines.

### Browser requirements

A recent Chrome, Edge, Firefox, or Safari (including iOS Safari). Chromium and
Firefox persist sheets in OPFS; WebKit browsers (Safari and every browser on
iOS) automatically use the IndexedDB snapshot backend because OPFS is not
reliable there.
WebAssembly is required for DuckDB. On-device models additionally need WebGPU
(Chrome and Edge today; OpenRouter, a local server, or a free Gemini/Groq cloud
endpoint work on any device, including from the AI column dialog). The DuckDB-WASM
runtime is served from the app's own origin (staged from the pinned npm
package at build time — no runtime CDN); DuckDB's Parquet extension loads
from extensions.duckdb.org, and on-device model assets from Hugging Face's
CDN and mlc-ai's GitHub. The DuckDB pieces are overridable for air-gapped
deployments via the globals documented in
[`src/lib/duckdb/engine.ts`](src/lib/duckdb/engine.ts).

### Desktop app

Prebuilt desktop installers are published on the
[Releases](https://github.com/ngoldbla/braincells/releases) page for macOS
(`.dmg`, Intel + Apple Silicon), Windows (`.exe`), and Linux (`.AppImage`).
Each merge to `main` cuts a new patch release automatically. The desktop app is
the same static site wrapped in Electron — it serves the app from an embedded
`http://127.0.0.1` server so on-device WebLLM (WebGPU) and the OpenRouter
connect flow work exactly as they do in a browser, no internet required for the
app itself.

The builds are **unsigned**, so the OS shows a one-time warning on first launch:

- **macOS**: Gatekeeper blocks it ("Brain Cells can't be opened"). Right-click
  the app → **Open** → **Open**, or run
  `xattr -dr com.apple.quarantine "/Applications/Brain Cells.app"`.
- **Windows**: SmartScreen shows "Windows protected your PC" → **More info** →
  **Run anyway**.
- **Linux**: `chmod +x 'Brain Cells-*.AppImage'` then run it.

On-device models still require a WebGPU-capable machine; the OpenRouter,
local-server, and free Gemini/Groq cloud endpoint paths work regardless.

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
pnpm smoke:local # real WebLLM on-device smoke test (WebGPU, downloads model once)

pnpm electron:dev    # build the static export and open it in the desktop shell
pnpm electron:build  # produce native installers in release/ (unsigned)
```

The e2e harness ([`e2e/verify.mjs`](e2e/verify.mjs)) serves the built `out/`
directory and drives headless Chromium through the real flows: DuckDB boot, a
100,000-row CSV import, cell edits, OPFS persistence across a reload,
CSV/XLSX/Parquet export, backup download/replace/delete-and-restore, the
OpenRouter PKCE round-trip, AI column generation with batched completions —
with openrouter.ai, Gemini, Groq, and the local server mocked at the network
layer — the guided walkthrough, quick-generate dialog, validate-to-teach, job
auto-resume after an interrupted run, and the zero-key on-device path
(through a stubbed WebLLM engine, injected via the
`BRAINCELLS_LOCAL_ENGINE_FACTORY` global). After the first run (which caches
the Parquet extension) it works fully offline. CI runs the whole suite on
every PR. For the real thing, [`e2e/smoke-local.mjs`](e2e/smoke-local.mjs)
(`pnpm smoke:local`) runs the actual WebLLM model over WebGPU through a blank
sheet list prompt and the Classify starter and checks the exported CSVs; it
downloads the model once into a browser profile and is not part of CI.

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
│   few-shot from validated cells, persistent job queue, budget-aware
│   scheduling against the free tier's rate limits
├── WebLLM over WebGPU (src/lib/ai/local.ts) — zero-key on-device
│   models, weights cached by the browser after one download
├── Local OpenAI-compatible server (src/lib/ai/endpoint.ts) — llama.cpp
│   / LM Studio / Ollama at localhost:8080, e.g. 1-bit Bonsai GGUFs
├── Bring-your-own cloud endpoints (src/lib/ai/cloudEndpoint.ts) —
│   free Google Gemini / Groq API keys, direct from the browser
├── localStorage — OpenRouter key, cloud keys, connection state, daily budget
└── direct HTTPS to openrouter.ai (OAuth PKCE + :free completions), plus
    Gemini/Groq when the user adds a key, or localhost servers — no proxy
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
