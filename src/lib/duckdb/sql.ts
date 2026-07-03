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
