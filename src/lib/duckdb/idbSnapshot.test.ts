import { describe, expect, it } from 'vitest';
import { FALLBACK_VERSION, type FallbackSnapshot, parseSnapshot } from './idbSnapshot';

const id = 'a'.repeat(32);
const arrow = new Uint8Array([1, 2, 3]);

function validSnapshot(): FallbackSnapshot {
  return {
    version: FALLBACK_VERSION,
    savedAt: 123,
    sheets: [
      {
        id,
        name: 'Reviews',
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-02 00:00:00',
        arrow,
        columns: [{ name: 'A', width: 120, kind: 'static', prompt: null, model: null }],
        jobs: [{ column: 'sentiment', status: 'queued', batchSize: 20 }],
        validations: [{ column: 'sentiment', rowIds: [1, 2] }],
      },
    ],
  };
}

describe('IndexedDB fallback snapshot', () => {
  it('round-trips a valid snapshot', () => {
    const parsed = parseSnapshot(validSnapshot());
    expect(parsed?.sheets).toHaveLength(1);
    expect(parsed?.sheets[0]?.id).toBe(id);
    expect(parsed?.sheets[0]?.arrow).toEqual(arrow);
    expect(parsed?.sheets[0]?.validations).toEqual([
      { column: 'sentiment', rowIds: [1, 2] },
    ]);
  });

  it('rejects unsupported versions and malformed containers', () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot('nope')).toBeNull();
    expect(parseSnapshot({ version: 2, sheets: [] })).toBeNull();
    expect(parseSnapshot({ version: FALLBACK_VERSION, sheets: 'no' })).toBeNull();
  });

  it('skips malformed sheet entries individually', () => {
    const snap = validSnapshot();
    const raw = {
      ...snap,
      sheets: [
        { ...snap.sheets[0], id: '../../bad' },
        { ...snap.sheets[0], arrow: new Uint8Array() },
        { ...snap.sheets[0], columns: 'not-an-array', jobs: null, validations: 5 },
      ],
    };
    const parsed = parseSnapshot(raw);
    expect(parsed?.sheets).toHaveLength(1);
    expect(parsed?.sheets[0]?.columns).toEqual([]);
    expect(parsed?.sheets[0]?.jobs).toEqual([]);
    expect(parsed?.sheets[0]?.validations).toEqual([]);
  });
});
