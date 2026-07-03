import { describe, expect, it } from 'vitest';
import { buildBatchPrompt, buildSinglePrompt, parseBatchResponse } from './batch';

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
