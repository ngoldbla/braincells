import { describe, expect, it } from 'vitest';
import { buildBatchPrompt, parseBatchResponse } from './batch';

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
