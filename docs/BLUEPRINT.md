# Improvement Blueprint

A code-review pass over the whole app (2026-07-03) surfaced a set of
correctness, robustness, performance, accessibility, and testing gaps. This
document is the build plan for closing them. It is scoped to hardening what
already exists — the feature roadmap ([ROADMAP.md](../ROADMAP.md) Phase 3+)
is unchanged and deliberately not duplicated here.

Ordering favors data safety first: a local-first app lives or dies on never
losing a user's sheet.

## WP1 — Storage-layer data safety (`src/lib/duckdb/engine.ts`)

1. **Cross-tab single-writer guard.** OPFS DuckDB databases are
   single-writer; a second tab failing `db.open()` used to fall back to an
   in-memory database silently — fully functional-looking, all work lost on
   close. Now the engine takes a Web Lock (`braincells-db`) before opening
   OPFS. If another tab holds it, the engine reports mode `locked` (still
   in-memory, but the UI says so explicitly instead of pretending). The
   engine exposes `getEngineMode(): 'persistent' | 'memory' | 'locked'`;
   `isPersistent()` remains for compatibility.
2. **Durability failures surface.** `CHECKPOINT` failures were
   `console.warn`-only, so quota-exceeded conditions looked like successful
   saves. Checkpoint errors now reach the UI: explicit one-shot operations
   (import, restore, create) propagate them to the caller's error banner,
   and the debounced checkpoint path (WP3) reports through
   `subscribeEngineIssues()`, which both pages surface as an error banner.
3. **Transactions.** Multi-statement mutations (`deleteSheet`,
   `renameColumn`, `dropColumn`, `importBackupSheet`) run inside
   `BEGIN`/`COMMIT` with `ROLLBACK` on failure, so a mid-sequence crash can
   no longer strand half-updated catalog tables — or, in the restore path,
   drop the live table without its replacement.
4. **Boot failure is retryable.** A rejected `statePromise` was cached
   forever, bricking every subsequent call until reload. It now clears on
   rejection so the next call retries.
5. **Schema versioning.** A `_meta` table stores `schema_version`, and boot
   runs an ordered migration list (currently empty) for databases created at
   older versions. This is scaffolding: the point is that the *next* schema
   change ships as a migration instead of breaking existing OPFS databases.

## WP2 — Generation-loop robustness (`src/lib/ai/*`, `src/lib/openrouter/client.ts`)

1. **`max_tokens` scales with batch size.** A fixed 2048 guaranteed
   truncation for large batches — the batch request failed to parse, then
   fell back to N single requests, making batching cost *more* budget than
   no batching. Batch requests now request `512 + 400×rows` tokens (capped
   at 8000).
2. **Transient 5xx retry + request cancellation.** Only 429s were retried;
   a 502 counted straight toward the three-strikes run abort. 500/502/503/
   504 and network failures now use the same backoff schedule. Requests
   carry an `AbortSignal` (user Stop + a 120s per-request timeout), so
   "Stop" no longer waits for a hung request to return on its own.
3. **Empty-output accounting.** Blank model output is stored as `NULL`,
   which reads as "still pending" on the next run — a model that reliably
   returns empty for a row would silently burn budget on it every resume.
   Runs now count empty outputs and surface them in the result notes.
4. **Input truncation.** Cell values are truncated (4000 chars, with a
   marker) before prompt interpolation, in both single and batch modes, so
   one huge cell can't produce an oversized, always-failing request.
5. **Cross-tab-safe budget counter.** `recordAttempt` was read-modify-write
   on one localStorage slot; two tabs generating concurrently clobbered each
   other and undercounted. It now serializes through the Web Locks API where
   available.

## WP3 — Performance at the advertised 100k-row scale

1. **Debounced checkpoint.** Every single-cell edit ran a full
   `CHECKPOINT` (a WAL rewrite to OPFS). Routine writes now coalesce into a
   trailing-debounced checkpoint, flushed eagerly on `pagehide`/tab-hide so
   durability is preserved at the moment it matters. One-shot heavyweight
   operations (import, restore, backup) still checkpoint synchronously.
2. **Single-statement batch writes.** `updateColumnCells` issued one
   round-trip per row (a 200-cell batch = 200 awaited worker RPCs). It now
   writes one `UPDATE … FROM (VALUES …)` statement.
3. **Range-predicate pagination.** `getRows` used `LIMIT/OFFSET`, which
   re-scans and sorts everything before the offset — O(offset) per page at
   row 90,000. Row keys are dense by construction (all creation paths number
   0..n-1 and there is no row deletion), so pages are now fetched with a
   `row_key` range predicate, with an automatic fallback to the OFFSET path
   if a page ever comes back short.
4. **SQL-side pending-row collection.** The generator materialized every
   pending row in JS before generating. The "cell is empty and not
   validated" filter now runs in SQL (`getPendingRows`/`countPendingRows`)
   and the generator streams chunks with a row-key cursor.
5. **Backup progress.** Backup shows per-sheet progress instead of a single
   "Preparing…" for a potentially minutes-long serialization.

Deferred, documented here so it isn't mistaken for an oversight:
`listSheets`' per-sheet `count(*)` (columnar counts are cheap in DuckDB;
caching counts in `_sheets` adds write-path complexity for little gain) and
moving SheetJS XLSX work off the main thread (worth doing, but it is an
isolated project — nothing else depends on it).

## WP4 — Accessibility & UX polish

1. **Visible focus and hover.** Buttons/links get `:focus-visible` outlines
   and hover states; inputs keep a visible focus treatment instead of
   `outline-none` alone. The app is entirely button/grid-driven, so this was
   the largest accessibility gap.
2. **Announced status.** Banners (generation progress, errors, notices) get
   `role="status"`/`role="alert"` so screen readers hear "generation
   finished" and "import failed".
3. **Dark mode.** Design tokens flip under `prefers-color-scheme: dark`;
   the canvas-rendered grid gets a parallel dark theme (it can't inherit CSS
   variables) that tracks the media query live.
4. **Modal focus management.** Dialogs trap Tab within the panel and
   restore focus to the trigger on close (they already handled Escape and
   initial focus).
5. **No more silent validation failures.** The `.catch(() => {})` around
   validate-on-edit writes told users their edit "teaches future
   generations" even when the validation write failed; failures now surface.
   Likewise a failed `setJobStatus('stopped')` (which could leave a job
   auto-resuming forever) is reported.
6. **Keyboard path for validate-to-teach.** `Ctrl/Cmd+Shift+V` toggles
   validation on the selected AI-column cell — the feature was previously
   right-click-only. (Touch long-press already maps to the context menu in
   Glide.)
7. **Menus stay on screen.** Header/cell context menus clamp to the grid
   container instead of overflowing at the right/bottom edges.
8. **Visible eviction warning.** The storage meter's "eviction possible"
   state was a `title=` tooltip, invisible on touch and to assistive tech;
   it is now visible text.

## WP5 — Security hardening

1. **Guarded key storage.** `storeKey` was the one unguarded localStorage
   write; in storage-restricted contexts a *successful* OAuth exchange ended
   in a raw exception. It now throws a friendly, actionable error.
2. **Bounded error bodies.** `runTestCompletion` interpolated the entire
   response body into thrown errors; now sliced like the rest of the client.
3. **Documented CSP.** SECURITY.md now specifies the exact
   Content-Security-Policy deployers should set (the app's full origin list:
   self-hosted DuckDB bundles via blob: workers, OpenRouter, Hugging Face
   CDN for WebLLM weights). Set as headers at the hosting layer — a meta tag
   can't cover workers and frame-ancestors, and hard-coding it in the app
   would break self-hosters with different mirrors.

Considered and deliberately not done:
- **OAuth `state` parameter**: OpenRouter's PKCE flow is not documented to
  echo `state` back, so verifying it would break the connect flow; the
  one-shot verifier already prevents the code-injection CSRF this would
  address (an attacker's code can't be exchanged against our verifier).
- **Delimiting single-mode prompt inputs**: inline `{{column}}`
  interpolation *is* the product's prompt model; wrapping values in
  delimiters changes every prompt's shape. Batch mode already JSON-encodes
  rows; truncation (WP2.4) bounds single mode. Revisit if prompt inspection
  (Phase 3) shows real-world injection problems.

## WP6 — Testability

1. **Extract the generation lifecycle.** `jobStatusFor`, `describeResult`,
   and the queued-job auto-resume loop move from the 400-line `SheetView`
   component into `src/lib/ai/lifecycle.ts` with injected dependencies —
   correctness-sensitive resume semantics become unit-testable.
2. **Unit tests where the risk is.** New tests: `generate.ts` (empty-output
   notes, 5xx retry, too-many-failures, abort) with mocked engine/provider;
   `lifecycle.ts` resume paths; `connection.ts` key lifecycle; truncation;
   budget locking.
3. **e2e failure paths.** The suite proved the product works but not that it
   fails gracefully. Added: invalid restore zip → error banner (app stays
   usable), and a generation run against a failing mock → too-many-failures
   banner with a stopped (non-auto-resuming) job.
