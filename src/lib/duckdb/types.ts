/** Values as surfaced to the UI. Rich DuckDB types are normalized on read. */
export type CellValue = string | number | boolean | null;

export interface ColumnInfo {
  name: string;
  /** DuckDB type name, e.g. VARCHAR, BIGINT, DOUBLE, DATE. */
  type: string;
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
  /** Row-major cell values, one array per row, ordered like `columns`. */
  rows: CellValue[][];
  columns: ColumnInfo[];
  totalRows: number;
}

export type ExportFormat = 'csv' | 'xlsx' | 'parquet';

export interface StorageEstimate {
  usageBytes: number | null;
  quotaBytes: number | null;
  persisted: boolean | null;
}
