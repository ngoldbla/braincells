import { describe, expect, it } from 'vitest';
import {
  buildBatchPrompt,
  buildListBatchPrompt,
  buildListSinglePrompt,
  buildSinglePrompt,
  extractListValue,
  MAX_USED_VALUES,
  parseBatchResponse,
} from './batch';

describe('buildBatchPrompt', () => {
  it('includes the instruction once and each row as JSON', () => {
    const prompt = buildBatchPrompt('Classify {{comment}}', [
      { comment: 'great' },
      { comment: 'awful' },
    ]);
    expect(prompt).toContain('Classify {{comment}}');
    expect(prompt).toContain('exactly 2 strings');
    expect(prompt).toContain('[{"comment":"great"},{"comment":"awful"}]');
  });

  it('only ships referenced columns, missing values as null', () => {
    const prompt = buildBatchPrompt('Use {{a}}', [{ a: 1, b: 'secret' }, {}]);
    expect(prompt).toContain('[{"a":1},{"a":null}]');
    expect(prompt).not.toContain('secret');
  });

  it('omits the examples section when there are none', () => {
    const prompt = buildBatchPrompt('Use {{a}}', [{ a: 1 }], []);
    expect(prompt).not.toContain('Validated examples');
  });

  it('lists validated examples as input → output pairs before the rows', () => {
    const prompt = buildBatchPrompt(
      'Classify {{comment}}',
      [{ comment: 'meh' }],
      [
        { values: { comment: 'great' }, output: 'positive' },
        { values: { comment: 'awful', other: 'hidden' }, output: 'negative' },
      ],
    );
    expect(prompt).toContain('# Validated examples');
    expect(prompt).toContain('{"comment":"great"} → "positive"');
    expect(prompt).toContain('{"comment":"awful"} → "negative"');
    expect(prompt).not.toContain('hidden');
    // The rows section must stay last so batch parsing conventions hold.
    expect(prompt.indexOf('# Validated examples')).toBeLessThan(prompt.indexOf('# Rows'));
    expect(prompt.trimEnd().endsWith('[{"comment":"meh"}]')).toBe(true);
  });
});

describe('buildSinglePrompt', () => {
  it('is just the rendered template without examples', () => {
    expect(buildSinglePrompt('Classify {{c}}', { c: 'hi' })).toBe('Classify hi');
  });

  it('renders each example through the template with its correct output', () => {
    const prompt = buildSinglePrompt('Classify {{c}}', { c: 'meh' }, [
      { values: { c: 'great' }, output: 'positive' },
    ]);
    expect(prompt).toContain('# Example 1');
    expect(prompt).toContain('Classify great');
    expect(prompt).toContain('# Correct output 1');
    expect(prompt).toContain('positive');
    // The real instruction comes last.
    expect(prompt.trimEnd().endsWith('Classify meh')).toBe(true);
  });
});

describe('buildListBatchPrompt', () => {
  it('asks for N distinct values with the instruction, no rows section', () => {
    const prompt = buildListBatchPrompt('names of dog breeds', 20);
    expect(prompt).toContain('exactly 20 distinct values');
    expect(prompt).toContain('exactly 20 strings');
    expect(prompt).toContain('names of dog breeds');
    expect(prompt).not.toContain('# Rows');
    expect(prompt).not.toContain('Already used');
  });

  it('lists already-used values as JSON to exclude', () => {
    const prompt = buildListBatchPrompt('dog breeds', 5, ['Pug', 'Corgi']);
    expect(prompt).toContain('# Already used — do not repeat any of these');
    expect(prompt).toContain('["Pug","Corgi"]');
  });

  it('caps the exclusion list at the most recent values', () => {
    const used = Array.from({ length: MAX_USED_VALUES + 50 }, (_, i) => `v${i}`);
    const prompt = buildListBatchPrompt('x', 5, used);
    expect(prompt).not.toContain('"v49"');
    expect(prompt).toContain('"v50"');
    expect(prompt).toContain(`"v${MAX_USED_VALUES + 49}"`);
  });
});

describe('buildListSinglePrompt', () => {
  it('demands exactly one value after the instruction', () => {
    const prompt = buildListSinglePrompt('names of dog breeds');
    expect(prompt.startsWith('names of dog breeds')).toBe(true);
    expect(prompt).toContain('exactly ONE value');
    expect(prompt).not.toContain('already-used');
  });

  it('includes the exclusion list only when non-empty', () => {
    const prompt = buildListSinglePrompt('dog breeds', ['Labrador']);
    expect(prompt).toContain('Do not repeat any of these already-used values:');
    expect(prompt).toContain('["Labrador"]');
  });
});

describe('extractListValue', () => {
  it('passes a plain value through', () => {
    expect(extractListValue('Labrador')).toBe('Labrador');
  });

  it('takes the first entry of an enumerated list', () => {
    expect(extractListValue('1. Labrador\n2. Poodle\n3. Pug')).toBe('Labrador');
    expect(extractListValue('- Beagle\n- Boxer')).toBe('Beagle');
  });

  it('strips wrapping quotes and leading blank lines', () => {
    expect(extractListValue('\n  "Great Dane"\n')).toBe('Great Dane');
  });

  it('returns empty string for blank responses', () => {
    expect(extractListValue('   \n  ')).toBe('');
  });
});

describe('parseBatchResponse', () => {
  it('parses a plain JSON array', () => {
    expect(parseBatchResponse('["x", "y"]', 2)).toEqual(['x', 'y']);
  });

  it('tolerates code fences and surrounding prose', () => {
    const text = 'Here you go:\n```json\n["positive", "negative"]\n```\nDone!';
    expect(parseBatchResponse(text, 2)).toEqual(['positive', 'negative']);
  });

  it('stringifies non-string elements', () => {
    expect(parseBatchResponse('[1, {"a":2}]', 2)).toEqual(['1', '{"a":2}']);
  });

  it('rejects length mismatches', () => {
    expect(() => parseBatchResponse('["only one"]', 2)).toThrow('expected 2');
  });

  it('rejects responses without an array', () => {
    expect(() => parseBatchResponse('positive', 1)).toThrow('no JSON array');
  });

  it('rejects malformed JSON', () => {
    expect(() => parseBatchResponse('["unterminated', 1)).toThrow();
  });
});
