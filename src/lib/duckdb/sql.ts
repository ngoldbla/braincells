/** SQL building helpers shared by the engine. Kept dependency-free for unit tests. */

/** Quote an identifier (table/column name) for DuckDB. */
export function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Quote a string literal for DuckDB. */
export function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Internal, hidden row-key column present in every sheet table. */
export const ROW_KEY = '_bc_row_id';

/** Table name for a sheet id (ids are hex UUIDs, safe as identifiers). */
export function sheetTable(sheetId: string): string {
  if (!/^[0-9a-f]{32}$/.test(sheetId)) {
    throw new Error(`Invalid sheet id: ${sheetId}`);
  }
  return `sheet_${sheetId}`;
}

export function newSheetId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

/** Filter describing which rows a generation run still needs to fill. */
export interface PendingFilter {
  /** Include rows that already have a value (regenerate). */
  overwrite: boolean;
  /** Rows never touched (user-validated cells). */
  excludeRowIds: number[];
  /**
   * When non-empty, a row is pending only if at least one of these columns
   * has a non-empty value: a prompt whose every {{ref}} resolves to blank
   * gives the model nothing to work from, so it hallucinates.
   */
  requireInputIn?: string[];
}

/** WHERE clause selecting the rows a generation run still needs to fill. */
export function pendingWhere(column: string, opts: PendingFilter): string {
  const clauses: string[] = [];
  if (!opts.overwrite) {
    // CAST covers non-VARCHAR columns, where a bare `= ''` comparison errors.
    clauses.push(`(${ident(column)} IS NULL OR CAST(${ident(column)} AS VARCHAR) = '')`);
  }
  if (opts.excludeRowIds.length) {
    const ids = opts.excludeRowIds.map((id) => Math.floor(id)).join(', ');
    clauses.push(`${ident(ROW_KEY)} NOT IN (${ids})`);
  }
  const refs = opts.requireInputIn ?? [];
  if (refs.length) {
    const nonEmpty = refs.map(
      (ref) => `(${ident(ref)} IS NOT NULL AND CAST(${ident(ref)} AS VARCHAR) <> '')`,
    );
    clauses.push(`(${nonEmpty.join(' OR ')})`);
  }
  return clauses.length ? `WHERE ${clauses.join(' AND ')}` : 'WHERE true';
}

/**
 * True when every column still carries its factory name for its position
 * (A, B, C, ...) — one signal that a sheet is untouched.
 */
export function allDefaultColumnNames(names: string[]): boolean {
  return names.length > 0 && names.every((name, i) => name === defaultColumnName(i));
}

/** Excel-style default column names: A, B, ..., Z, AA, AB, ... */
export function defaultColumnName(index: number): string {
  let n = index;
  let name = '';
  do {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return name;
}
