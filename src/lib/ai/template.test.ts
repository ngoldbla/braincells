import { describe, expect, it } from 'vitest';
import { extractRefs, MAX_CELL_CHARS, renderTemplate, truncateCell } from './template';

describe('extractRefs', () => {
  it('finds unique column references in order', () => {
    expect(
      extractRefs('Classify {{comment}} against {{ rubric }} and {{comment}}'),
    ).toEqual(['comment', 'rubric']);
  });

  it('handles templates with no references', () => {
    expect(extractRefs('Write a haiku about ducks')).toEqual([]);
  });

  it('ignores empty braces', () => {
    expect(extractRefs('{{}} {{ }}')).toEqual([]);
  });

  it('supports names with spaces and unicode', () => {
    expect(extractRefs('{{Product Name}} → {{名前}}')).toEqual(['Product Name', '名前']);
  });
});

describe('renderTemplate', () => {
  it('substitutes row values', () => {
    expect(renderTemplate('Sentiment of {{comment}}?', { comment: 'love it' })).toBe(
      'Sentiment of love it?',
    );
  });

  it('renders null and missing values as empty strings', () => {
    expect(renderTemplate('a={{a}} b={{b}}', { a: null })).toBe('a= b=');
  });

  it('stringifies numbers and booleans', () => {
    expect(renderTemplate('{{n}}/{{b}}', { n: 42, b: false })).toBe('42/false');
  });

  it('leaves non-reference text untouched', () => {
    expect(renderTemplate('100% {sure} }}{{', {})).toBe('100% {sure} }}{{');
  });

  it('truncates enormous cell values with a visible marker', () => {
    const huge = 'x'.repeat(MAX_CELL_CHARS * 3);
    const rendered = renderTemplate('{{a}}', { a: huge });
    expect(rendered.length).toBeLessThan(MAX_CELL_CHARS + 50);
    expect(rendered).toContain('truncated');
  });
});

describe('truncateCell', () => {
  it('passes short values through untouched', () => {
    expect(truncateCell('hello')).toBe('hello');
  });

  it('cuts at the limit and marks the cut', () => {
    const out = truncateCell('y'.repeat(MAX_CELL_CHARS + 1));
    expect(out.startsWith('y'.repeat(100))).toBe(true);
    expect(out.endsWith('[…truncated]')).toBe(true);
  });
});
