import { describe, expect, it } from 'vitest';
import {
  batchValuesSchema,
  buildBatchPrompt,
  buildListBatchPrompt,
  buildListSinglePrompt,
  buildSinglePrompt,
  echoBatchSchema,
  extractListValue,
  MAX_USED_VALUES,
  parseEchoBatchResponse,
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
    expect(prompt).toContain('exactly 2 objects');
    expect(prompt).toContain('adds "output"');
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
    expect(prompt).toContain('{"comment":"great","output":"positive"}');
    expect(prompt).toContain('{"comment":"awful","output":"negative"}');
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

describe('echoBatchSchema', () => {
  it('describes objects echoing each ref plus the output', () => {
    expect(echoBatchSchema(2, ['A'])).toEqual({
      type: 'object',
      properties: {
        values: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              A: { type: ['string', 'number', 'boolean', 'null'] },
              output: { type: 'string' },
            },
            required: ['A', 'output'],
            additionalProperties: false,
          },
          minItems: 2,
          maxItems: 2,
        },
      },
      required: ['values'],
      additionalProperties: false,
    });
  });
});

describe('parseEchoBatchResponse', () => {
  const rows = [{ A: 'Rome' }, { A: 'Paris' }, { A: 'Cairo' }];

  it('assigns outputs by echoed input, regardless of element order', () => {
    const text = JSON.stringify({
      values: [
        { A: 'Cairo', output: 'Pyramids' },
        { A: 'rome', output: 'Colosseum' }, // case-insensitive match
        { A: 'Paris', output: 'Eiffel Tower' },
      ],
    });
    expect(parseEchoBatchResponse(text, rows, ['A'])).toEqual([
      'Colosseum',
      'Eiffel Tower',
      'Pyramids',
    ]);
  });

  it('tolerates code fences and prose around the array', () => {
    const text = 'Sure:\n```json\n[{"A":"Rome","output":"Colosseum"}]\n```';
    expect(parseEchoBatchResponse(text, rows, ['A'])).toEqual(['Colosseum', null, null]);
  });

  it('leaves rows null when the echo does not match any row (drift)', () => {
    const text = JSON.stringify({
      values: [
        { A: 'Rome', output: 'Colosseum' },
        { A: 'Atlantis', output: 'Paris, France' }, // drifted echo → no row
        { A: 'Cairo', output: 'Pyramids' },
      ],
    });
    expect(parseEchoBatchResponse(text, rows, ['A'])).toEqual([
      'Colosseum',
      null,
      'Pyramids',
    ]);
  });

  it('consumes duplicate input values in order', () => {
    const dup = [{ A: 'x' }, { A: 'x' }];
    const text = '[{"A":"x","output":"first"},{"A":"x","output":"second"}]';
    expect(parseEchoBatchResponse(text, dup, ['A'])).toEqual(['first', 'second']);
  });

  it('accepts a clean plain string array positionally as a last resort', () => {
    expect(parseEchoBatchResponse('["a","b","c"]', rows, ['A'])).toEqual(['a', 'b', 'c']);
  });

  it('rejects a plain array that mostly parrots the inputs back', () => {
    expect(parseEchoBatchResponse('["Colosseum","rome","paris"]', rows, ['A'])).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('rejects the shifted "City, Country" echo from the bug report', () => {
    const cities = [{ A: 'Rome' }, { A: 'Sao Paulo' }, { A: 'Tehran' }];
    const drifted = '["Colosseum", "Rome, Italy", "Sao Paulo, Brazil"]';
    expect(parseEchoBatchResponse(drifted, cities, ['A'])).toEqual([null, null, null]);
  });

  it('keeps answers that merely mention their own row value', () => {
    const cities = [{ A: 'Rome' }, { A: 'Paris' }];
    const fine = '["Rome, home of the Colosseum", "Paris has the Eiffel Tower"]';
    expect(parseEchoBatchResponse(fine, cities, ['A'])).toEqual([
      'Rome, home of the Colosseum',
      'Paris has the Eiffel Tower',
    ]);
  });

  it('rejects a plain array of the wrong length', () => {
    expect(parseEchoBatchResponse('["a","b"]', rows, ['A'])).toEqual([null, null, null]);
  });

  it('returns all null for prose or malformed JSON', () => {
    expect(parseEchoBatchResponse('sorry, no JSON here', rows, ['A'])).toEqual([
      null,
      null,
      null,
    ]);
    expect(parseEchoBatchResponse('[{"A":"Rome","output":', rows, ['A'])).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('ignores elements with a missing or blank output', () => {
    const text =
      '[{"A":"Rome","output":""},{"A":"Paris"},{"A":"Cairo","output":"Pyramids"}]';
    expect(parseEchoBatchResponse(text, rows, ['A'])).toEqual([null, null, 'Pyramids']);
  });

  it('tolerates punctuation, quote, and spacing drift in echoes', () => {
    const fancy = [{ A: '“Okay” at best, really' }, { A: 'Works — fine' }];
    const text = JSON.stringify({
      values: [
        { A: 'okay at best really', output: 'mixed' },
        { A: '“Works” - fine!', output: 'positive' },
      ],
    });
    expect(parseEchoBatchResponse(text, fancy, ['A'])).toEqual(['mixed', 'positive']);
  });

  it('keeps Unicode letters when normalizing echoes', () => {
    const jp = [{ A: '速い配送と長持ちバッテリー' }];
    const text = JSON.stringify({
      values: [{ A: '速い配送と長持ちバッテリー。', output: '良い' }],
    });
    expect(parseEchoBatchResponse(text, jp, ['A'])).toEqual(['良い']);
  });

  it('matches a shortened echo to its unique row (Qwen 0.5B drift), ignoring fabricated rows', () => {
    const reviews = [
      { review: 'Setup took five minutes and it just works. Highly recommend.' },
      { review: 'The app keeps crashing and support never replied.' },
      { review: 'Arrived scratched and the replacement was also faulty.' },
    ];
    const text = JSON.stringify({
      values: [
        { review: 'Setup took five minutes and it just works.', output: 'Easy setup' },
        { review: 'Highly recommend.', output: 'hallucinated row' },
        {
          review: 'Arrived scratched and the replacement was also faulty.',
          output: 'Faulty',
        },
        {
          review: 'The app keeps crashing and support never replied.',
          output: 'Crashes',
        },
      ],
    });
    expect(parseEchoBatchResponse(text, reviews, ['review'])).toEqual([
      'Easy setup',
      'Crashes',
      'Faulty',
    ]);
  });

  it('accepts an echo with extra trailing words when it uniquely fits', () => {
    const short = [{ A: 'Battery died after two days' }];
    const text = JSON.stringify({
      values: [{ A: 'Battery died after two days of normal use', output: 'bad battery' }],
    });
    expect(parseEchoBatchResponse(text, short, ['A'])).toEqual(['bad battery']);
  });

  it('refuses to guess when a shortened echo fits more than one row', () => {
    const similar = [
      { note: 'Customer said the delivery was fast and the packaging was great' },
      { note: 'Customer said the delivery was fast and the box arrived damaged' },
    ];
    const text = JSON.stringify({
      values: [{ note: 'Customer said the delivery was fast', output: 'Fast delivery' }],
    });
    expect(parseEchoBatchResponse(text, similar, ['note'])).toEqual([null, null]);
  });

  it('does not fuzzy-match a short echo prefix', () => {
    const short = [{ A: 'Fast shipping and battery lasts all day' }];
    const text = JSON.stringify({
      values: [{ A: 'Fast shipping', output: 'x' }],
    });
    expect(parseEchoBatchResponse(text, short, ['A'])).toEqual([null]);
  });
});
