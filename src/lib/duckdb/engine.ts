/**
 * Brain Cells data engine: DuckDB-WASM in a Web Worker, persisted to OPFS.
 *
 * The DuckDB engine itself runs inside a dedicated Web Worker (created by
 * AsyncDuckDB from the official jsDelivr bundle, per PRD R15b), so queries
 * never block the UI thread. This module is the typed main-thread API.
 *
 * The whole database lives in a single OPFS file (`opfs://brain-cells.db`);
 * each sheet is a table plus a row in the `_sheets` catalog table. WebKit
 * browsers (Safari, and every browser on iOS) use the IndexedDB snapshot
 * backend instead: DuckDB runs in memory and every committed write refreshes
 * a versioned IndexedDB snapshot. Browsers with neither OPFS nor IndexedDB
 * fall back to truly ephemeral memory. `getEngineMode()` reports the result.
 */
import * as duckdb from '@duckdb/duckdb-wasm';
import { type Table, tableFromIPC, tableToIPC } from 'apache-arrow';
import {
  FALLBACK_VERSION,
  type FallbackSheet,
  type FallbackSnapshot,
  indexedDbSupported,
  readFallbackSnapshot,
  writeFallbackSnapshot,
} from './idbSnapshot';
import {
  allDefaultColumnNames,
  defaultColumnName,
  ident,
  lit,
  newSheetId,
  type PendingFilter,
  pendingWhere,
  ROW_KEY,
  sheetTable,
} from './sql';
import { prefersIndexedDbStorage } from './storagePreference';
import type {
  CellValue,
  ColumnInfo,
  ColumnMeta,
  ColumnValidations,
  ExportFormat,
  GenerationJob,
  JobStatus,
  RowPage,
  SheetInfo,
  SheetMeta,
  StorageEstimate,
} from './types';

const DB_PATH = 'opfs://brain-cells.db';
const PERSIST_REQUESTED_KEY = 'braincells.storage.persist-requested';
/** Web Lock held by the tab that owns the OPFS database (single-writer). */
const TAB_LOCK_NAME = 'braincells-db';

/**
 * How the engine's storage ended up:
 * - 'persistent': the OPFS database is open; data survives the tab.
 * - 'indexeddb': OPFS is unavailable, but sheets are snapshotted to
 *   IndexedDB after writes, so they survive reloads/tab eviction.
 * - 'memory': neither OPFS nor IndexedDB is usable (e.g. private browsing);
 *   data is ephemeral.
 * - 'locked': another tab already owns the OPFS database, so this tab runs
 *   in-memory. Data typed here is ephemeral AND invisible to the other tab.
 */
export type EngineMode = 'persistent' | 'indexeddb' | 'memory' | 'locked';

interface EngineState {
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
  mode: EngineMode;
}

let statePromise: Promise<EngineState> | null = null;

// ---------------------------------------------------------------------------
// Engine issues: asynchronous storage failures (a debounced CHECKPOINT that
// couldn't flush, e.g. quota exceeded) that no caller is awaiting. Pages
// subscribe and surface them — a durability failure must never be silent.
// ---------------------------------------------------------------------------

type EngineIssueListener = (message: string) => void;
const issueListeners = new Set<EngineIssueListener>();

export function subscribeEngineIssues(listener: EngineIssueListener): () => void {
  issueListeners.add(listener);
  return () => issueListeners.delete(listener);
}

function notifyEngineIssue(message: string): void {
  for (const listener of issueListeners) listener(message);
}

/**
 * DuckDB-WASM assets are served same-origin from /duckdb-dist, staged into
 * public/ from node_modules by scripts/stage-duckdb.mjs at dev/build time —
 * no runtime CDN dependency. Deployments that would rather serve them from
 * elsewhere (e.g. jsDelivr via duckdb.getJsDelivrBundles()) can point this
 * global at other bundles before the first sheet operation.
 */
declare global {
  var BRAINCELLS_DUCKDB_BUNDLES: duckdb.DuckDBBundles | undefined;
  /**
   * Base URL of a DuckDB extension repository mirror. Parquet support is a
   * DuckDB extension autoloaded from extensions.duckdb.org; environments
   * that can't reach it can self-host `{repo}/{duckdb-version}/wasm_eh/
   * parquet.duckdb_extension.wasm` and point this at `{repo}`.
   */
  var BRAINCELLS_DUCKDB_EXTENSION_REPO: string | undefined;
  /**
   * Test hook: force the IndexedDB snapshot backend in browsers that would
   * otherwise use OPFS (CI runs Chromium).
   */
  var BRAINCELLS_FORCE_MEMORY_STORAGE: boolean | undefined;
}

function sameOriginBundles(): duckdb.DuckDBBundles {
  const base = `${location.origin}/duckdb-dist`;
  return {
    mvp: {
      mainModule: `${base}/duckdb-mvp.wasm`,
      mainWorker: `${base}/duckdb-browser-mvp.worker.js`,
    },
    eh: {
      mainModule: `${base}/duckdb-eh.wasm`,
      mainWorker: `${base}/duckdb-browser-eh.worker.js`,
    },
  };
}

async function resolveBundle(): Promise<duckdb.DuckDBBundle> {
  const bundles = globalThis.BRAINCELLS_DUCKDB_BUNDLES ?? sameOriginBundles();
  return duckdb.selectBundle(bundles);
}

/**
 * Try to take the cross-tab writer lock. OPFS DuckDB files are single-writer:
 * without this, a second tab's `db.open()` fails and it silently ran
 * in-memory — looking fully functional while every edit was doomed to vanish
 * on close. The lock is held for the page's lifetime, unless OPFS turns out
 * to be unusable and the tab falls back to IndexedDB (then it is released so
 * other tabs are not locked out of the fallback).
 */
interface TabLock {
  acquired: boolean;
  /** Release the lock (used when OPFS turns out to be unusable). */
  release: () => void;
}

async function acquireTabLock(): Promise<TabLock> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  // No Web Locks API: keep the old behavior (allow the open).
  if (!locks?.request) return { acquired: true, release: () => {} };
  return new Promise((resolve) => {
    let releaseHold: () => void = () => {};
    const hold = new Promise<void>((r) => {
      releaseHold = r;
    });
    locks
      .request(TAB_LOCK_NAME, { ifAvailable: true }, (lock) => {
        resolve({
          acquired: lock !== null,
          release: () => releaseHold(),
        });
        if (lock === null) return undefined;
        return hold; // hold until the tab closes or we release it
      })
      .catch(() => resolve({ acquired: true, release: () => {} }));
  });
}

/**
 * Current schema version, stamped into `_meta`. Bump it together with an
 * entry in MIGRATIONS — `CREATE TABLE IF NOT EXISTS` alone cannot alter
 * tables that already exist in a user's OPFS database.
 */
const SCHEMA_VERSION = 1;

/** MIGRATIONS[v] upgrades a version-v database to version v+1. */
const MIGRATIONS: Record<number, (conn: duckdb.AsyncDuckDBConnection) => Promise<void>> =
  {};

async function migrateSchema(conn: duckdb.AsyncDuckDBConnection): Promise<void> {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS _meta (
      key VARCHAR PRIMARY KEY,
      value VARCHAR NOT NULL
    )
  `);
  const raw = await scalar(conn, `SELECT value FROM _meta WHERE key = 'schema_version'`);
  // Databases predating _meta have today's schema; stamp them as version 1.
  let version = raw === null ? SCHEMA_VERSION : Number(raw);
  if (!Number.isInteger(version) || version < 1) version = SCHEMA_VERSION;
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `This database was created by a newer version of Brain Cells (schema v${version}); refusing to modify it.`,
    );
  }
  for (; version < SCHEMA_VERSION; version++) {
    const migrate = MIGRATIONS[version];
    if (!migrate) throw new Error(`Missing migration from schema v${version}`);
    await migrate(conn);
  }
  await conn.query(
    `INSERT OR REPLACE INTO _meta (key, value)
     VALUES ('schema_version', ${lit(String(SCHEMA_VERSION))})`,
  );
}

async function boot(): Promise<EngineState> {
  const bundle = await resolveBundle();
  if (!bundle.mainWorker) throw new Error('No DuckDB-WASM worker bundle available');

  // Wrap the worker script in a same-origin blob that importScripts() it —
  // the documented duckdb-wasm pattern. Works for our same-origin default
  // and keeps the BRAINCELLS_DUCKDB_BUNDLES override free to point at a CDN.
  //
  // Safari/WebKit workers have historically not exposed the OPFS constructors
  // as globals (`FileSystemSyncAccessHandle` / `FileSystemFileHandle`), and
  // duckdb-wasm 1.32 checks `instanceof` on them in dropFile() — which made
  // even ordinary CSV imports throw after falling back to memory. Define
  // duck-typed placeholders only where the worker lacks the real globals.
  const polyfill = `
    if (typeof self.FileSystemSyncAccessHandle === 'undefined') {
      self.FileSystemSyncAccessHandle = class FileSystemSyncAccessHandle {
        static [Symbol.hasInstance](value) {
          return !!value && typeof value.getSize === 'function' &&
            typeof value.read === 'function' && typeof value.write === 'function' &&
            typeof value.truncate === 'function';
        }
      };
    }
    if (typeof self.FileSystemFileHandle === 'undefined') {
      self.FileSystemFileHandle = class FileSystemFileHandle {
        static [Symbol.hasInstance](value) {
          return !!value && typeof value.createSyncAccessHandle === 'function' &&
            typeof value.getFile === 'function';
        }
      };
    }
  `;
  const workerUrl = URL.createObjectURL(
    new Blob([`${polyfill}\nimportScripts(${JSON.stringify(bundle.mainWorker)});`], {
      type: 'text/javascript',
    }),
  );
  const worker = new Worker(workerUrl);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);

  let mode: EngineMode = 'persistent';
  const preferFallback = prefersIndexedDbStorage({
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    hasOpfsDirectory:
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function',
    forceFallback: Boolean(globalThis.BRAINCELLS_FORCE_MEMORY_STORAGE),
  });
  if (preferFallback) {
    // No OPFS: the cross-tab writer lock only applies to OPFS databases.
    // Taking it anyway made a lingering tab (e.g. iOS Safari restoring an old
    // session) lock every new tab into an empty in-memory database, which
    // then showed "Sheet not found" for sheets already saved in IndexedDB.
    mode = indexedDbSupported() ? 'indexeddb' : 'memory';
    await db.open({ path: ':memory:' });
  } else {
    const lock = await acquireTabLock();
    if (!lock.acquired) {
      mode = 'locked';
      await db.open({ path: ':memory:' });
    } else {
      try {
        await db.open({ path: DB_PATH, accessMode: duckdb.DuckDBAccessMode.READ_WRITE });
      } catch {
        // OPFS unavailable (e.g. private browsing): release the lock so
        // other tabs can use the IndexedDB fallback too.
        lock.release();
        mode = indexedDbSupported() ? 'indexeddb' : 'memory';
        await db.open({ path: ':memory:' });
      }
    }
  }

  const conn = await db.connect();
  if (globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO) {
    await conn.query(
      `SET custom_extension_repository=${lit(globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO)}`,
    );
  }
  await conn.query(`
    CREATE TABLE IF NOT EXISTS _sheets (
      id VARCHAR PRIMARY KEY,
      name VARCHAR NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
      updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp
    )
  `);
  // Per-column metadata that doesn't belong in the data table itself:
  // display width, and — for AI columns — the prompt template and model.
  await conn.query(`
    CREATE TABLE IF NOT EXISTS _columns (
      sheet_id VARCHAR NOT NULL,
      name VARCHAR NOT NULL,
      width INTEGER,
      kind VARCHAR NOT NULL DEFAULT 'static',
      prompt VARCHAR,
      model VARCHAR,
      PRIMARY KEY (sheet_id, name)
    )
  `);
  // Generation jobs (PRD R11d): one row per AI column with work in flight or
  // interrupted. Because it lives in the database, a job survives tab close —
  // and travels inside backups — so reopening the sheet resumes it.
  await conn.query(`
    CREATE TABLE IF NOT EXISTS _jobs (
      sheet_id VARCHAR NOT NULL,
      column_name VARCHAR NOT NULL,
      status VARCHAR NOT NULL,
      batch_size INTEGER NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT current_timestamp,
      PRIMARY KEY (sheet_id, column_name)
    )
  `);
  // Cells the user marked as correct (PRD R13). Validated cells are never
  // regenerated and serve as few-shot examples for the rest of the column.
  await conn.query(`
    CREATE TABLE IF NOT EXISTS _validations (
      sheet_id VARCHAR NOT NULL,
      column_name VARCHAR NOT NULL,
      row_id BIGINT NOT NULL,
      PRIMARY KEY (sheet_id, column_name, row_id)
    )
  `);
  await migrateSchema(conn);
  if (mode === 'indexeddb') {
    try {
      const snapshot = await readFallbackSnapshot();
      if (snapshot && snapshot.sheets.length > 0) {
        await restoreFallbackSnapshot(db, conn, snapshot);
        // The memory DB now reflects the snapshot; mark no pending flush.
        checkpointPending = false;
      }
    } catch (err) {
      mode = 'memory';
      console.warn('Could not restore compatibility storage:', err);
    }
  }
  registerFlushOnHide();
  return { db, conn, mode };
}

function getState(): Promise<EngineState> {
  if (!statePromise) {
    const booting = boot();
    // A failed boot must not brick the session: clear the memo so the next
    // call retries instead of replaying the same cached rejection forever.
    booting.catch(() => {
      if (statePromise === booting) statePromise = null;
    });
    statePromise = booting;
  }
  return statePromise;
}

/** How this tab's storage ended up; see EngineMode. */
export async function getEngineMode(): Promise<EngineMode> {
  return (await getState()).mode;
}

/** True when sheets survive closing the tab (OPFS, or the IndexedDB fallback). */
export async function isPersistent(): Promise<boolean> {
  const mode = (await getState()).mode;
  return mode === 'persistent' || mode === 'indexeddb';
}

/**
 * Ask the browser not to evict our origin's storage (PRD R5). Called on the
 * first write; remembered so we don't re-prompt.
 */
async function requestPersistence(): Promise<void> {
  try {
    if (localStorage.getItem(PERSIST_REQUESTED_KEY)) return;
    localStorage.setItem(PERSIST_REQUESTED_KEY, '1');
    await navigator.storage?.persist?.();
  } catch {
    // Best effort only.
  }
}

// ---------------------------------------------------------------------------
// Write serialization & checkpointing.
//
// The app shares one DuckDB connection. The worker already processes queries
// FIFO, but multi-statement operations (transactions, checkpoint) must not
// interleave with each other — a CHECKPOINT firing between another
// operation's BEGIN and COMMIT would fail (or worse). Every exported
// mutation runs through `serialized`, making the ordering explicit instead
// of an accident of worker scheduling.
// ---------------------------------------------------------------------------

let writeChain: Promise<unknown> = Promise.resolve();

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

/** BEGIN/COMMIT wrapper; rolls back and rethrows on failure. */
async function withTransaction<T>(
  conn: duckdb.AsyncDuckDBConnection,
  fn: () => Promise<T>,
): Promise<T> {
  await conn.query('BEGIN TRANSACTION');
  try {
    const result = await fn();
    await conn.query('COMMIT');
    return result;
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

/**
 * Routine writes (cell edits, validations, job status) coalesce their WAL
 * flush into one trailing checkpoint instead of rewriting the OPFS file per
 * keystroke-commit. The debounce is short enough that "close the tab right
 * after typing" is still covered by the pagehide flush below.
 */
const CHECKPOINT_DEBOUNCE_MS = 400;
let checkpointTimer: ReturnType<typeof setTimeout> | null = null;
let checkpointPending = false;

function scheduleCheckpoint(state: EngineState): void {
  checkpointPending = true;
  if (checkpointTimer !== null) clearTimeout(checkpointTimer);
  checkpointTimer = setTimeout(() => {
    checkpointTimer = null;
    serialized(() => flushScheduledCheckpoint(state)).catch(() => {});
  }, CHECKPOINT_DEBOUNCE_MS);
}

/** Runs inside `serialized`; reports failure instead of swallowing it. */
async function flushScheduledCheckpoint(state: EngineState): Promise<void> {
  if (!checkpointPending) return;
  checkpointPending = false;
  try {
    await persistChanges(state);
  } catch (err) {
    checkpointPending = true; // retry on the next write or flush
    notifyEngineIssue(
      `Saving to browser storage failed — recent changes may not survive closing this tab. (${
        err instanceof Error ? err.message : String(err)
      })`,
    );
  }
}

/** Flush WAL to the OPFS file now (or refresh the IndexedDB snapshot). */
async function checkpointNow(state: EngineState): Promise<void> {
  checkpointPending = false;
  if (checkpointTimer !== null) {
    clearTimeout(checkpointTimer);
    checkpointTimer = null;
  }
  await persistChanges(state);
}

async function persistChanges(state: EngineState): Promise<void> {
  if (state.mode === 'indexeddb') {
    await writeFallbackSnapshot(await buildFallbackSnapshot(state));
    return;
  }
  await state.conn.query('CHECKPOINT');
}

/** Serialize the whole database as Arrow IPC tables + catalog metadata. */
async function buildFallbackSnapshot(state: EngineState): Promise<FallbackSnapshot> {
  const { conn } = state;
  const sheetInfo = tableToRows(
    await conn.query(
      `SELECT id, name, CAST(created_at AS VARCHAR) AS created_at,
              CAST(updated_at AS VARCHAR) AS updated_at
       FROM _sheets ORDER BY updated_at DESC`,
    ),
  ).rows;
  const colRows = tableToRows(
    await conn.query(`SELECT sheet_id, name, width, kind, prompt, model FROM _columns`),
  ).rows;
  const jobRows = tableToRows(
    await conn.query(
      `SELECT sheet_id, column_name, status, batch_size FROM _jobs ORDER BY updated_at`,
    ),
  ).rows;
  const valRows = tableToRows(
    await conn.query(
      `SELECT sheet_id, column_name, row_id FROM _validations
       ORDER BY sheet_id, column_name, row_id`,
    ),
  ).rows;

  const columnsBySheet = new Map<string, ColumnMeta[]>();
  for (const [sheetId, name, width, kind, prompt, model] of colRows) {
    const key = String(sheetId);
    const list = columnsBySheet.get(key) ?? [];
    list.push({
      name: String(name),
      width: width === null ? null : Number(width),
      kind: kind === 'ai' ? 'ai' : 'static',
      prompt: prompt === null ? null : String(prompt),
      model: model === null ? null : String(model),
    });
    columnsBySheet.set(key, list);
  }
  const jobsBySheet = new Map<string, GenerationJob[]>();
  for (const [sheetId, column, status, batchSize] of jobRows) {
    const key = String(sheetId);
    const list = jobsBySheet.get(key) ?? [];
    list.push({
      column: String(column),
      status:
        status === 'done' || status === 'stopped' ? (status as JobStatus) : 'queued',
      batchSize: Math.max(1, Number(batchSize) || 1),
    });
    jobsBySheet.set(key, list);
  }
  const validationsBySheet = new Map<string, Map<string, number[]>>();
  for (const [sheetId, column, rowId] of valRows) {
    const key = String(sheetId);
    const byColumn = validationsBySheet.get(key) ?? new Map<string, number[]>();
    const colName = String(column);
    const ids = byColumn.get(colName) ?? [];
    ids.push(Number(rowId));
    byColumn.set(colName, ids);
    validationsBySheet.set(key, byColumn);
  }

  const sheets: FallbackSheet[] = [];
  for (const [id, name, createdAt, updatedAt] of sheetInfo) {
    const sheetId = String(id);
    const table = await conn.query(
      `SELECT * FROM ${ident(sheetTable(sheetId))} ORDER BY ${ident(ROW_KEY)}`,
    );
    const encoded = tableToIPC(table);
    const arrow = new Uint8Array(encoded.byteLength);
    arrow.set(encoded);
    const validations: ColumnValidations[] = [
      ...(validationsBySheet.get(sheetId)?.entries() ?? []),
    ].map(([column, rowIds]) => ({ column, rowIds }));
    sheets.push({
      id: sheetId,
      name: String(name),
      createdAt: createdAt === null ? undefined : String(createdAt),
      updatedAt: updatedAt === null ? undefined : String(updatedAt),
      arrow,
      columns: columnsBySheet.get(sheetId) ?? [],
      jobs: jobsBySheet.get(sheetId) ?? [],
      validations,
    });
  }
  return { version: FALLBACK_VERSION, savedAt: Date.now(), sheets };
}

/** Rebuild the in-memory database from a validated IndexedDB snapshot. */
async function restoreFallbackSnapshot(
  _db: duckdb.AsyncDuckDB,
  conn: duckdb.AsyncDuckDBConnection,
  snapshot: FallbackSnapshot,
): Promise<void> {
  await withTransaction(conn, async () => {
    for (const sheet of snapshot.sheets) {
      const id = sheet.id;
      const table = tableFromIPC(sheet.arrow);
      await conn.insertArrowTable(table, { name: sheetTable(id), create: true });
      const createdAt = sheet.createdAt
        ? `${lit(sheet.createdAt)}::TIMESTAMP`
        : 'current_timestamp';
      const updatedAt = sheet.updatedAt
        ? `${lit(sheet.updatedAt)}::TIMESTAMP`
        : 'current_timestamp';
      await conn.query(
        `INSERT INTO _sheets (id, name, created_at, updated_at)
         VALUES (${lit(id)}, ${lit(sheet.name)}, ${createdAt}, ${updatedAt})`,
      );
      for (const meta of sheet.columns) {
        await conn.query(
          `INSERT OR REPLACE INTO _columns (sheet_id, name, width, kind, prompt, model)
           VALUES (${lit(id)}, ${lit(meta.name)},
                   ${meta.width === null ? 'NULL' : Math.floor(meta.width)},
                   ${lit(meta.kind === 'ai' ? 'ai' : 'static')},
                   ${meta.prompt === null ? 'NULL' : lit(meta.prompt)},
                   ${meta.model === null ? 'NULL' : lit(meta.model)})`,
        );
      }
      for (const job of sheet.jobs) {
        const status =
          job.status === 'done' || job.status === 'stopped' ? job.status : 'queued';
        await conn.query(
          `INSERT INTO _jobs (sheet_id, column_name, status, batch_size)
           VALUES (${lit(id)}, ${lit(job.column)}, ${lit(status)},
                   ${Math.max(1, Math.floor(job.batchSize || 1))})`,
        );
      }
      for (const validation of sheet.validations) {
        for (const rowId of validation.rowIds) {
          await conn.query(
            `INSERT INTO _validations (sheet_id, column_name, row_id)
             VALUES (${lit(id)}, ${lit(validation.column)}, ${Math.floor(rowId)})`,
          );
        }
      }
    }
  });
}

/** Debounce-safe durability at tab close: flush when the page hides. */
let flushOnHideRegistered = false;
function registerFlushOnHide(): void {
  if (flushOnHideRegistered || typeof window === 'undefined') return;
  flushOnHideRegistered = true;
  const flush = () => {
    if (!checkpointPending || !statePromise) return;
    statePromise
      .then((state) => serialized(() => flushScheduledCheckpoint(state)))
      .catch(() => {});
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}

/** After a routine write: request persistence once, coalesce the flush. */
async function afterWrite(state: EngineState): Promise<void> {
  await requestPersistence();
  scheduleCheckpoint(state);
}

/** After a one-shot heavyweight write (import, restore): flush now, loudly. */
async function afterWriteFlush(state: EngineState): Promise<void> {
  await requestPersistence();
  await checkpointNow(state);
}

function normalizeValue(v: unknown): CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(v)
      : v.toString();
  }
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return `<${v.byteLength} bytes>`;
  return String(v);
}

function tableToRows(table: Table): { columns: string[]; rows: CellValue[][] } {
  const columns = table.schema.fields.map((f) => f.name);
  const rows: CellValue[][] = [];
  for (const row of table) {
    const obj = row.toJSON() as Record<string, unknown>;
    rows.push(columns.map((c) => normalizeValue(obj[c])));
  }
  return { columns, rows };
}

async function touchSheet(
  conn: duckdb.AsyncDuckDBConnection,
  sheetId: string,
): Promise<void> {
  await conn.query(
    `UPDATE _sheets SET updated_at = current_timestamp WHERE id = ${lit(sheetId)}`,
  );
}

async function scalar(conn: duckdb.AsyncDuckDBConnection, sql: string): Promise<unknown> {
  const table = await conn.query(sql);
  const first = table.get(0);
  if (!first) return null;
  const key = table.schema.fields[0]?.name ?? '';
  return (first.toJSON() as Record<string, unknown>)[key];
}

// ---------------------------------------------------------------------------
// Sheet catalog
// ---------------------------------------------------------------------------

export async function listSheets(): Promise<SheetInfo[]> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT id, name, CAST(created_at AS VARCHAR) AS created_at,
            CAST(updated_at AS VARCHAR) AS updated_at
     FROM _sheets ORDER BY updated_at DESC`,
  );
  const { rows } = tableToRows(table);
  const metas: SheetMeta[] = rows.map(([id, name, createdAt, updatedAt]) => ({
    id: String(id),
    name: String(name),
    createdAt: String(createdAt),
    updatedAt: String(updatedAt),
  }));

  // One UNION ALL query for all row counts and one for all sizes, instead of
  // two queries per sheet.
  const rowCounts = new Map<string, number>();
  const sizeBytes = new Map<string, number>();
  if (metas.length) {
    try {
      const counts = await conn.query(
        metas
          .map(
            (m) =>
              `SELECT ${lit(m.id)} AS id, count(*) AS n
               FROM ${ident(sheetTable(m.id))}`,
          )
          .join(' UNION ALL '),
      );
      for (const [id, n] of tableToRows(counts).rows) {
        rowCounts.set(String(id), Number(n));
      }
      const blocks = await conn.query(
        metas
          .map(
            (m) =>
              `SELECT ${lit(m.id)} AS id, count(DISTINCT block_id) AS n
               FROM pragma_storage_info(${lit(sheetTable(m.id))})
               WHERE block_id >= 0`,
          )
          .join(' UNION ALL '),
      );
      for (const [id, n] of tableToRows(blocks).rows) {
        // DuckDB's default block size is 256 KiB.
        sizeBytes.set(String(id), Number(n) * 256 * 1024);
      }
    } catch {
      // Storage info unavailable (e.g. in-memory database); show what we have.
    }
  }

  return metas.map((meta) => ({
    ...meta,
    rowCount: rowCounts.get(meta.id) ?? 0,
    sizeBytes: sizeBytes.get(meta.id) ?? null,
  }));
}

export async function getSheet(sheetId: string): Promise<SheetMeta | null> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT id, name, CAST(created_at AS VARCHAR) AS created_at,
            CAST(updated_at AS VARCHAR) AS updated_at
     FROM _sheets WHERE id = ${lit(sheetId)}`,
  );
  const row = table.get(0);
  if (!row) return null;
  const obj = row.toJSON() as Record<string, unknown>;
  return {
    id: String(obj.id),
    name: String(obj.name),
    createdAt: String(obj.created_at),
    updatedAt: String(obj.updated_at),
  };
}

/** Create a blank sheet with a few empty columns and rows. */
export async function createSheet(name: string): Promise<string> {
  const state = await getState();
  const id = newSheetId();
  const cols = [0, 1, 2].map((i) => `${ident(defaultColumnName(i))} VARCHAR`).join(', ');
  await serialized(() =>
    withTransaction(state.conn, async () => {
      await state.conn.query(
        `CREATE TABLE ${ident(sheetTable(id))} (${ident(ROW_KEY)} BIGINT, ${cols})`,
      );
      await state.conn.query(
        `INSERT INTO ${ident(sheetTable(id))} (${ident(ROW_KEY)})
         SELECT range FROM range(20)`,
      );
      await state.conn.query(
        `INSERT INTO _sheets (id, name) VALUES (${lit(id)}, ${lit(name)})`,
      );
    }),
  );
  await serialized(() => afterWriteFlush(state));
  return id;
}

export async function renameSheet(sheetId: string, name: string): Promise<void> {
  const state = await getState();
  await serialized(() =>
    state.conn.query(
      `UPDATE _sheets SET name = ${lit(name)}, updated_at = current_timestamp
       WHERE id = ${lit(sheetId)}`,
    ),
  );
  await afterWrite(state);
}

export async function deleteSheet(sheetId: string): Promise<void> {
  const state = await getState();
  await serialized(() =>
    withTransaction(state.conn, async () => {
      await state.conn.query(`DROP TABLE IF EXISTS ${ident(sheetTable(sheetId))}`);
      await state.conn.query(`DELETE FROM _sheets WHERE id = ${lit(sheetId)}`);
      await state.conn.query(`DELETE FROM _columns WHERE sheet_id = ${lit(sheetId)}`);
      await state.conn.query(`DELETE FROM _jobs WHERE sheet_id = ${lit(sheetId)}`);
      await state.conn.query(`DELETE FROM _validations WHERE sheet_id = ${lit(sheetId)}`);
    }),
  );
  await serialized(() => afterWriteFlush(state));
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/**
 * Create a table from a `read_*` source query, assigning stable row keys,
 * and register it in the catalog.
 */
async function createSheetFromQuery(
  state: EngineState,
  name: string,
  sourceQuery: string,
): Promise<string> {
  const id = newSheetId();
  await serialized(() =>
    withTransaction(state.conn, async () => {
      await state.conn.query(
        `CREATE TABLE ${ident(sheetTable(id))} AS
         SELECT (row_number() OVER ()) - 1 AS ${ident(ROW_KEY)}, *
         FROM (${sourceQuery})`,
      );
      await state.conn.query(
        `INSERT INTO _sheets (id, name) VALUES (${lit(id)}, ${lit(name)})`,
      );
    }),
  );
  await serialized(() => afterWriteFlush(state));
  return id;
}

function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '') || fileName;
}

/**
 * Import a CSV/TSV/XLSX/Parquet file, fully client-side. Every worksheet of
 * an XLSX workbook becomes its own sheet. Returns the new sheet ids.
 */
export async function importFile(file: File): Promise<string[]> {
  const state = await getState();
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  const name = stripExtension(file.name);
  const virtualName = `import_${newSheetId()}.${ext || 'bin'}`;

  if (ext === 'xlsx' || ext === 'xls') {
    // SheetJS parses the workbook on the main thread, then DuckDB ingests the
    // resulting CSV so type sniffing matches every other import path.
    const XLSX = await import('xlsx');
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const worksheets = workbook.SheetNames.map((sheetName) => ({
      sheetName,
      csv: workbook.Sheets[sheetName]
        ? XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName])
        : '',
    })).filter((s) => s.csv.trim() !== '');
    if (!worksheets.length) throw new Error('Workbook has no non-empty sheets');
    const ids: string[] = [];
    for (const { sheetName, csv } of worksheets) {
      const csvName = `${virtualName}_${ids.length}.csv`;
      await state.db.registerFileText(csvName, csv);
      try {
        ids.push(
          await createSheetFromQuery(
            state,
            worksheets.length === 1 ? name : `${name} — ${sheetName}`,
            `SELECT * FROM read_csv(${lit(csvName)}, header = true, auto_detect = true)`,
          ),
        );
      } finally {
        await state.db.dropFile(csvName);
      }
    }
    return ids;
  }

  await state.db.registerFileHandle(
    virtualName,
    file,
    duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
    true,
  );
  try {
    let source: string;
    if (ext === 'parquet' || ext === 'pq') {
      source = `SELECT * FROM read_parquet(${lit(virtualName)})`;
    } else if (ext === 'tsv') {
      source = `SELECT * FROM read_csv(${lit(virtualName)}, delim = '\t', header = true, auto_detect = true)`;
    } else {
      // csv and anything else text-like: let DuckDB sniff dialect and types.
      source = `SELECT * FROM read_csv(${lit(virtualName)}, header = true, auto_detect = true)`;
    }
    return [await createSheetFromQuery(state, name, source)];
  } finally {
    await state.db.dropFile(virtualName);
  }
}

// ---------------------------------------------------------------------------
// Rows & cells
// ---------------------------------------------------------------------------

export async function getColumns(sheetId: string): Promise<ColumnInfo[]> {
  const { conn } = await getState();
  const table = await conn.query(`DESCRIBE ${ident(sheetTable(sheetId))}`);
  const { rows } = tableToRows(table);
  return rows
    .map(([name, type]) => ({ name: String(name), type: String(type) }))
    .filter((c) => c.name !== ROW_KEY);
}

export async function getRowCount(sheetId: string): Promise<number> {
  const { conn } = await getState();
  return Number(await scalar(conn, `SELECT count(*) FROM ${ident(sheetTable(sheetId))}`));
}

/**
 * Columns with no non-empty cell anywhere in the sheet. A template whose
 * only references are empty columns would skip every row, so the AI column
 * dialog uses this to explain blank-sheet cases before a run.
 */
export async function getEmptyColumnNames(sheetId: string): Promise<string[]> {
  const columns = await getColumns(sheetId);
  if (!columns.length) return [];
  const { conn } = await getState();
  const counts = columns
    .map(
      (c) =>
        `count(*) FILTER (WHERE ${ident(c.name)} IS NOT NULL
           AND CAST(${ident(c.name)} AS VARCHAR) <> '') AS ${ident(c.name)}`,
    )
    .join(', ');
  const table = await conn.query(`SELECT ${counts} FROM ${ident(sheetTable(sheetId))}`);
  const { rows } = tableToRows(table);
  const row = rows[0] ?? [];
  return columns.filter((_, i) => Number(row[i]) === 0).map((c) => c.name);
}

/**
 * Fetch one page of rows ordered by the stable row key. The caller supplies
 * the column names (it already has them from `getColumns`), so scrolling
 * costs one query per page instead of three.
 */
export async function getRows(
  sheetId: string,
  columnNames: string[],
  offset: number,
  limit: number,
): Promise<RowPage> {
  const { conn } = await getState();
  const colList = columnNames.map((c) => ident(c)).join(', ');
  const select = `SELECT ${ident(ROW_KEY)}${colList ? `, ${colList}` : ''}
     FROM ${ident(sheetTable(sheetId))}`;
  const from = Math.floor(offset);
  const count = Math.floor(limit);
  // Row keys are dense 0..n-1 by construction (every creation path numbers
  // rows contiguously and rows are never deleted), so a page is a row-key
  // range — constant cost via zone maps, unlike OFFSET which re-scans and
  // sorts everything before it. A short page at a non-final offset would
  // mean a gap; fall back to the OFFSET path in that case rather than
  // misalign the grid.
  const ranged = await conn.query(
    `${select}
     WHERE ${ident(ROW_KEY)} >= ${from} AND ${ident(ROW_KEY)} < ${from + count}
     ORDER BY ${ident(ROW_KEY)}`,
  );
  let { rows } = tableToRows(ranged);
  if (rows.length < count) {
    const fallback = await conn.query(
      `${select}
       ORDER BY ${ident(ROW_KEY)}
       LIMIT ${count} OFFSET ${from}`,
    );
    rows = tableToRows(fallback).rows;
  }
  return {
    rowIds: rows.map((r) => Number(r[0])),
    rows: rows.map((r) => r.slice(1)),
  };
}

/**
 * Count the rows a generation run still needs to fill: target cell empty
 * (or all rows, when overwriting), excluding validated rows. The filter
 * runs in SQL so the generator never materializes the whole sheet in JS.
 */
export async function countPendingRows(
  sheetId: string,
  column: string,
  opts: PendingFilter,
): Promise<number> {
  const { conn } = await getState();
  return Number(
    await scalar(
      conn,
      `SELECT count(*) FROM ${ident(sheetTable(sheetId))}
       ${pendingWhere(column, opts)}`,
    ),
  );
}

/**
 * Fetch the next chunk of rows needing generation, with the referenced
 * input columns, ordered by row key. `afterRowKey` is the streaming cursor:
 * pass the last row key of the previous chunk.
 */
export async function getPendingRows(
  sheetId: string,
  column: string,
  refColumns: string[],
  opts: PendingFilter & {
    afterRowKey: number | null;
    limit: number;
  },
): Promise<RowPage> {
  const { conn } = await getState();
  const colList = refColumns.map((c) => `, ${ident(c)}`).join('');
  const cursor =
    opts.afterRowKey === null
      ? ''
      : ` AND ${ident(ROW_KEY)} > ${Math.floor(opts.afterRowKey)}`;
  const table = await conn.query(
    `SELECT ${ident(ROW_KEY)}${colList}
     FROM ${ident(sheetTable(sheetId))}
     ${pendingWhere(column, opts)}${cursor}
     ORDER BY ${ident(ROW_KEY)}
     LIMIT ${Math.max(1, Math.floor(opts.limit))}`,
  );
  const { rows } = tableToRows(table);
  return {
    rowIds: rows.map((r) => Number(r[0])),
    rows: rows.map((r) => r.slice(1)),
  };
}

/**
 * Distinct non-empty values already present in a column, used to seed the
 * "do not repeat" list for list-mode generation across runs.
 */
export async function getDistinctColumnValues(
  sheetId: string,
  column: string,
  limit: number,
): Promise<string[]> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT DISTINCT CAST(${ident(column)} AS VARCHAR) AS v
     FROM ${ident(sheetTable(sheetId))}
     WHERE ${ident(column)} IS NOT NULL AND CAST(${ident(column)} AS VARCHAR) <> ''
     LIMIT ${Math.max(1, Math.floor(limit))}`,
  );
  return tableToRows(table).rows.map((r) => String(r[0]));
}

/**
 * Fetch specific rows by their stable row keys, in the given order. Used to
 * load validated cells as few-shot examples.
 */
export async function getRowsByIds(
  sheetId: string,
  columnNames: string[],
  rowIds: number[],
): Promise<RowPage> {
  if (!rowIds.length) return { rowIds: [], rows: [] };
  const { conn } = await getState();
  const colList = columnNames.map((c) => ident(c)).join(', ');
  const idList = rowIds.map((id) => Math.floor(id)).join(', ');
  const table = await conn.query(
    `SELECT ${ident(ROW_KEY)}${colList ? `, ${colList}` : ''}
     FROM ${ident(sheetTable(sheetId))}
     WHERE ${ident(ROW_KEY)} IN (${idList})
     ORDER BY ${ident(ROW_KEY)}`,
  );
  const { rows } = tableToRows(table);
  return {
    rowIds: rows.map((r) => Number(r[0])),
    rows: rows.map((r) => r.slice(1)),
  };
}

/** True for DuckDB errors that mean "this value doesn't fit the column type". */
function isTypeMismatch(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /conversion error|could not convert|invalid input.*cast|cast/i.test(message);
}

export interface CellUpdateResult {
  /** Set when the column had to be converted to VARCHAR to accept the value. */
  promotedColumn: string | null;
}

/**
 * Update a single cell. If the new value doesn't fit the column's current
 * type, the column is promoted to VARCHAR and the update retried — a
 * spreadsheet accepts any text in any cell. Other failures (missing sheet,
 * storage errors) propagate to the caller.
 */
export async function updateCell(
  sheetId: string,
  rowId: number,
  column: string,
  value: string | null,
): Promise<CellUpdateResult> {
  const state = await getState();
  const runUpdate = async () => {
    const stmt = await state.conn.prepare(
      `UPDATE ${ident(sheetTable(sheetId))}
       SET ${ident(column)} = ?
       WHERE ${ident(ROW_KEY)} = ?`,
    );
    try {
      await stmt.query(value, rowId);
    } finally {
      await stmt.close();
    }
  };
  let promotedColumn: string | null = null;
  await serialized(async () => {
    try {
      await runUpdate();
    } catch (err) {
      if (!isTypeMismatch(err)) throw err;
      await state.conn.query(
        `ALTER TABLE ${ident(sheetTable(sheetId))}
         ALTER COLUMN ${ident(column)} SET DATA TYPE VARCHAR`,
      );
      await runUpdate();
      promotedColumn = column;
    }
    await touchSheet(state.conn, sheetId);
  });
  await afterWrite(state);
  return { promotedColumn };
}

/**
 * Update many cells in one column in a single statement — the write path
 * for AI column generation. One `UPDATE … FROM (VALUES …)` instead of one
 * worker round-trip per row. Same VARCHAR promotion semantics as updateCell.
 */
export async function updateColumnCells(
  sheetId: string,
  column: string,
  updates: { rowId: number; value: string | null }[],
): Promise<CellUpdateResult> {
  if (!updates.length) return { promotedColumn: null };
  const state = await getState();
  const values = updates
    .map(
      (u) =>
        `(${Math.floor(u.rowId)}, ${
          u.value === null ? 'CAST(NULL AS VARCHAR)' : lit(u.value)
        })`,
    )
    .join(', ');
  const run = () =>
    state.conn.query(
      `UPDATE ${ident(sheetTable(sheetId))}
       SET ${ident(column)} = v.new_value
       FROM (VALUES ${values}) AS v(rid, new_value)
       WHERE ${ident(sheetTable(sheetId))}.${ident(ROW_KEY)} = v.rid`,
    );
  let promotedColumn: string | null = null;
  await serialized(async () => {
    try {
      await run();
    } catch (err) {
      if (!isTypeMismatch(err)) throw err;
      await state.conn.query(
        `ALTER TABLE ${ident(sheetTable(sheetId))}
         ALTER COLUMN ${ident(column)} SET DATA TYPE VARCHAR`,
      );
      await run();
      promotedColumn = column;
    }
    await touchSheet(state.conn, sheetId);
  });
  await afterWrite(state);
  return { promotedColumn };
}

/**
 * Clear a set of row ranges in one column (Delete/Backspace on a grid
 * selection). Ranges are [start, end) row-key intervals. One statement per
 * column keeps clearing a whole selected column cheap even at 100k rows.
 */
export async function clearColumnRanges(
  sheetId: string,
  column: string,
  ranges: [number, number][],
): Promise<void> {
  const normalized = ranges
    .map(([start, end]) => [Math.max(0, Math.floor(start)), Math.floor(end)] as const)
    .filter(([start, end]) => end > start);
  if (!normalized.length) return;
  const state = await getState();
  const predicate = normalized
    .map(
      ([start, end]) => `(${ident(ROW_KEY)} >= ${start} AND ${ident(ROW_KEY)} < ${end})`,
    )
    .join(' OR ');
  await serialized(async () => {
    await state.conn.query(
      `UPDATE ${ident(sheetTable(sheetId))}
       SET ${ident(column)} = NULL
       WHERE ${predicate}`,
    );
    await touchSheet(state.conn, sheetId);
  });
  await afterWrite(state);
}

/** Append `count` blank rows to the end of the sheet. */
export async function appendRows(sheetId: string, count: number): Promise<void> {
  const state = await getState();
  await serialized(async () => {
    const next = await scalar(
      state.conn,
      `SELECT coalesce(max(${ident(ROW_KEY)}), -1) + 1 FROM ${ident(sheetTable(sheetId))}`,
    );
    await state.conn.query(
      `INSERT INTO ${ident(sheetTable(sheetId))} (${ident(ROW_KEY)})
       SELECT range + ${Number(next)} FROM range(${Math.floor(count)})`,
    );
    await touchSheet(state.conn, sheetId);
  });
  await afterWrite(state);
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

export async function addColumn(sheetId: string, name?: string): Promise<string> {
  const state = await getState();
  const existing = new Set((await getColumns(sheetId)).map((c) => c.name));
  let columnName = name;
  if (!columnName) {
    for (let i = 0; ; i++) {
      const candidate = defaultColumnName(i);
      if (!existing.has(candidate)) {
        columnName = candidate;
        break;
      }
    }
  }
  await serialized(async () => {
    await state.conn.query(
      `ALTER TABLE ${ident(sheetTable(sheetId))} ADD COLUMN ${ident(columnName)} VARCHAR`,
    );
    await touchSheet(state.conn, sheetId);
  });
  await afterWrite(state);
  return columnName;
}

/**
 * The first column's name iff the sheet is factory-fresh — every column
 * still named A, B, C..., none configured as an AI column, and every cell
 * empty. A new AI column on such a sheet repurposes this column instead of
 * appending a fourth one to an otherwise blank grid.
 */
export async function reusableBlankColumn(sheetId: string): Promise<string | null> {
  const columns = await getColumns(sheetId);
  const first = columns[0];
  if (!first || !allDefaultColumnNames(columns.map((c) => c.name))) return null;
  const meta = await getColumnMeta(sheetId);
  if (meta.some((m) => m.kind === 'ai')) return null;
  const { conn } = await getState();
  const counts = columns
    .map(
      (c) =>
        `count(*) FILTER (WHERE ${ident(c.name)} IS NOT NULL
           AND CAST(${ident(c.name)} AS VARCHAR) <> '')`,
    )
    .join(' + ');
  const filled = Number(
    await scalar(conn, `SELECT ${counts} FROM ${ident(sheetTable(sheetId))}`),
  );
  return filled === 0 ? first.name : null;
}

export async function renameColumn(
  sheetId: string,
  oldName: string,
  newName: string,
): Promise<void> {
  const state = await getState();
  await serialized(() =>
    withTransaction(state.conn, async () => {
      await state.conn.query(
        `ALTER TABLE ${ident(sheetTable(sheetId))}
         RENAME COLUMN ${ident(oldName)} TO ${ident(newName)}`,
      );
      await state.conn.query(
        `UPDATE _columns SET name = ${lit(newName)}
         WHERE sheet_id = ${lit(sheetId)} AND name = ${lit(oldName)}`,
      );
      await state.conn.query(
        `UPDATE _jobs SET column_name = ${lit(newName)}
         WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(oldName)}`,
      );
      await state.conn.query(
        `UPDATE _validations SET column_name = ${lit(newName)}
         WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(oldName)}`,
      );
      await touchSheet(state.conn, sheetId);
    }),
  );
  await afterWrite(state);
}

export async function dropColumn(sheetId: string, name: string): Promise<void> {
  const state = await getState();
  await serialized(() =>
    withTransaction(state.conn, async () => {
      await state.conn.query(
        `ALTER TABLE ${ident(sheetTable(sheetId))} DROP COLUMN ${ident(name)}`,
      );
      await state.conn.query(
        `DELETE FROM _columns WHERE sheet_id = ${lit(sheetId)} AND name = ${lit(name)}`,
      );
      await state.conn.query(
        `DELETE FROM _jobs
         WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(name)}`,
      );
      await state.conn.query(
        `DELETE FROM _validations
         WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(name)}`,
      );
      await touchSheet(state.conn, sheetId);
    }),
  );
  await afterWrite(state);
}

// ---------------------------------------------------------------------------
// Column metadata (_columns): display widths and AI column configuration
// ---------------------------------------------------------------------------

export async function getColumnMeta(sheetId: string): Promise<ColumnMeta[]> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT name, width, kind, prompt, model FROM _columns
     WHERE sheet_id = ${lit(sheetId)}`,
  );
  return tableToRows(table).rows.map(([name, width, kind, prompt, model]) => ({
    name: String(name),
    width: width === null ? null : Number(width),
    kind: kind === 'ai' ? 'ai' : 'static',
    prompt: prompt === null ? null : String(prompt),
    model: model === null ? null : String(model),
  }));
}

async function upsertColumnMeta(
  state: EngineState,
  sheetId: string,
  meta: ColumnMeta,
): Promise<void> {
  await state.conn.query(
    `INSERT OR REPLACE INTO _columns (sheet_id, name, width, kind, prompt, model)
     VALUES (${lit(sheetId)}, ${lit(meta.name)},
             ${meta.width === null ? 'NULL' : Math.floor(meta.width)},
             ${lit(meta.kind)},
             ${meta.prompt === null ? 'NULL' : lit(meta.prompt)},
             ${meta.model === null ? 'NULL' : lit(meta.model)})`,
  );
}

/** Persist a grid column width. Cheap enough to call on resize end. */
export async function setColumnWidth(
  sheetId: string,
  name: string,
  width: number,
): Promise<void> {
  const state = await getState();
  const existing = (await getColumnMeta(sheetId)).find((m) => m.name === name);
  await serialized(() =>
    upsertColumnMeta(state, sheetId, {
      name,
      width,
      kind: existing?.kind ?? 'static',
      prompt: existing?.prompt ?? null,
      model: existing?.model ?? null,
    }),
  );
  scheduleCheckpoint(state);
}

/** Configure (or reconfigure) a column as an AI column. */
export async function setColumnConfig(
  sheetId: string,
  name: string,
  config: { kind: 'static' | 'ai'; prompt: string | null; model: string | null },
): Promise<void> {
  const state = await getState();
  const existing = (await getColumnMeta(sheetId)).find((m) => m.name === name);
  await serialized(async () => {
    await upsertColumnMeta(state, sheetId, {
      name,
      width: existing?.width ?? null,
      ...config,
    });
    await touchSheet(state.conn, sheetId);
  });
  await afterWrite(state);
}

// ---------------------------------------------------------------------------
// Generation jobs (_jobs): persisted queue state for AI columns
// ---------------------------------------------------------------------------

export async function getJobs(sheetId: string): Promise<GenerationJob[]> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT column_name, status, batch_size FROM _jobs
     WHERE sheet_id = ${lit(sheetId)} ORDER BY updated_at`,
  );
  return tableToRows(table).rows.map(([column, status, batchSize]) => ({
    column: String(column),
    status: status === 'done' || status === 'stopped' ? (status as JobStatus) : 'queued',
    batchSize: Math.max(1, Number(batchSize) || 1),
  }));
}

/** Record a job (re)entering the queue, or a status transition. */
export async function upsertJob(sheetId: string, job: GenerationJob): Promise<void> {
  const state = await getState();
  await serialized(async () => {
    await state.conn.query(
      `INSERT OR REPLACE INTO _jobs (sheet_id, column_name, status, batch_size, updated_at)
       VALUES (${lit(sheetId)}, ${lit(job.column)}, ${lit(job.status)},
               ${Math.max(1, Math.floor(job.batchSize))}, current_timestamp)`,
    );
    // Queue state must survive tab close — that is its whole purpose — so
    // flush immediately instead of debouncing, and let failures propagate.
    await checkpointNow(state);
  });
}

export async function setJobStatus(
  sheetId: string,
  column: string,
  status: JobStatus,
): Promise<void> {
  const state = await getState();
  await serialized(async () => {
    await state.conn.query(
      `UPDATE _jobs SET status = ${lit(status)}, updated_at = current_timestamp
       WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(column)}`,
    );
    await checkpointNow(state);
  });
}

// ---------------------------------------------------------------------------
// Validations (_validations): cells marked correct, used as few-shot examples
// ---------------------------------------------------------------------------

export async function getValidatedRowIds(
  sheetId: string,
  column: string,
): Promise<number[]> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT row_id FROM _validations
     WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(column)}
     ORDER BY row_id`,
  );
  return tableToRows(table).rows.map(([id]) => Number(id));
}

/** All validated cells in a sheet, grouped by column — the backup shape. */
export async function getValidations(sheetId: string): Promise<ColumnValidations[]> {
  const { conn } = await getState();
  const table = await conn.query(
    `SELECT column_name, row_id FROM _validations
     WHERE sheet_id = ${lit(sheetId)} ORDER BY column_name, row_id`,
  );
  const grouped = new Map<string, number[]>();
  for (const [column, rowId] of tableToRows(table).rows) {
    const key = String(column);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)?.push(Number(rowId));
  }
  return [...grouped.entries()].map(([column, rowIds]) => ({ column, rowIds }));
}

export async function setCellValidated(
  sheetId: string,
  column: string,
  rowId: number,
  validated: boolean,
): Promise<void> {
  const state = await getState();
  await serialized(async () => {
    if (validated) {
      await state.conn.query(
        `INSERT OR REPLACE INTO _validations (sheet_id, column_name, row_id)
         VALUES (${lit(sheetId)}, ${lit(column)}, ${Math.floor(rowId)})`,
      );
    } else {
      await state.conn.query(
        `DELETE FROM _validations
         WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(column)}
           AND row_id = ${Math.floor(rowId)}`,
      );
    }
    // The UI tells the user this cell now "teaches future generations";
    // flush now and let failures propagate so that claim is honest.
    await checkpointNow(state);
  });
}

/**
 * Validate/unvalidate a batch of rows in one column. Used by multi-cell
 * paste: filling a range of an AI column by hand is the same ground truth
 * as editing one cell, but must not flush the database once per cell.
 */
export async function setCellsValidated(
  sheetId: string,
  column: string,
  rowIds: number[],
  validated: boolean,
): Promise<void> {
  if (!rowIds.length) return;
  const state = await getState();
  const ids = rowIds.map((id) => Math.floor(id)).join(', ');
  await serialized(async () => {
    if (validated) {
      await state.conn.query(
        `INSERT OR REPLACE INTO _validations (sheet_id, column_name, row_id)
         SELECT ${lit(sheetId)}, ${lit(column)}, unnest([${ids}])`,
      );
    } else {
      await state.conn.query(
        `DELETE FROM _validations
         WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(column)}
           AND row_id IN (${ids})`,
      );
    }
    await checkpointNow(state);
  });
}

/** Drop validations in cleared row ranges of one column (grid Delete). */
export async function clearValidationRanges(
  sheetId: string,
  column: string,
  ranges: [number, number][],
): Promise<void> {
  const normalized = ranges
    .map(([start, end]) => [Math.max(0, Math.floor(start)), Math.floor(end)] as const)
    .filter(([start, end]) => end > start);
  if (!normalized.length) return;
  const state = await getState();
  const predicate = normalized
    .map(([start, end]) => `(row_id >= ${start} AND row_id < ${end})`)
    .join(' OR ');
  await serialized(async () => {
    await state.conn.query(
      `DELETE FROM _validations
       WHERE sheet_id = ${lit(sheetId)} AND column_name = ${lit(column)}
         AND (${predicate})`,
    );
    await checkpointNow(state);
  });
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/**
 * Export a sheet as CSV/XLSX/Parquet bytes, generated fully client-side.
 * When `includeRowKey` is set (used by backups), the hidden row key column
 * is preserved so a restore is lossless.
 */
export async function exportSheet(
  sheetId: string,
  format: ExportFormat,
  opts: { includeRowKey?: boolean } = {},
): Promise<Uint8Array> {
  const state = await getState();
  const table = ident(sheetTable(sheetId));
  const select = opts.includeRowKey
    ? `SELECT * FROM ${table} ORDER BY ${ident(ROW_KEY)}`
    : `SELECT * EXCLUDE (${ident(ROW_KEY)}) FROM ${table} ORDER BY ${ident(ROW_KEY)}`;

  if (format === 'xlsx') {
    const XLSX = await import('xlsx');
    const result = await state.conn.query(select);
    const { columns, rows } = tableToRows(result);
    const worksheet = XLSX.utils.aoa_to_sheet([columns, ...rows]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
    const out = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
    return new Uint8Array(out as ArrayBuffer);
  }

  const outName = `export_${newSheetId()}.${format}`;
  const copyOptions =
    format === 'parquet' ? '(FORMAT PARQUET)' : "(HEADER, DELIMITER ',')";
  await state.conn.query(`COPY (${select}) TO ${lit(outName)} ${copyOptions}`);
  try {
    return await state.db.copyFileToBuffer(outName);
  } finally {
    await state.db.dropFile(outName);
  }
}

export interface BackupSheetInput {
  /** Sheet id from the backup manifest, when present and well-formed. */
  id?: string;
  name: string;
  parquet: Uint8Array;
  /** Timestamps from the manifest (v2+), as DuckDB VARCHAR-cast strings. */
  createdAt?: string;
  updatedAt?: string;
  /** Column metadata from the manifest (v2+): widths and AI column configs. */
  columns?: ColumnMeta[];
  /** Generation queue state from the manifest (v3+). */
  jobs?: GenerationJob[];
  /** Validated cells from the manifest (v3+). */
  validations?: ColumnValidations[];
}

/**
 * Restore a sheet from backup Parquet bytes (which include the hidden row
 * key). Keeps the manifest's sheet id so restoring the same backup twice
 * replaces the sheet instead of duplicating it. Returns the sheet id.
 */
export async function importBackupSheet(input: BackupSheetInput): Promise<string> {
  const state = await getState();
  const id = input.id && /^[0-9a-f]{32}$/.test(input.id) ? input.id : newSheetId();
  const virtualName = `restore_${newSheetId()}.parquet`;
  const stagingTable = `restore_${id}`;
  await state.db.registerFileBuffer(virtualName, input.parquet);
  try {
    // One transaction end to end: a failure anywhere (bad Parquet, bad
    // manifest data, tab closing mid-restore) must leave the existing sheet
    // and catalog exactly as they were — this path DROPs the live table.
    await serialized(() =>
      withTransaction(state.conn, async () => {
        await state.conn.query(`DROP TABLE IF EXISTS ${ident(stagingTable)}`);
        await state.conn.query(
          `CREATE TABLE ${ident(stagingTable)} AS
           SELECT * FROM read_parquet(${lit(virtualName)})`,
        );
        const cols = await state.conn.query(`DESCRIBE ${ident(stagingTable)}`);
        const hasRowKey = tableToRows(cols).rows.some(([c]) => c === ROW_KEY);
        if (!hasRowKey) {
          // Tolerate plain Parquet files as backups too.
          await state.conn.query(
            `ALTER TABLE ${ident(stagingTable)} ADD COLUMN ${ident(ROW_KEY)} BIGINT`,
          );
          await state.conn.query(
            `UPDATE ${ident(stagingTable)} SET ${ident(ROW_KEY)} = rowid`,
          );
        }
        await state.conn.query(`DROP TABLE IF EXISTS ${ident(sheetTable(id))}`);
        await state.conn.query(
          `ALTER TABLE ${ident(stagingTable)} RENAME TO ${ident(sheetTable(id))}`,
        );
        const createdAt = input.createdAt
          ? `${lit(input.createdAt)}::TIMESTAMP`
          : 'current_timestamp';
        const updatedAt = input.updatedAt
          ? `${lit(input.updatedAt)}::TIMESTAMP`
          : 'current_timestamp';
        await state.conn.query(`DELETE FROM _sheets WHERE id = ${lit(id)}`);
        await state.conn.query(
          `INSERT INTO _sheets (id, name, created_at, updated_at)
           VALUES (${lit(id)}, ${lit(input.name)}, ${createdAt}, ${updatedAt})`,
        );
        await state.conn.query(`DELETE FROM _columns WHERE sheet_id = ${lit(id)}`);
        for (const meta of input.columns ?? []) {
          await upsertColumnMeta(state, id, meta);
        }
        await state.conn.query(`DELETE FROM _jobs WHERE sheet_id = ${lit(id)}`);
        for (const job of input.jobs ?? []) {
          await state.conn.query(
            `INSERT INTO _jobs (sheet_id, column_name, status, batch_size)
             VALUES (${lit(id)}, ${lit(job.column)}, ${lit(job.status)},
                     ${Math.max(1, Math.floor(job.batchSize))})`,
          );
        }
        await state.conn.query(`DELETE FROM _validations WHERE sheet_id = ${lit(id)}`);
        for (const v of input.validations ?? []) {
          for (const rowId of v.rowIds) {
            await state.conn.query(
              `INSERT INTO _validations (sheet_id, column_name, row_id)
               VALUES (${lit(id)}, ${lit(v.column)}, ${Math.floor(rowId)})`,
            );
          }
        }
      }),
    );
    await serialized(() => afterWriteFlush(state));
    return id;
  } finally {
    await state.db.dropFile(virtualName);
  }
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export async function getStorageEstimate(): Promise<StorageEstimate> {
  try {
    const estimate = await navigator.storage.estimate();
    const persisted = await navigator.storage.persisted();
    return {
      usageBytes: estimate.usage ?? null,
      quotaBytes: estimate.quota ?? null,
      persisted,
    };
  } catch {
    return { usageBytes: null, quotaBytes: null, persisted: null };
  }
}
