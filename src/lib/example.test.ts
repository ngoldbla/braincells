import { describe, expect, it } from 'vitest';
import {
  csvField,
  EXAMPLE_REVIEWS,
  EXAMPLE_SHEET_NAME,
  exampleSheetCsv,
  exampleSheetFile,
} from './example';

/** Minimal RFC-4180 line parser for asserting the fixture round-trips. */
function parseLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

describe('example sheet', () => {
  it('offers a balanced set of reviews with the review column first', () => {
    expect(EXAMPLE_SHEET_NAME).toContain('example');
    expect(EXAMPLE_REVIEWS.length).toBeGreaterThanOrEqual(6);
    const kinds = new Set(EXAMPLE_REVIEWS.map((r) => r.sentiment));
    expect(kinds).toEqual(new Set(['positive', 'negative', 'mixed']));
    expect(exampleSheetCsv().startsWith('review,product\n')).toBe(true);
  });

  it('quotes CSV fields containing commas or quotes', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a, b')).toBe('"a, b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line\nbreak')).toBe('"line\nbreak"');
  });

  it('round-trips every review through CSV escaping', () => {
    const lines = exampleSheetCsv().trimEnd().split('\n');
    expect(lines.length).toBe(EXAMPLE_REVIEWS.length + 1);
    expect(parseLine(lines[0] ?? '')).toEqual(['review', 'product']);
    lines.slice(1).forEach((line, i) => {
      const expected = EXAMPLE_REVIEWS[i];
      if (!expected) throw new Error(`missing expected review at row ${i}`);
      const [review, product] = parseLine(line);
      expect(review).toBe(expected.review);
      expect(product).toBe(expected.product);
    });
  });

  it('builds an importable .csv File named after the sheet', () => {
    const file = exampleSheetFile();
    expect(file.name).toBe(`${EXAMPLE_SHEET_NAME}.csv`);
    expect(file.type).toBe('text/csv');
  });
});
