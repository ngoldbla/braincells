# Brain Cells — Product Requirements Document (Draft v0.3)

**Status:** Draft for discussion (see §14 changelog)
**Author:** N. Goldblatt (with Claude)
**Date:** 2026-07-03
**Inspiration/upstream:** [Hugging Face AI Sheets](https://github.com/huggingface/aisheets) (Apache 2.0)

---

## 1. Summary

Brain Cells is a **free, open-source, local-first AI spreadsheet** for building,
enriching, and transforming datasets with no code. It runs entirely in the browser,
is hosted as a static/serverless app on **Vercel**, and performs inference through
**OpenRouter's free models** — connected in one click via OpenRouter's OAuth PKCE
flow, so the only credential a user ever provides is an OpenRouter key the flow
creates for them — plus optional **fully on-device models via WebGPU** for a
zero-key mode. Advanced users can additionally point the app at any
OpenAI-compatible endpoint (Ollama, vLLM, FreeLLMAPI) via a settings escape hatch.

Three principles define the product:

1. **Always free.** No paid inference, no subscriptions, no operator-billed model
   usage. Users connect free-tier API keys (or use on-device models with no key at all).
2. **Your data never leaves your machine** — except as prompts to the model provider
   the user explicitly chose. All datasets, indexes, and settings live in the
   browser's local storage (OPFS/IndexedDB). The Brain Cells server stores nothing.
3. **No accounts.** There is no signup, no user database, no server-side sessions.
   The browser itself is the identity: returning to the site on the same
   browser/device resumes exactly where the user left off.

## 2. The pivot from v0.1, and why it works

v0.1 proposed a multi-tenant hosted app with server-side storage and BYOK paid
providers. v0.2 inverts this: **zero server-side state, free-only inference,
local-first data.**

This is not just a philosophy change — it resolves v0.1's hardest problems:

| v0.1 problem | v0.2 resolution |
|---|---|
| Custody of user API keys (encryption, breach risk, trust) | Keys live only in the user's browser storage; the server never sees or stores them (stateless proxy at most) |
| Multi-tenant data isolation, quotas, abuse | No server data → nothing to isolate, no storage costs to abuse |
| Hosting costs for a free site | Static assets + occasional stateless edge functions ≈ free on Vercel |
| GDPR/privacy obligations of hosting research data | We never possess user data |
| Vercel has no persistent disk (upstream needs one for DuckDB/SQLite/LanceDB) | The data engine moves into the browser: **DuckDB-WASM** |

The key enabler: **DuckDB — the exact engine AI Sheets uses on the server — ships an
official WASM build** that runs in the browser and persists to the Origin Private
File System (OPFS). Upstream also already uses transformers.js for embeddings, which
runs in-browser too. The architecture ports conceptually almost 1:1; it just changes
address from server to browser.

**Consequence to be explicit about:** this is now a *rebuild inspired by AI Sheets*
rather than a code-level fork. Upstream's Express server, Sequelize/SQLite metadata
layer, server-side DuckDB bindings, and LanceDB integration are all obsolete in this
architecture. What we reuse: the UX model (columns as prompts, validate-to-teach,
regenerate), the prompt templates, the import/export formats, and the DuckDB data
model. What we rewrite: essentially all runtime code, in a standard stack (§7).

## 3. Goals

- **G1 — Free forever:** a user with no money can build a dataset. Worst case they
  create a free OpenRouter account (one click, via OAuth) or run a model on-device.
- **G2 — Local-first data:** datasets and indexes are stored in-browser, exportable
  at any time as standard files (CSV/XLSX/Parquet). No server persistence, ever.
- **G3 — Zero-friction resume:** reopening the site on the same browser restores all
  sheets and settings with no login.
- **G4 — One key, one click:** the only credential the app asks for is an OpenRouter
  key, obtained via a "Connect OpenRouter" OAuth (PKCE) button — no manual key
  creation or pasting. Free-tier request budgets are tight (see R11), so the app is
  **budget-aware**: it shows remaining daily requests, batches rows per request where
  quality allows, resumes long jobs across sessions, and falls back to on-device
  models when the budget runs out.
- **G5 — Standard, Vercel-native stack:** Next.js + React + TypeScript. No niche
  frameworks (Qwik is dropped).
- **G6 — Keep the magic:** import → describe a column in natural language →
  generate/validate cells → iterate → export.

## 4. Non-goals

- Paid providers, billing, or operator-managed inference keys. (A user *can* paste a
  paid OpenAI/Anthropic key into the generic OpenAI-compatible slot — we don't block
  it — but the product is designed, documented, and curated around free tiers.)
- Server-side storage of any user data, including "just metadata."
- Cross-device sync in v1 (see §9 for the export/import escape hatch and a possible
  user-owned sync later).
- Accounts, profiles, or social features.
- Real-time collaboration.

## 5. Target users

Same as v0.1 (researchers, students/educators, data practitioners, privacy-conscious
users) — but sharpened: **people with no inference budget.** Classrooms are the
canonical case: 30 students open a URL, each connects a free key (or uses on-device
models), and everyone's data stays on their own laptop.

## 6. Product requirements

### P0 — v1

**Local-first data engine**
- R1. DuckDB-WASM as the in-browser dataset engine; persistence via OPFS.
- R2. Import: CSV/TSV/XLSX/Parquet via file picker or drag-drop; paste; blank sheet.
  All parsing happens client-side.
- R3. Export: CSV/XLSX/Parquet, generated client-side (no upload).
- R4. Storage manager UI: list sheets, sizes, browser storage quota used, delete.
- R5. **Durability warnings & backup:** clear messaging that data lives in this
  browser; one-click "Download backup" (a single archive of all sheets + column
  configs); import backup on any machine. The app prompts for backup before
  destructive actions and requests `navigator.storage.persist()` to reduce eviction risk.

**Identity & resume (no accounts)**
- R6. No signup/login. Sheets, keys, and preferences persist in browser storage
  keyed to the origin; revisiting resumes automatically.
- R7. All keys/settings stored client-side (localStorage/IndexedDB), never
  transmitted to Brain Cells infrastructure except transiently inside a proxied
  inference request (§8), never logged.

**Free inference (OpenRouter-only onboarding)**
- R8. **One-click connect via OAuth PKCE:** a "Connect OpenRouter" button sends the
  user to OpenRouter, which creates a user-controlled API key and redirects back;
  the app exchanges the code for the key entirely client-side. No manual key
  creation, no pasting. The key is stored in browser storage only (R7). A manual
  paste field exists as fallback. Disconnect = delete locally + link to revoke on
  OpenRouter.
- R9. **Free-models-only catalog:** the model picker lists OpenRouter `:free`
  variants (25+ models incl. DeepSeek, Llama, Qwen, Gemini-class). Paid models are
  hidden by default; a settings toggle can reveal them for users who choose to spend
  their own credits — but the product defaults to free-only.
- R10. **Zero-key mode:** on-device inference via WebGPU (WebLLM and/or
  transformers.js) for small models — no key, no network, fully private. Feature-
  detected; the default when no key is connected, and the fallback when the daily
  free budget is exhausted. Also used for embeddings/semantic features.
- R11. **Budget-aware scheduler:** OpenRouter's free tier allows ~20 requests/min and
  50 requests/day (1,000/day for accounts that have ever purchased $10 of credits;
  failed attempts count). The client-side scheduler: (a) shows a persistent
  remaining-budget meter; (b) **packs multiple rows into one request** where the
  task allows (classification/extraction over N rows per call), stretching 50
  requests to hundreds–thousands of cells; (c) throttles to the RPM cap and backs
  off on 429s without burning budget on retries; (d) persists queue state and
  resumes after tab close; (e) surfaces the "$10 once → 20× daily budget" unlock
  transparently, as the user's choice.
- R12. Per-column model selection from the `:free` catalog + on-device models.
- R12b. **Advanced escape hatch (not part of primary onboarding):** a generic
  OpenAI-compatible endpoint slot in settings for localhost/self-hosted gateways —
  Ollama, vLLM, LM Studio, or [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi)
  (a self-hosted MIT proxy aggregating 18+ free providers behind one endpoint,
  ideal for power users who want more free throughput than OpenRouter's tier).
  Since the app runs in the browser, localhost endpoints work naturally.

**Core loop (inherited from AI Sheets)**
- R13. AI columns from natural-language instructions; prompt templates; few-shot
  from user-validated cells; regenerate cell/column; inspect the exact prompt.
- R14. Concurrent generation bounded by provider limits (R11), with progress and
  cancel.

**Deployment & cost model (hard constraint: $0)**
- R15. **Fits Vercel Hobby (free) by design.** The entire product must operate within
  Hobby limits (100 GB transfer, 1M edge requests, 1M function invocations/month,
  10s function duration) with **zero paid supporting services** — no database, no
  auth service, no KV, no queue, no monitoring SaaS. Enforced by architecture:
  all state is client-side and inference goes browser→OpenRouter directly.
- R15b. **Bandwidth discipline:** heavy assets stay off our transfer budget —
  DuckDB-WASM loaded from its official CDN (jsDelivr), on-device model weights
  (WebLLM/transformers.js) fetched by the browser from Hugging Face's CDN. Vercel
  serves only the app shell (target < 2 MB compressed first load), immutably cached.
- R15c. Target: **zero server functions in the request path.** OpenRouter's OAuth
  PKCE exchange and chat completions are browser-direct (CORS-supported). A
  stateless proxy function exists only as contingency and is not deployed by default.
- R16. **Static-export portability:** the app must build as a pure static export so
  the same artifact deploys to Cloudflare Pages (unlimited free bandwidth) or GitHub
  Pages if demo traffic ever outgrows Vercel Hobby — or if Vercel's non-commercial
  Hobby terms become a concern. Vercel is the default, not a dependency.

### P1 — fast follow

- R17. Web-search enrichment columns (user's free Serper/Tavily-tier key, entered
  in advanced settings).
- R18. Push/pull datasets to Hugging Face Hub with the user's free HF token.
- R19. Shareable *column recipes* (prompt + model config as a small JSON/YAML file
  or URL fragment — no data included) so a teacher can hand students a pipeline.
- R20. OpenRouter free-catalog auto-refresh (their `/models` API, filtered to
  `:free`), so new free models appear without an app release.

### P2 — later

- R21. Optional user-owned sync: encrypt-and-push app state to the *user's own*
  GitHub repo/gist or Google Drive — cross-device continuity without us storing
  anything. Fits the no-server principle.
- R22. Image-generation columns where a free tier exists.
- R23. PWA/offline packaging (app shell offline + on-device models = fully offline
  dataset work).

## 7. Architecture & stack

```
┌────────────────────────── Browser (all state lives here) ─────────────────────────┐
│  Next.js/React UI ── virtualized grid (Glide Data Grid or TanStack Table+Virtual) │
│  Generation scheduler (rate-limit budgets, queue, resume)                         │
│  Provider adapters (OpenAI-compatible core + per-provider quirks)                 │
│  DuckDB-WASM (datasets, SQL) ── OPFS persistence                                  │
│  transformers.js / WebLLM (embeddings + zero-key generation, WebGPU)              │
│  localStorage/IndexedDB (keys, prefs, column configs, job state)                  │
└──────────────┬────────────────────────────────────────────┬───────────────────────┘
               │ direct HTTPS (CORS-friendly providers)     │ only for non-CORS providers
               ▼                                            ▼
   OpenRouter API (:free models;               Vercel Edge Function: stateless
   OAuth PKCE + chat completions)               pass-through proxy — only if ever needed
```

- **Framework:** Next.js (App Router) on Vercel — the most standard choice, first-class
  Vercel support, and gives us the edge-function proxy and marketing/docs pages in one repo.
- **Language:** TypeScript everywhere (per v0.1 analysis: the perf-critical engine is
  DuckDB's WASM/C++, not our code; TS maximizes OSS contributors).
- **Grid:** Glide Data Grid (canvas-based, proven to millions of rows) or TanStack
  Table + Virtual — spike both in week 1.
- **Heavy work off the main thread:** DuckDB-WASM and on-device models run in Web
  Workers so the grid stays responsive.
- **Server surface area:** ideally zero; realistically one stateless proxy route for
  providers without CORS, which streams request/response through without persisting
  or logging anything (enforced in code and stated in the privacy policy).

## 8. Privacy & security model

- **What leaves the browser:** only the prompt content (which may include cell data
  the user chose to send) to the provider the user selected — the same trust decision
  as using that provider directly. In zero-key/on-device mode, nothing leaves at all.
- **Keys:** stored in browser storage; sent only to the chosen provider (directly, or
  transiting the stateless proxy). Never persisted or logged server-side. Written
  threat model in SECURITY.md, including the XSS/extension risk inherent to
  browser-stored keys and our mitigations (strict CSP, no third-party scripts,
  dependency auditing in CI).
- **Telemetry:** none by default. If ever added, opt-in, anonymous, and never
  including cell content or keys.
- **The honest caveats, documented plainly:** (a) browser storage can be evicted or
  cleared — hence R5's backup prompts; (b) "free tier" providers may train on or
  retain inputs per their ToS — OpenRouter's model pages state each underlying
  provider's data policy, and the app surfaces it so users choose eyes-open;
  on-device mode is the escape hatch.

## 9. Data durability & portability

Local-first's weak spot is durability, so it's a first-class requirement, not a footnote:

1. `navigator.storage.persist()` requested on first save.
2. One-click full backup (archive of Parquet files + config JSON); drag-in restore.
3. Prominent export on every sheet.
4. (P2) user-owned encrypted sync to their GitHub/Drive.
5. Clear UX copy: "Your data lives in this browser. We can't recover it — back it up."

And the flip side is a marketing strength: *we cannot lose, sell, or leak your data,
because we never have it.*

## 10. Rollout plan

> **Status note:** this table is the original plan. Live status and the
> updated sequencing — including phases 3+ — are tracked in
> [`ROADMAP.md`](../ROADMAP.md) at the repo root.

| Phase | Scope | Exit criteria |
|---|---|---|
| **0. Skeleton** (2 wks) | Next.js app on Vercel; DuckDB-WASM + OPFS; grid spike; CSV import/export | Import a 100k-row CSV, browse smoothly, export, survive a browser restart |
| **1. Free inference MVP** (3–4 wks) | "Connect OpenRouter" PKCE flow; `:free` model catalog; AI columns with prompt loop; budget-aware scheduler with row batching | A new user connects OpenRouter in one click and generates a 500-cell column within the free budget (via batching), resuming after tab close |
| **2. Zero-key + polish** (3–4 wks) | WebLLM/transformers.js on-device mode; multi-provider scheduling; backup/restore; durability UX; docs | Full loop works with **no API key at all** on a WebGPU laptop; public demo launch |
| **3. Fast follows** | R17–R20 (web search, HF Hub, recipes, registry auto-refresh) | — |

## 11. Success metrics

- Time from first visit → first generated cell: **< 3 min** with a free key, < 1 min in zero-key mode.
- 100% of inference free at point of use; $0 operator inference spend by construction.
- Demo-site infrastructure cost = **$0/month** (Vercel Hobby, no paid services);
  the only optional cost is a custom domain (~$10–20/yr) — vercel.app subdomain is free.
- 100k-row sheet interactive < 2s; grid scroll ≥ 55fps.
- Zero server-side storage of user data — verifiable from the open-source code.
- OSS health: ≥ 5 external contributors and ≥ 3 community-added provider adapters in 6 months.

## 12. Risks

| Risk | Mitigation |
|---|---|
| **Single-provider dependency:** OpenRouter changes its free tier, PKCE flow, or ToS and the primary path breaks | Limits/catalog are data, not code; on-device mode is a floor that can't be revoked; R12b escape hatch reaches any OpenAI-compatible endpoint; the v0.2 multi-provider design remains on the shelf if needed |
| OpenRouter free budget too small for real work (50/day keyless-feeling tier) | Row batching (R11b) stretches requests 5–20×; transparent "$10 once → 1,000/day" unlock; on-device fallback |
| Free-tier ToS may prohibit third-party app usage | User authorizes via OpenRouter's own OAuth flow designed exactly for third-party apps — this is a supported use case |
| Browser storage eviction loses user work | §9: persist(), backup prompts, export-first UX |
| CORS issues | OpenRouter supports browser-direct calls (their PKCE flow exists for client-side apps); stateless Vercel proxy kept as contingency |
| WebGPU/on-device unavailable on low-end hardware | Feature-detect; free-key path remains; small CPU models via transformers.js as last resort |
| DuckDB-WASM limits (memory ceiling, OPFS quirks) vs. server DuckDB | Spike in Phase 0 with 1M-row datasets; document practical size limits honestly |
| Divergence from upstream means no code reuse | Accepted: we reuse UX/prompts/data model; the rewrite is the point (standard stack) |
| Row-batching quality risk (N rows per request can degrade per-cell quality) | Batch size per task type, validated in Phase 1 evals; user-visible batch toggle; single-row mode always available |

## 13. Licensing & attribution

Unchanged from v0.1: Apache 2.0, NOTICE crediting Hugging Face AI Sheets (for the
concept, UX model, and any ported prompt/template code), no HF branding.

## 14. Changelog

- **v0.3 (2026-07-03):** Provider decision: **OpenRouter is the only key users are
  asked for**, connected via its OAuth PKCE one-click flow; free-models-only catalog;
  budget-aware scheduler with row batching for the 50/day free tier; multi-provider
  registry and FreeLLMAPI demoted from flagship integration to the advanced
  OpenAI-compatible escape hatch (R12b).
- **v0.2 (2026-07-03):** Pivot per product direction: free-only inference via
  community-catalogued free LLM APIs + on-device WebGPU models; local-first browser
  storage (DuckDB-WASM/OPFS); no accounts/no server storage; Vercel + Next.js;
  Qwik and the v0.1 multi-tenant/BYOK-paid architecture dropped.
- **v0.1 (2026-07-03):** Initial draft: hosted multi-tenant BYOK fork on existing
  TS stack, phased Qwik→React migration.

## 15. Open questions (for discussion)

1. ~~Provider scope~~ **DECIDED (2026-07-03): users are asked for an OpenRouter key
   only**, obtained via the one-click OAuth PKCE flow (R8). FreeLLMAPI and other
   endpoints live behind the advanced OpenAI-compatible slot (R12b).
2. **Default batch size for row packing (R11):** how many rows per request by task
   type, and do we let users tune it? Needs Phase 1 quality evals.
3. **Grid choice:** Glide Data Grid vs. TanStack — decide via Phase 0 spike.
4. **Demo-site proxy abuse:** the stateless proxy forwards user keys but still costs
   Vercel invocations; is a simple per-IP throttle acceptable?
5. **Cookie vs. storage nuance:** "cookie grants access to where they left off" is
   implemented as origin-bound browser storage (no cookie needed, nothing server-side).
   Cross-device resume requires P2 user-owned sync — is same-device resume OK for v1?
6. **Name/domain check** for "Brain Cells" (braincells.dev? getbraincells.com?).
