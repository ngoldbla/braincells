import { describe, expect, it } from 'vitest';
import { defaultColumnName, ident, lit, newSheetId, ROW_KEY, sheetTable } from './sql';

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

describe('ROW_KEY', () => {
  it('is unlikely to collide with user column names', () => {
    expect(ROW_KEY.startsWith('_')).toBe(true);
  });
});
