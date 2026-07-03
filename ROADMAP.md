# Roadmap

This is the living plan for Brain Cells: what has shipped, what's next, and
what's deliberately later. The [PRD](docs/BRAIN_CELLS_PRD.md) holds the
requirements and the reasoning behind them (the `R#` references below); this
file holds their sequencing and current status. When the two disagree, this
file is right — the PRD's §10 rollout table is the original plan, this is the
updated one.

**Last updated:** 2026-07-03

## Shipped

Everything here is covered by the e2e suite ([`e2e/verify.mjs`](e2e/verify.mjs))
that runs on every PR.

### Phase 0 — Skeleton ✅

DuckDB-WASM with OPFS persistence in a Web Worker (R1), CSV/TSV/XLSX/Parquet
import and export parsed entirely client-side (R2, R3), the Glide Data Grid
spike resolved into an ADR ([0001](docs/decisions/0001-grid.md)), and a
100,000-row sheet that stays responsive through edits, restarts, and export.
Static export deploys to any file server (R15, R16).

### Phase 1 — Free inference MVP ✅

One-click OpenRouter connect via OAuth PKCE with a manual-paste fallback
(R8), a `:free`-only model catalog (R9), AI columns with `{{column}}`
templating and per-column model choice (R12, R13), and the budget-aware
scheduler: row batching, RPM throttling, 429 backoff, a persistent
remaining-budget meter, and clean stop at the daily cap (R11, R14).

Delivered ahead of schedule: the catalog is fetched live from OpenRouter's
`/models` API and filtered to `:free`, so new free models appear without an
app release — that was P1 item **R20**, already done.

### Phase 2 — Zero-key + durability ✅

On-device generation via WebLLM over WebGPU with no key and no network (R10,
in its WebGPU form), validate-to-teach with few-shot promotion and
regenerate-except-validated (R13), persistent generation jobs that auto-resume
after a closed tab or exhausted budget, one-click backup/restore including
queue state (R5), the storage manager and quota meter (R4), and
`navigator.storage.persist()` with honest durability messaging.

## Next: Phase 3 — Close out the P0 promises

The PRD's P0 list has four gaps left. They're small individually; together
they finish what the product already claims to be.

1. **Prompt inspection (rest of R13).** Show the exact prompt — instruction,
   `{{column}}` substitutions, and the few-shot examples promoted from
   validated cells — that produced any given cell. This is the trust half of
   validate-to-teach: users can't steer what they can't see. Likely a
   right-click action next to "mark as correct".
2. **CPU fallback for zero-key mode (rest of R10).** transformers.js with a
   small model for browsers without WebGPU (notably Safari and Firefox
   today), so "works with no key at all" stops carrying a hardware asterisk.
   Slow is acceptable; unavailable is not.
3. **OpenAI-compatible escape hatch (R12b).** A settings-only custom endpoint
   slot (base URL + optional key) for Ollama, vLLM, LM Studio, and similar.
   Because the app is browser-only, localhost endpoints work naturally — this
   is cheap to add and unlocks unlimited free local throughput for power
   users without touching the OpenRouter-first onboarding.
4. **Paste-to-import (rest of R2).** Paste tabular text (e.g. from a
   spreadsheet or a table on a web page) onto the home screen to create a
   sheet.

Alongside these, resolve PRD open question 2 with data: **default batch sizes
per task type**, measured by comparing single-row vs. batched output quality
on a few representative tasks, with the per-column batch toggle the PRD
already calls for.

**Exit criteria:** a user on a no-WebGPU laptop completes the full loop with
zero keys; any generated cell can show the prompt that produced it; an Ollama
user can point a column at `localhost` from settings.

## Then: Phase 4 — Fast follows (P1)

In priority order:

1. **Column recipes (R19).** Export a column's prompt + model config as a
   small JSON file or URL fragment (no data included) and import it into any
   sheet. This is the classroom multiplier — one teacher hands thirty
   students a working pipeline — and it needs no new infrastructure.
2. **Hugging Face Hub push/pull (R18).** Publish a sheet as a dataset and
   import one, with the user's free HF token (stored client-side like the
   OpenRouter key). This is also the natural distribution channel for the
   project itself.
3. **Web-search enrichment columns (R17).** A column type backed by the
   user's own free-tier Serper/Tavily key from advanced settings. Ordered
   last because it adds a second external dependency and its free tiers are
   less proven than OpenRouter's.

## Later: Phase 5 (P2)

- **User-owned sync (R21):** encrypt-and-push app state to the user's own
  GitHub repo/gist or Drive — cross-device continuity with still zero
  server-side state.
- **PWA/offline packaging (R23):** app shell offline + on-device models =
  fully offline dataset work. Pairs naturally with the Phase 3 CPU fallback.
- **Image-generation columns (R22):** only where a genuinely free tier
  exists.

## Ongoing (every phase)

- Every user-facing feature lands with e2e coverage in
  [`e2e/verify.mjs`](e2e/verify.mjs) — the suite is the definition of
  "works today".
- Bandwidth discipline (R15b): heavy assets stay on third-party CDNs; the
  app shell stays under the 2 MB compressed first-load target.
- Dependency auditing and the CSP stay tight — with no backend, the client
  is the whole security story (see [SECURITY.md](SECURITY.md)).

## Resolved and moot items

- ~~Grid choice~~ — Glide Data Grid ([ADR 0001](docs/decisions/0001-grid.md)).
- ~~Provider scope~~ — OpenRouter-only onboarding (PRD §15.1).
- ~~R20 catalog auto-refresh~~ — shipped in Phase 1 (live `/models` fetch).
- ~~Demo-site proxy abuse (PRD §15.4)~~ — moot: the contingency proxy was
  never needed or deployed; all inference is browser-direct.
- **Still open:** default batch sizes (Phase 3, above) and the name/domain
  check for "Brain Cells" (PRD §15.6).

## Changing this roadmap

Propose changes by issue or PR — see [CONTRIBUTING.md](CONTRIBUTING.md).
Sequencing here favors finishing stated promises (Phase 3) over new surface
area (Phase 4+), and nothing on this roadmap may violate the three product
principles: always free, data never leaves the machine, no accounts.
