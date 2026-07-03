# ADR 0002: Pin @duckdb/duckdb-wasm to a stable release (1.32.0)

**Status:** Accepted (2026-07-03)

## Context

The npm `latest` dist-tag of `@duckdb/duckdb-wasm` points at rolling dev builds
(`1.33.1-dev57.0` at the time of writing), not at the newest stable release.
During Phase 0 browser verification, the dev build had **broken OPFS
persistence**: opening `opfs://…` created the database files but every write
stayed in an in-memory buffer (the engine logged `Buffering missing file:
opfs:/…` — note the collapsed scheme), so both files remained 0 bytes and all
sheets vanished on reload. The stable `1.32.0` release persists correctly
(verified end-to-end in `e2e/verify.mjs`: data survives a full page reload).

Two related operational facts, learned the hard way and worth keeping:

1. **Parquet read/write is a DuckDB extension**, autoloaded over HTTPS from
   `extensions.duckdb.org` keyed by the embedded DuckDB library version (for
   1.32.0: `v1.4.3/wasm_eh/parquet.duckdb_extension.wasm`). In environments
   that block that host, Parquet import/export fails (on the `eh` build it
   surfaces as a raw wasm trap, `table index is out of bounds`). The engine
   exposes `globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO` to point at a mirror;
   the e2e suite self-hosts the extension this way.
2. The engine likewise exposes `globalThis.BRAINCELLS_DUCKDB_BUNDLES` to
   self-host the WASM bundles instead of jsDelivr (air-gapped deploys, tests).

## Decision

Pin `@duckdb/duckdb-wasm` to the exact stable release **1.32.0**. Never track
`latest`. On upgrades: pick a stable (non `-dev`) version, update the DuckDB
library version constant in `e2e/verify.mjs` (check `PRAGMA version`), and run
`pnpm e2e` — the OPFS-persistence and Parquet checks exist precisely to catch
these regressions.
