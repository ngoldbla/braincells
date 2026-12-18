import { describe, expect, it } from 'vitest';
import { buildStarters, pickStarterSource } from './starters';
import { extractRefs } from './template';

describe('column starters', () => {
  const columns = [
    { name: 'id', type: 'BIGINT' },
    { name: 'review', type: 'VARCHAR' },
    { name: 'notes', type: 'VARCHAR' },
  ];

  it('references the first text column, not a numeric id', () => {
    expect(pickStarterSource(columns)).toBe('review');
    for (const starter of buildStarters(columns)) {
      expect(extractRefs(starter.template)).toEqual(['review']);
      expect(starter.template).not.toContain('{{id}}');
      expect(starter.template.trim().length).toBeGreaterThan(0);
      expect(starter.columnName.trim().length).toBeGreaterThan(0);
    }
  });

  it('falls back to the first column when all columns are numeric', () => {
    expect(pickStarterSource([{ name: 'amount', type: 'DOUBLE' }])).toBe('amount');
  });

  it('returns null source for an empty sheet and still builds valid starters', () => {
    expect(pickStarterSource([])).toBeNull();
    const starters = buildStarters([]);
    expect(starters.length).toBeGreaterThanOrEqual(3);
    for (const starter of starters) {
      expect(starter.template).toContain('{{text}}');
    }
  });

  it('offers distinct labels, names, and ids', () => {
    const starters = buildStarters(columns);
    expect(new Set(starters.map((s) => s.id)).size).toBe(starters.length);
    expect(new Set(starters.map((s) => s.columnName)).size).toBe(starters.length);
    expect(starters.map((s) => s.label)).toEqual([
      'Classify',
      'Summarize',
      'Extract',
      'Translate',
    ]);
  });
});
