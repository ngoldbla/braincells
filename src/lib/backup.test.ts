import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildBackupZip, parseBackupZip } from './backup';

describe('backup zip round-trip', () => {
  it('preserves sheet names, ids, and bytes', () => {
    const entries = [
      { id: 'a'.repeat(32), name: 'Sheet one', parquet: new Uint8Array([1, 2, 3]) },
      { id: 'b'.repeat(32), name: 'Ünï/côde 名前', parquet: new Uint8Array([4, 5]) },
    ];
    const zip = buildBackupZip(entries, '2026-07-03T00:00:00.000Z');
    const restored = parseBackupZip(zip);
    expect(restored).toHaveLength(2);
    expect(restored[0]?.name).toBe('Sheet one');
    expect(restored[0]?.parquet).toEqual(new Uint8Array([1, 2, 3]));
    expect(restored[1]?.name).toBe('Ünï/côde 名前');
    expect(restored[1]?.parquet).toEqual(new Uint8Array([4, 5]));
  });

  it('rejects zips that are not Brain Cells backups', () => {
    expect(() => parseBackupZip(new Uint8Array([80, 75, 5, 6, 0, 0]))).toThrow();
  });

  it('rejects backups from a newer format version', () => {
    const zip = buildBackupZip([], '2026-07-03T00:00:00.000Z');
    const evil = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({ app: 'brain-cells', version: 999, createdAt: '', sheets: [] }),
      ),
    });
    expect(() => parseBackupZip(evil)).toThrow('newer version');
    expect(parseBackupZip(zip)).toEqual([]);
  });
});
