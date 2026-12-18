import { describe, expect, it } from 'vitest';
import {
  buildStarters,
  emptyTemplateRefs,
  findStarter,
  INDEPENDENT_IDEAS,
  pickStarterSource,
  sheetLooksEmpty,
  starterPreset,
  uniqueColumnName,
} from './starters';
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

  it('flags refs to known columns that are completely empty', () => {
    const known = ['A', 'B', 'C'];
    expect(
      emptyTemplateRefs('Classify the sentiment of {{A}}', known, ['A', 'B', 'C']),
    ).toEqual(['A']);
    expect(emptyTemplateRefs('Compare {{A}} and {{B}}', known, ['A'])).toEqual(['A']);
    expect(emptyTemplateRefs('Classify {{A}}', known, ['B'])).toEqual([]);
    // Unknown refs are handled by the dialog's own warning, not this one.
    expect(emptyTemplateRefs('Classify {{missing}}', known, ['A'])).toEqual([]);
    expect(emptyTemplateRefs('Name one large world city.', known, ['A'])).toEqual([]);
  });

  it('recognizes a sheet where every column is empty', () => {
    const known = ['A', 'B', 'C'];
    const cols = known.map((name) => ({ name, type: 'VARCHAR' }));
    expect(sheetLooksEmpty(cols, ['A', 'B', 'C'])).toBe(true);
    expect(sheetLooksEmpty(cols, ['A', 'B'])).toBe(false);
    expect(sheetLooksEmpty([], [])).toBe(true);
  });

  it('builds starters for a chosen source column', () => {
    const starters = buildStarters(columns, 'notes');
    for (const starter of starters) {
      expect(extractRefs(starter.template)).toEqual(['notes']);
    }
    // Unknown overrides fall back to the default text column.
    expect(extractRefs(buildStarters(columns, 'missing')[0]?.template ?? '')).toEqual([
      'review',
    ]);
  });

  it('offers no-reference ideas with distinct names and no {{refs}}', () => {
    expect(INDEPENDENT_IDEAS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(INDEPENDENT_IDEAS.map((i) => i.id)).size).toBe(
      INDEPENDENT_IDEAS.length,
    );
    expect(new Set(INDEPENDENT_IDEAS.map((i) => i.columnName)).size).toBe(
      INDEPENDENT_IDEAS.length,
    );
    for (const idea of INDEPENDENT_IDEAS) {
      expect(extractRefs(idea.template)).toEqual([]);
      expect(idea.template.trim().length).toBeGreaterThan(0);
    }
  });

  it('builds a collision-free preset for a named starter', () => {
    const preset = starterPreset(columns, 'classify');
    expect(preset).toEqual({
      id: 'classify',
      label: 'Classify',
      name: 'sentiment',
      template: 'Classify the sentiment of {{review}} as positive, negative, or mixed.',
    });
    expect(findStarter(columns, 'nope')).toBeNull();
    expect(starterPreset(columns, 'nope')).toBeNull();
    const withSentiment = [...columns, { name: 'sentiment', type: 'VARCHAR' }];
    expect(starterPreset(withSentiment, 'classify')?.name).toBe('sentiment_2');
    expect(
      uniqueColumnName('sentiment', [
        ...withSentiment,
        { name: 'sentiment_2', type: 'VARCHAR' },
      ]),
    ).toBe('sentiment_3');
    expect(uniqueColumnName('fresh', columns)).toBe('fresh');
  });
});
