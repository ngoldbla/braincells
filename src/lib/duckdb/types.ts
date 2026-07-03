/** Values as surfaced to the UI. Rich DuckDB types are normalized on read. */
export type CellValue = string | number | boolean | null;

export interface ColumnInfo {
  name: string;
  /** DuckDB type name, e.g. VARCHAR, BIGINT, DOUBLE, DATE. */
  type: string;
}

/** Per-column metadata stored in the _columns catalog table. */
export interface ColumnMeta {
  name: string;
  /** Grid display width in pixels, or null for the default. */
  width: number | null;
  /** 'ai' columns are generated from a prompt template; 'static' are plain data. */
  kind: 'static' | 'ai';
  /** AI columns: prompt template with {{column}} references. */
  prompt: string | null;
  /** AI columns: OpenRouter model id. */
  model: string | null;
}

/**
 * Lifecycle of a generation job in the _jobs catalog table:
 * - 'queued': should run — either running right now or interrupted (tab
 *   closed, budget exhausted) and due to auto-resume when the sheet reopens.
 * - 'done': the last run filled everything it intended to.
 * - 'stopped': the user stopped it (or it failed repeatedly); never
 *   auto-resumed — clicking Generate re-queues it.
 */
export type JobStatus = 'queued' | 'done' | 'stopped';

/** A persisted generation job for one AI column (PRD R11d). */
export interface GenerationJob {
  column: string;
  status: JobStatus;
  batchSize: number;
}

/** Row ids the user marked as correct in one column (PRD R13). */
export interface ColumnValidations {
  column: string;
  rowIds: number[];
}

export interface SheetMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface SheetInfo extends SheetMeta {
  rowCount: number;
  /** Approximate on-disk size in bytes, or null if unavailable. */
  sizeBytes: number | null;
}

export interface RowPage {
  /** Stable row keys, parallel to `rows`. Used to address cell updates. */
  rowIds: number[];
  /** Row-major cell values, one array per row, ordered like the requested columns. */
  rows: CellValue[][];
}

export type ExportFormat = 'csv' | 'xlsx' | 'parquet';

export interface StorageEstimate {
  usageBytes: number | null;
  quotaBytes: number | null;
  persisted: boolean | null;
}
