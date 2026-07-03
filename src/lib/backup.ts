/**
 * Full-data backup & restore (PRD R5): one zip archive containing every
 * sheet as Parquet plus a manifest, generated and parsed fully client-side.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { ColumnMeta, ColumnValidations, GenerationJob } from './duckdb/types';

/**
 * Version history:
 * - 1: manifest with id/name/file per sheet.
 * - 2: adds per-sheet createdAt/updatedAt and column metadata (widths, AI
 *      column prompts/models) so restores keep them.
 * - 3: adds generation queue state (jobs) and validated cells, so an
 *      interrupted run resumes — and teaching examples survive — on the
 *      machine you restore to.
 * Parsing accepts any version ≤ BACKUP_VERSION; older manifests simply lack
 * the optional fields.
 */
export const BACKUP_VERSION = 3;
export const MANIFEST_NAME = 'manifest.json';

export interface BackupManifestSheet {
  id: string;
  name: string;
  file: string;
  createdAt?: string;
  updatedAt?: string;
  columns?: ColumnMeta[];
  jobs?: GenerationJob[];
  validations?: ColumnValidations[];
}

export interface BackupManifest {
  app: 'brain-cells';
  version: number;
  createdAt: string;
  sheets: BackupManifestSheet[];
}

export interface BackupEntry {
  id: string;
  name: string;
  parquet: Uint8Array;
  createdAt?: string;
  updatedAt?: string;
  columns?: ColumnMeta[];
  jobs?: GenerationJob[];
  validations?: ColumnValidations[];
}

/** Assemble a backup zip from per-sheet Parquet buffers. */
export function buildBackupZip(entries: BackupEntry[], createdAt: string): Uint8Array {
  const manifest: BackupManifest = {
    app: 'brain-cells',
    version: BACKUP_VERSION,
    createdAt,
    sheets: entries.map((e, i) => ({
      id: e.id,
      name: e.name,
      file: `sheets/${String(i).padStart(4, '0')}.parquet`,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
      columns: e.columns,
      jobs: e.jobs,
      validations: e.validations,
    })),
  };
  const files: Record<string, Uint8Array> = {
    [MANIFEST_NAME]: strToU8(JSON.stringify(manifest, null, 2)),
  };
  entries.forEach((e, i) => {
    const sheet = manifest.sheets[i];
    if (sheet) files[sheet.file] = e.parquet;
  });
  // Parquet is already compressed; store instead of deflating.
  return zipSync(files, { level: 0 });
}

/** Parse a backup zip back into per-sheet Parquet buffers. */
export function parseBackupZip(zip: Uint8Array): BackupEntry[] {
  const files = unzipSync(zip);
  const manifestRaw = files[MANIFEST_NAME];
  if (!manifestRaw) throw new Error('Not a Brain Cells backup: manifest.json missing');
  const manifest = JSON.parse(strFromU8(manifestRaw)) as BackupManifest;
  if (manifest.app !== 'brain-cells') {
    throw new Error('Not a Brain Cells backup');
  }
  if (manifest.version > BACKUP_VERSION) {
    throw new Error(
      `Backup was created by a newer version of Brain Cells (v${manifest.version})`,
    );
  }
  return manifest.sheets.map((s) => {
    const parquet = files[s.file];
    if (!parquet) throw new Error(`Backup is corrupt: ${s.file} missing`);
    return {
      id: s.id,
      name: s.name,
      parquet,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      columns: s.columns,
      jobs: s.jobs,
      validations: s.validations,
    };
  });
}
