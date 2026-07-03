# Brain Cells — Product Requirements Document (Draft v0.1)

**Status:** Draft for discussion
**Author:** N. Goldblatt (with Claude)
**Date:** 2026-07-03
**Upstream:** Fork of [Hugging Face AI Sheets](https://github.com/huggingface/aisheets) (Apache 2.0)

---

## 1. Summary

Brain Cells is an open-source, AI-powered spreadsheet for building, enriching, and
transforming datasets with no code. It is a fork of Hugging Face AI Sheets, rebranded
and re-architected around two core product changes:

1. **Hosted, multi-tenant web app with bring-your-own-key (BYOK) inference.** Users
   sign in, paste their own API keys (OpenAI, Anthropic, Hugging Face, OpenRouter,
   Google, local/Ollama, or any OpenAI-compatible endpoint), and all inference is
   billed to *their* accounts. The host operates the app, not the models.
2. **A leaner, more maintainable codebase.** The upstream stack (Qwik + Express +
   TypeScript) works but carries maintainability risk. This PRD evaluates a
   language/framework migration and proposes a phased path rather than a big-bang
   rewrite (see §8).

Self-hosting via Docker remains a first-class deployment mode.

## 2. Background: what we are forking

AI Sheets is ~22k lines of TypeScript across 223 source files:

| Layer | Upstream implementation | Notes |
|---|---|---|
| Frontend | Qwik / QwikCity, Tailwind, qwik-ui | Niche framework; small hiring/contributor pool |
| Server | Express (Node), server$ RPC-style calls | Thin; mostly orchestration and glue |
| Dataset engine | DuckDB (`@duckdb/node-api`) + Apache Arrow | Native C++ core; does the heavy lifting |
| App metadata | SQLite via Sequelize | Users, datasets, columns, processes |
| Vector search | LanceDB + transformers.js embeddings | Powers source retrieval / RAG for cells |
| Inference | `@huggingface/inference` (Inference Providers) + custom OpenAI-compatible endpoints | Single-tenant: one `HF_TOKEN` or one OAuth session |
| Web search | Serper API + Playwright scraping | Optional, keyed by `SERPER_API_KEY` |
| Auth | Hugging Face OAuth or static `HF_TOKEN` | HF-centric |

Key insight for the rewrite discussion: **the performance-critical paths are already
native code** (DuckDB, Arrow, Lance) or **network-bound** (LLM inference). The
TypeScript layer is orchestration.

## 3. Goals

- **G1 — Rebrand:** Ship as "Brain Cells" with new identity, repo, and docs. Preserve
  Apache 2.0 license and upstream attribution; remove Hugging Face trademarks/branding.
- **G2 — BYOK:** Users supply their own provider keys. The app never bills inference to
  the operator. Support multiple providers per user, per-column model selection.
- **G3 — Hosted multi-tenancy:** One deployment serves many users with isolated data,
  generic auth (not HF-only), and per-user resource limits.
- **G4 — Maintainability:** Reduce framework risk and make the codebase approachable
  for open-source contributors; establish a clean API boundary so components can be
  replaced independently.
- **G5 — Keep the magic:** Retain the core loop that makes AI Sheets good — import
  data → describe a column in natural language → generate/validate cells → iterate on
  prompts → export (CSV/Parquet/HF datasets).

## 4. Non-goals (v1)

- Operating our own inference or reselling model access (no markup billing, no pooled keys).
- Real-time multi-user collaboration on a sheet (Google-Sheets-style cursors). Later.
- A general-purpose spreadsheet (formulas, pivot tables). Brain Cells is a *dataset
  builder*, not an Excel replacement.
- Mobile apps.
- Replacing DuckDB/Lance — the data engine stays.

## 5. Target users

1. **Researchers & academics** building labeled/synthetic datasets who have their own
   API keys or institutional endpoints and can't send data through a third party's billing.
2. **Data/ML practitioners** enriching CSVs (classification, extraction, cleaning,
   translation) who want a UI instead of writing a pipeline script.
3. **Educators & students** — free tool, own keys, easy classroom deployment.
4. **Privacy-conscious teams** pointing the app at local models (Ollama, vLLM) or
   internal OpenAI-compatible gateways.

## 6. Product requirements

### P0 — must ship in v1

**Rebrand**
- R1. All UI, docs, Docker images, and package metadata renamed to Brain Cells.
- R2. `NOTICE`/README attribution to Hugging Face AI Sheets per Apache 2.0.

**Authentication & tenancy**
- R3. Generic auth: email magic link and/or GitHub/Google OAuth (HF OAuth becomes
  optional, not required). Pluggable so self-hosters can run single-user mode with no auth.
- R4. Per-user data isolation: datasets, DuckDB files, embeddings, and metadata are
  scoped to the owning user. No cross-tenant reads.
- R5. Per-user quotas configurable by the operator: max datasets, max rows, max
  storage, max concurrent generation jobs.

**BYOK inference**
- R6. Settings page where a user registers one or more provider credentials:
  - OpenAI, Anthropic, Hugging Face Inference Providers, OpenRouter, Google (Gemini),
    and **any OpenAI-compatible base URL + model name** (covers Ollama, vLLM, LM Studio,
    Azure OpenAI, institutional gateways).
- R7. Key security (see §7): keys encrypted at rest, never logged, never sent to the
  browser after entry, redacted in errors/telemetry, revocable and rotatable by the user.
- R8. Model picker per column lists models available from the user's registered
  providers; provider adapters normalize chat-completion, streaming, and error shapes.
- R9. Graceful degradation: with no key registered, the app still does import,
  browse, manual edit, and export — inference features prompt the user to add a key.
- R10. Web search enrichment is also BYOK (user's own Serper or compatible key);
  disabled otherwise.

**Core loop (inherited, must not regress)**
- R11. Import: CSV/TSV/XLSX/Parquet upload, paste, blank sheet; (P1: HF datasets,
  Google Sheets).
- R12. AI columns: natural-language column instructions, few-shot from validated
  cells, prompt templates (mustache), per-column model/provider, concurrent cell
  generation with configurable parallelism.
- R13. Iteration: regenerate a cell/column, thumbs-up validation feeding examples,
  edit prompts, view the exact prompt sent.
- R14. Export: CSV/XLSX/Parquet download; (P1: push to HF Hub with the user's HF key).

### P1 — fast follow

- R15. Dataset sharing: read-only share links; duplicate ("remix") a shared sheet.
- R16. Push-to-Hub and import-from-Hub using the user's HF credential.
- R17. Image generation columns via user's provider (upstream hardcodes HF for this).
- R18. Operator dashboard: usage, storage, active jobs (no key material visible, ever).
- R19. Prompt/pipeline export: download a sheet's column definitions as a config
  (YAML) runnable by the existing batch scripts.

### P2 — later

- R20. Team workspaces (shared datasets, shared *named* keys with member-level permissions).
- R21. Realtime collaboration.
- R22. Plugin/adapter API for custom column transforms.

## 7. BYOK key handling — security requirements

This is the trust-defining feature of a hosted deployment; it gets its own section.

- **Server-side proxy model.** The browser never calls model providers directly and
  never holds long-lived keys. All inference goes through the Brain Cells backend,
  which attaches the user's key. (Direct-from-browser was considered — it avoids
  custody entirely — but breaks on CORS for major providers, prevents server-side
  generation jobs/retries, and leaks keys to browser extensions. Rejected for v1.)
- **Encryption at rest:** provider keys encrypted with per-user data keys wrapped by
  an operator master key (envelope encryption; master key from env/KMS). DB dumps
  alone must not reveal keys.
- **Write-only UI:** after entry, the UI shows only a label + last 4 characters.
- **Redaction:** keys scrubbed from logs, error messages, and telemetry at the
  transport layer, not by convention.
- **Session option:** a "don't store — this session only" mode keeping the key in
  server memory bound to the session, for users unwilling to persist keys.
- **Deletion is deletion:** removing a key purges ciphertext immediately.
- **Operator threat model documented** in SECURITY.md: a hosted operator *could*
  technically read keys at inference time; we say so plainly and make self-hosting
  the zero-trust answer.

## 8. Technology direction — the rewrite question

### 8.1 What "faster and easier to maintain" actually means here

Two different problems hide in that phrase, and they have different answers:

- **Runtime speed:** cell generation is bounded by LLM latency; dataset operations run
  in DuckDB/Arrow/Lance (native C++/Rust). Rewriting the ~22k-line TypeScript
  orchestration layer in Rust or Go would improve almost nothing a user can feel.
- **Maintainability:** the real risk is **Qwik**, a niche frontend framework with a
  small community, few experienced contributors, and an unusual resumability model
  that makes onboarding hard. Secondary risks: Sequelize (dated ORM), RPC-style
  `server$` calls that couple frontend and backend, thin test coverage.

**Conclusion: this is a frontend-framework and architecture problem, not a backend
language problem.** A big-bang rewrite of a working 22k-line app is the classic way
to stall a fork before it ships.

### 8.2 Options considered

| Option | Runtime speed gain | Maintainability gain | Cost/risk | Verdict |
|---|---|---|---|---|
| **A. Keep TS; migrate Qwik → React (Next.js or Vite+React), extract typed REST/WS API, Drizzle ORM** | ~none (already fine) | **High** — largest contributor pool of any stack; kills the Qwik risk; API boundary enables future swaps | Medium (frontend port; backend logic reused nearly as-is) | ✅ **Recommended** |
| B. Full rewrite in Rust (Axum) + React | Marginal (I/O-bound) | Mixed — excellent Arrow/DuckDB/Lance fit (Lance is Rust-native), but small OSS contributor pool for app code | High — months before feature parity | Defer; revisit per-service (§8.3) |
| C. Full rewrite in Go + React | Marginal | Mixed — simple language, but weak Arrow/DuckDB bindings and weak AI-SDK ecosystem vs TS/Python | High | ❌ Poor ecosystem fit |
| D. Full rewrite in Python (FastAPI) + React | **Negative** (slower runtime, worse concurrency story than Node for this workload) | Good for data/ML contributors; duckdb/lancedb bindings are first-class | High, plus perf regression risk | ❌ Not "faster" |
| E. Keep Qwik, BYOK only | none | none — Qwik risk compounds | Lowest short-term | ❌ Kicks the can |

### 8.3 Recommended architecture direction

1. **One language end-to-end: TypeScript.** Node 22 (or Bun, evaluated in Phase 2)
   running a typed HTTP + WebSocket API. All upstream services (DuckDB, Lance,
   inference adapters, websearch) port with minimal changes.
2. **Frontend: React** — Vite + React + TanStack (Router/Query/Table/Virtual) +
   Tailwind, or Next.js if we want SSR/marketing pages in-repo. Rationale: maximum
   contributor familiarity for an OSS project; the table/virtualization ecosystem
   (TanStack Table + Virtual, Glide Data Grid) is the best available for
   spreadsheet UIs.
3. **Hard API boundary** (`/api/v1`, OpenAPI-documented): the spreadsheet UI is just
   an API client. This is what makes any *future* backend language swap (e.g., a Rust
   generation-worker service if scale ever demands it) possible without touching the UI,
   and it gives power users a scriptable API for free.
4. **Replace Sequelize with Drizzle** (or Kysely) on SQLite/Postgres — typed, light,
   maintained. SQLite default for self-host; Postgres option for hosted multi-tenant.
5. **Provider adapter layer:** one interface (`generate`, `stream`, `listModels`,
   `validateKey`) with adapters per provider; the OpenAI-compatible adapter is the
   universal fallback. Consider Vercel AI SDK as the implementation base rather than
   hand-rolling.

### 8.4 What we deliberately keep

DuckDB (dataset engine), Apache Arrow (interchange), LanceDB (vectors), Parquet
(storage), the prompt-templating approach, and the batch scripts. These are the parts
that are already fast and already correct.

## 9. Rollout plan

| Phase | Scope | Exit criteria |
|---|---|---|
| **0. Fork & rebrand** (1–2 wks) | Rename, NOTICE/attribution, CI, Docker image, strip HF-only assumptions from config | Brain Cells self-hosts via one `docker run` with zero HF dependencies required |
| **1. BYOK on current stack** (3–5 wks) | Provider adapter layer, key vault (§7), settings UI, generic auth, per-user isolation & quotas | A user can sign up on a hosted instance, add an OpenAI/Anthropic/HF/Ollama key, and run the full import→generate→export loop on their own billing |
| **2. Re-platform** (6–10 wks, parallelizable after Phase 1 API work) | Extract `/api/v1`; port UI Qwik→React; Sequelize→Drizzle; Postgres option | Feature parity with Phase 1 on the new frontend; Qwik removed |
| **3. Fast follows** | Sharing, push-to-Hub, image columns, operator dashboard (R15–R19) | — |

Phases 0–1 ship user-visible value on the existing stack **before** any migration —
if the rewrite stalls, we still have a working product.

## 10. Success metrics

- Time-to-first-generated-cell for a new hosted user < 5 minutes (sign-up → key → cell).
- ≥ 3 providers actively used across the user base within 60 days of launch.
- Self-host setup (Docker) ≤ 2 commands, no required env vars for single-user mode.
- Zero key-material incidents; keys never present in logs (verified by automated scan in CI).
- OSS health: median first-response on issues < 1 week; ≥ 5 external contributors in 6 months.
- Post-Phase-2: cold-load of a 100k-row sheet interactive < 2s (virtualized grid).

## 11. Risks

| Risk | Mitigation |
|---|---|
| Rewrite stalls the fork (second-system effect) | Phases 0–1 ship on the existing stack; Phase 2 is behind a hard API boundary and can pause without breaking users |
| Key custody breach on hosted instance | Envelope encryption, redaction at transport layer, session-only mode, documented threat model, self-host escape hatch |
| Upstream (aisheets) keeps evolving; fork drifts | Decide early: hard fork (own roadmap) vs. tracking fork. Recommendation: **hard fork** — BYOK + multi-tenancy diverge too much to track |
| Provider API churn | Thin adapters + OpenAI-compatible fallback; adapter conformance tests |
| Multi-tenant DuckDB resource abuse (one user's 10M-row query starves others) | Per-user job queue, row/storage quotas (R5), worker process isolation in Phase 2 |
| Trademark exposure | No "Hugging Face"/"AI Sheets" in branding; attribution only in NOTICE/README |

## 12. Licensing & attribution

- Upstream is **Apache 2.0** — forking, renaming, and rebranding are permitted.
- Obligations: retain the LICENSE, add a `NOTICE` file stating the project is derived
  from Hugging Face AI Sheets, and mark modified files as changed (a repo-level
  statement + git history satisfies this in practice).
- Brain Cells remains Apache 2.0 (recommended — least friction for adoption and for
  merging any upstream code later).

## 13. Open questions (for discussion)

1. **Hard fork vs. tracking fork?** (PRD assumes hard fork.)
2. ~~**Hosted offering scope**~~ **DECIDED (2026-07-03): "deploy your own" is the
   primary story; we also run a free public demo site.** Implications: docs and
   Docker/one-click deploy paths are first-class deliverables; the demo site needs
   tight per-user quotas (R5) and possibly ephemeral data retention to stay
   affordable — since inference is BYOK, the demo's only real costs are storage and
   compute for DuckDB jobs.
3. **Phase 2 frontend:** Vite+React SPA (simpler) vs. Next.js (SSR, but heavier)?
4. **Bun vs. Node** for the Phase 2 server — real gains vs. compatibility risk
   (duckdb/lance native modules)?
5. **Postgres from day one** for the hosted instance, or SQLite until it hurts?
6. **Anthropic/OpenAI usage policies:** confirm BYOK proxying complies with provider
   ToS (it generally does — the user is the API customer — but document it).
7. **Name check:** "Brain Cells" trademark/domain availability.
