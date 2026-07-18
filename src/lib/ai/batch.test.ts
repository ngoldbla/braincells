import { describe, expect, it } from 'vitest';
import {
  batchValuesSchema,
  buildBatchPrompt,
  buildListBatchPrompt,
  buildListSinglePrompt,
  buildSinglePrompt,
  extractListValue,
  MAX_USED_VALUES,
  parseBatchResponse,
  parseListResponse,
  SINGLE_VALUE_SCHEMA,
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

  it('asks for the {"value": …} JSON shape', () => {
    expect(buildListSinglePrompt('dog breeds')).toContain('{"value":');
  });

  it('calls out a rejected duplicate so a retry actually changes the prompt', () => {
    const prompt = buildListSinglePrompt('dog breeds', ['Pug'], 'Pug');
    expect(prompt).toContain('"Pug" was already used');
    expect(prompt).toContain('DIFFERENT value');
    expect(buildListSinglePrompt('dog breeds', ['Pug'])).not.toContain('DIFFERENT');
  });
});

describe('batchValuesSchema / SINGLE_VALUE_SCHEMA', () => {
  it('describes an object wrapping exactly N strings', () => {
    expect(batchValuesSchema(3)).toEqual({
      type: 'object',
      properties: {
        values: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
      },
      required: ['values'],
      additionalProperties: false,
    });
  });

  it('describes an object wrapping one string value', () => {
    expect(SINGLE_VALUE_SCHEMA).toEqual({
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
      additionalProperties: false,
    });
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

  it('never returns a leading count line (the "4"/"190" bug)', () => {
    expect(extractListValue('4\nPug\nBeagle\nCorgi')).toBe('Pug');
    expect(extractListValue('190\nTokyo\nParis')).toBe('Tokyo');
  });

  it('skips a header line ending with a colon', () => {
    expect(extractListValue('Here are 10 dog breeds:\n1. Pug\n2. Beagle')).toBe('Pug');
  });

  it('keeps a lone numeric answer and all-numeric lists', () => {
    expect(extractListValue('4')).toBe('4');
    expect(extractListValue('1984\n1994\n2004')).toBe('1984');
  });

  it('unwraps the {"value": …} JSON shape', () => {
    expect(extractListValue('{"value": "Pug"}')).toBe('Pug');
  });

  it('takes the first unused entry instead of a raw JSON dump', () => {
    const used = new Set(['pug']);
    expect(extractListValue('["Pug","Beagle"]', used)).toBe('Beagle');
    expect(extractListValue('1. Pug\n2. Boxer', used)).toBe('Boxer');
  });

  it('returns empty when every entry is already used', () => {
    expect(extractListValue('Pug', new Set(['pug']))).toBe('');
  });
});

describe('parseListResponse', () => {
  it('parses the {"values": …} wrapper and a bare array', () => {
    expect(parseListResponse('{"values": ["a", "b"]}', 2)).toEqual(['a', 'b']);
    expect(parseListResponse('["a", "b"]', 2)).toEqual(['a', 'b']);
  });

  it('tolerates code fences and prose around the array', () => {
    const text = 'Sure:\n```json\n["Pug", "Beagle"]\n```';
    expect(parseListResponse(text, 2)).toEqual(['Pug', 'Beagle']);
  });

  it('salvages an enumerated plain-text list', () => {
    expect(parseListResponse('1. Pug\n2. Beagle\n3. Corgi', 3)).toEqual([
      'Pug',
      'Beagle',
      'Corgi',
    ]);
  });

  it('drops a leading count or header line', () => {
    expect(parseListResponse('4\nPug\nBeagle', 4)).toEqual(['Pug', 'Beagle']);
    expect(parseListResponse('Here are 2 cities:\nTokyo\nParis', 2)).toEqual([
      'Tokyo',
      'Paris',
    ]);
  });

  it('keeps all-numeric lists intact', () => {
    expect(parseListResponse('1984\n1994\n2004', 3)).toEqual(['1984', '1994', '2004']);
  });

  it('truncates to the requested count', () => {
    expect(parseListResponse('["a","b","c","d"]', 2)).toEqual(['a', 'b']);
  });

  it('drops duplicates within the response and against the used set', () => {
    expect(parseListResponse('["Pug","pug","Beagle"]', 3, new Set(['beagle']))).toEqual([
      'Pug',
    ]);
  });

  it('renders numeric JSON elements instead of dumping objects', () => {
    expect(parseListResponse('[1984, "x", {"a":1}]', 3)).toEqual(['1984', 'x']);
  });

  it('treats a single prose line as a refusal when many values were asked for', () => {
    expect(parseListResponse('sorry, not JSON', 3)).toEqual([]);
    expect(parseListResponse('Labrador', 1)).toEqual(['Labrador']);
  });

  it('returns nothing for a blank response', () => {
    expect(parseListResponse('  \n ', 3)).toEqual([]);
  });
});

describe('parseBatchResponse', () => {
  it('parses a plain JSON array', () => {
    expect(parseBatchResponse('["x", "y"]', 2)).toEqual(['x', 'y']);
  });

  it('parses the {"values": …} wrapper the prompts now ask for', () => {
    expect(parseBatchResponse('{"values": ["x", "y"]}', 2)).toEqual(['x', 'y']);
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
