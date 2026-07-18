import { describe, expect, it } from 'vitest';
import {
  allDefaultColumnNames,
  defaultColumnName,
  ident,
  lit,
  newSheetId,
  pendingWhere,
  ROW_KEY,
  sheetTable,
} from './sql';

describe('ident', () => {
  it('quotes identifiers', () => {
    expect(ident('name')).toBe('"name"');
  });
  it('escapes embedded quotes', () => {
    expect(ident('we"ird')).toBe('"we""ird"');
  });
});

describe('lit', () => {
  it('quotes strings and escapes single quotes', () => {
    expect(lit("it's")).toBe("'it''s'");
  });
});

describe('sheetTable', () => {
  it('builds a table name from a hex id', () => {
    const id = newSheetId();
    expect(sheetTable(id)).toBe(`sheet_${id}`);
  });
  it('rejects malformed ids (SQL injection guard)', () => {
    expect(() => sheetTable('x"; DROP TABLE _sheets; --')).toThrow();
    expect(() => sheetTable('short')).toThrow();
  });
});

describe('defaultColumnName', () => {
  it('produces Excel-style names', () => {
    expect(defaultColumnName(0)).toBe('A');
    expect(defaultColumnName(25)).toBe('Z');
    expect(defaultColumnName(26)).toBe('AA');
    expect(defaultColumnName(27)).toBe('AB');
    expect(defaultColumnName(701)).toBe('ZZ');
    expect(defaultColumnName(702)).toBe('AAA');
  });
});

describe('allDefaultColumnNames', () => {
  it('accepts factory names in order', () => {
    expect(allDefaultColumnNames(['A', 'B', 'C'])).toBe(true);
    expect(allDefaultColumnNames(['A'])).toBe(true);
  });
  it('rejects renamed, reordered, or empty column sets', () => {
    expect(allDefaultColumnNames(['A', 'name'])).toBe(false);
    expect(allDefaultColumnNames(['B', 'A'])).toBe(false);
    expect(allDefaultColumnNames([])).toBe(false);
  });
});

describe('pendingWhere', () => {
  it('selects empty target cells by default', () => {
    expect(pendingWhere('out', { overwrite: false, excludeRowIds: [] })).toBe(
      `WHERE ("out" IS NULL OR CAST("out" AS VARCHAR) = '')`,
    );
  });
  it('selects every row when overwriting with nothing excluded', () => {
    expect(pendingWhere('out', { overwrite: true, excludeRowIds: [] })).toBe(
      'WHERE true',
    );
  });
  it('excludes validated rows by row key', () => {
    expect(pendingWhere('out', { overwrite: true, excludeRowIds: [1, 3] })).toBe(
      `WHERE "${ROW_KEY}" NOT IN (1, 3)`,
    );
  });
  it('requires at least one referenced input to be non-empty', () => {
    expect(
      pendingWhere('out', {
        overwrite: true,
        excludeRowIds: [],
        requireInputIn: ['A', 'B'],
      }),
    ).toBe(
      `WHERE (("A" IS NOT NULL AND CAST("A" AS VARCHAR) <> '') OR ("B" IS NOT NULL AND CAST("B" AS VARCHAR) <> ''))`,
    );
  });
  it('ignores an empty requireInputIn (templates without references)', () => {
    expect(
      pendingWhere('out', { overwrite: true, excludeRowIds: [], requireInputIn: [] }),
    ).toBe('WHERE true');
  });
});

describe('ROW_KEY', () => {
  it('is unlikely to collide with user column names', () => {
    expect(ROW_KEY.startsWith('_')).toBe(true);
  });
});
