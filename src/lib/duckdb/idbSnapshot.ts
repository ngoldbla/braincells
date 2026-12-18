/**
 * Compatibility persistence for browsers without a usable OPFS
 * (e.g. Safari/WebKit on iOS): a versioned snapshot of the whole database
 * kept in IndexedDB. DuckDB still runs in memory, but every committed write
 * refreshes the snapshot, so sheets survive reloads and tab eviction.
 *
 * Tables travel as Arrow IPC buffers, which need no DuckDB extensions and
 * restore offline (unlike Parquet, which autoloads an extension).
 */
import type { ColumnMeta, ColumnValidations, GenerationJob } from './types';

export const FALLBACK_DB_NAME = 'braincells-fallback';
export const FALLBACK_STORE_NAME = 'snapshots';
export const FALLBACK_KEY = 'database';
export const FALLBACK_VERSION = 1;

export interface FallbackSheet {
  id: string;
  name: string;
  createdAt?: string;
  updatedAt?: string;
  /** Arrow IPC file bytes of the sheet table, including the hidden row key. */
  arrow: Uint8Array;
  columns: ColumnMeta[];
  jobs: GenerationJob[];
  validations: ColumnValidations[];
}

export interface FallbackSnapshot {
  version: number;
  savedAt: number;
  sheets: FallbackSheet[];
}

export function indexedDbSupported(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(FALLBACK_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FALLBACK_STORE_NAME)) {
        db.createObjectStore(FALLBACK_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB open was blocked'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** Read the saved snapshot, or null when none exists yet. */
export async function readFallbackSnapshot(): Promise<FallbackSnapshot | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(FALLBACK_STORE_NAME, 'readonly');
    const raw = await requestResult(
      tx.objectStore(FALLBACK_STORE_NAME).get(FALLBACK_KEY),
    );
    return parseSnapshot(raw);
  } finally {
    db.close();
  }
}

/** Replace the saved snapshot atomically. */
export async function writeFallbackSnapshot(snapshot: FallbackSnapshot): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(FALLBACK_STORE_NAME, 'readwrite');
    tx.objectStore(FALLBACK_STORE_NAME).put(snapshot, FALLBACK_KEY);
    await transactionDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Validate untrusted IndexedDB data before restoring. Any malformed sheet
 * entry is skipped rather than letting one corrupt record wedge boot.
 */
export function parseSnapshot(raw: unknown): FallbackSnapshot | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as Partial<FallbackSnapshot>;
  if (candidate.version !== FALLBACK_VERSION) return null;
  if (!Array.isArray(candidate.sheets)) return null;
  const sheets: FallbackSheet[] = [];
  for (const entry of candidate.sheets) {
    if (typeof entry !== 'object' || entry === null) continue;
    const s = entry as Partial<FallbackSheet>;
    if (typeof s.id !== 'string' || !/^[0-9a-f]{32}$/.test(s.id)) continue;
    if (typeof s.name !== 'string') continue;
    if (!(s.arrow instanceof Uint8Array) || s.arrow.byteLength === 0) continue;
    sheets.push({
      id: s.id,
      name: s.name,
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : undefined,
      updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
      arrow: s.arrow,
      columns: Array.isArray(s.columns) ? (s.columns as ColumnMeta[]) : [],
      jobs: Array.isArray(s.jobs) ? (s.jobs as GenerationJob[]) : [],
      validations: Array.isArray(s.validations)
        ? (s.validations as ColumnValidations[])
        : [],
    });
  }
  return {
    version: FALLBACK_VERSION,
    savedAt: typeof candidate.savedAt === 'number' ? candidate.savedAt : 0,
    sheets,
  };
}
