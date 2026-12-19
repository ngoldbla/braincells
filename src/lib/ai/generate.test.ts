import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OpenRouterDataPolicyError,
  OpenRouterProviderError,
  OpenRouterRequestError,
} from '../openrouter/client';
import { batchValuesSchema, echoBatchSchema, SINGLE_VALUE_SCHEMA } from './batch';
import { CloudRequestError } from './cloudEndpoint';
import { batchMaxTokens, type GenerateOptions, generateColumn } from './generate';
import type { CompletionProvider, CompletionRequest } from './provider';

// The generator's engine access is narrow; mock it with an in-memory sheet.
vi.mock('../duckdb/engine', () => {
  return {
    getValidatedRowIds: vi.fn(async () => validatedIds),
    getRowsByIds: vi.fn(async () => ({ rowIds: [], rows: [] })),
    getDistinctColumnValues: vi.fn(async () => existingValues),
    countPendingRows: vi.fn(
      async (_sheetId: string, _column: string, opts: { requireInputIn?: string[] }) =>
        pendingRowIds(opts.requireInputIn).length,
    ),
    getPendingRows: vi.fn(
      async (
        _sheetId: string,
        _column: string,
        refs: string[],
        opts: { requireInputIn?: string[]; afterRowKey: number | null; limit: number },
      ) => {
        const rowIds = pendingRowIds(opts.requireInputIn)
          .filter((rowId) => opts.afterRowKey === null || rowId > opts.afterRowKey)
          .slice(0, opts.limit);
        return {
          rowIds,
          rows: rowIds.map((rowId) => refs.map((ref) => inputs[ref]?.[rowId] ?? null)),
        };
      },
    ),
    updateColumnCells: vi.fn(
      async (
        _sheetId: string,
        _column: string,
        updates: { rowId: number; value: string | null }[],
      ) => {
        for (const u of updates) cells[u.rowId] = u.value;
        return { promotedColumn: null };
      },
    ),
  };
});

/** The mocked sheet: one target column, null = pending. */
let cells: (string | null)[] = [];
let validatedIds: number[] = [];
/** Referenced input columns, keyed by name. */
let inputs: Record<string, (string | null)[]> = {};
/** Distinct values already in the target column (seeds list-mode exclusion). */
let existingValues: string[] = [];

/** Mirrors pendingWhere: empty target cell, and (when refs are required) at
 * least one referenced input non-empty. */
function pendingRowIds(requireInputIn: string[] | undefined): number[] {
  const refs = requireInputIn ?? [];
  return cells
    .map((value, rowId) => ({ value, rowId }))
    .filter(({ value }) => value === null)
    .filter(
      ({ rowId }) =>
        !refs.length ||
        refs.some((ref) => {
          const v = inputs[ref]?.[rowId];
          return v !== null && v !== undefined && v !== '';
        }),
    )
    .map(({ rowId }) => rowId);
}

function provider(
  complete: (req: CompletionRequest) => Promise<string>,
  kind: 'openrouter' | 'local' = 'local',
): CompletionProvider {
  return { kind, prepare: async () => {}, complete };
}

function options(overrides: Partial<GenerateOptions>): GenerateOptions {
  return {
    sheetId: 'sheet',
    column: 'out',
    template: 'Fill the cell',
    provider: provider(async () => 'value'),
    batchSize: 1,
    overwrite: false,
    shouldStop: () => false,
    onProgress: () => {},
    ...overrides,
  };
}

beforeEach(() => {
  cells = [null, null, null];
  validatedIds = [];
  inputs = {};
  existingValues = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('batchMaxTokens', () => {
  it('scales with batch size and stays capped', () => {
    expect(batchMaxTokens(1)).toBe(912);
    expect(batchMaxTokens(10)).toBe(4512);
    expect(batchMaxTokens(100)).toBe(8000);
  });
});

describe('generateColumn', () => {
  it('fills every pending cell and completes', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({ provider: provider(async () => `v${++calls}`) }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['v1', 'v2', 'v3']);
  });

  it('skips rows whose referenced inputs are all empty instead of hallucinating', async () => {
    inputs = { A: ['France', '', null] };
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'Capital of {{A}}?',
        provider: provider(async () => {
          calls++;
          return 'Paris';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(1);
    expect(calls).toBe(1); // no requests for the two blank-input rows
    expect(cells).toEqual(['Paris', null, null]);
    expect(result.notes.join(' ')).toContain('2 rows skipped');
  });

  it('still fills every row when the template references no columns', async () => {
    inputs = { A: [null, null, null] }; // inputs exist but the template ignores them
    const colors = ['red', 'green', 'blue'];
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'Invent a color name',
        provider: provider(async () => colors[calls++] ?? 'extra'),
      }),
    );
    expect(result.generated).toBe(3);
    expect(result.notes).toEqual([]);
    expect(cells).toEqual(colors);
  });

  it('asks for N distinct values in one batch for a template with no refs', async () => {
    const prompts: string[] = [];
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 10,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          return JSON.stringify(['Labrador', 'Pug', 'Corgi']);
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['Labrador', 'Pug', 'Corgi']);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('exactly 3 distinct values');
    expect(prompts[0]).not.toContain('# Rows');
  });

  it('excludes earlier batches from later list-mode prompts', async () => {
    const prompts: string[] = [];
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 2,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          calls++;
          // The 3rd row rides alone, so it goes through the single-value path.
          return calls === 1 ? '["Labrador","Pug"]' : 'Corgi';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['Labrador', 'Pug', 'Corgi']);
    expect(prompts[0]).not.toContain('Labrador');
    expect(prompts[1]).toContain('"Labrador"');
    expect(prompts[1]).toContain('"Pug"');
  });

  it('keeps list-mode fallback prompts distinct after a batch parse failure', async () => {
    const prompts: string[] = [];
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 3,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          calls++;
          if (calls === 1) return 'sorry, not JSON';
          return ['Beagle', 'Boxer', 'Akita'][calls - 2] ?? 'extra';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['Beagle', 'Boxer', 'Akita']);
    // Fallback singles demand one value and carry the values written so far.
    expect(prompts[1]).toContain('exactly ONE value');
    expect(prompts[2]).toContain('"Beagle"');
    expect(prompts[3]).toContain('"Boxer"');
  });

  it('seeds the list-mode exclusion set from values already in the column', async () => {
    existingValues = ['Labrador'];
    const prompts: string[] = [];
    await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 10,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          return '["Pug","Corgi","Akita"]';
        }),
      }),
    );
    expect(prompts[0]).toContain('Already used');
    expect(prompts[0]).toContain('"Labrador"');
  });

  it('leaves duplicate list-mode answers blank instead of writing repeats', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        provider: provider(async () => {
          calls++;
          return 'value'; // the model repeats itself despite the exclusion list
        }),
      }),
    );
    expect(result.generated).toBe(1);
    expect(cells).toEqual(['value', null, null]);
    expect(calls).toBe(7); // 1 write + 3 bounded attempts for each blank row
    expect(result.notes.join(' ')).toContain('blank');
  });

  it('raises temperature on list-mode duplicate retries until a fresh value appears', async () => {
    existingValues = ['value'];
    cells = [null];
    const seen: { temperature?: number; topP?: number }[] = [];
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        provider: provider(async (req) => {
          seen.push({ temperature: req.temperature, topP: req.topP });
          return seen.length === 1 ? 'value' : 'fresh';
        }),
      }),
    );
    expect(result.generated).toBe(1);
    expect(cells).toEqual(['fresh']);
    expect(seen).toEqual([
      { temperature: undefined, topP: undefined },
      { temperature: 0.7, topP: 0.95 },
    ]);
  });

  it('stops asking after consecutive rows yield no fresh value', async () => {
    cells = [null, null, null, null, null, null];
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        provider: provider(async () => {
          calls++;
          return 'value';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['value', null, null, null, null, null]);
    // Row 1 writes; unmetered models give four blank rows 3 attempts each;
    // row 6 is never asked.
    expect(calls).toBe(13);
    expect(result.notes.join(' ')).toContain('distinct');
  });

  it('salvages a count-headed plain list instead of writing the count (the "10"/"190" bug)', async () => {
    const result = await generateColumn(
      options({
        template: 'names of cities',
        batchSize: 10,
        provider: provider(async () => '10\nTokyo\nParis\nLondon'),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['Tokyo', 'Paris', 'London']);
    expect(result.notes).toEqual([]);
  });

  it('never writes a bare count from single list-mode responses (the "4" bug)', async () => {
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 1,
        provider: provider(async () => '4\nPug\nBeagle\nCorgi'),
      }),
    );
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['Pug', 'Beagle', 'Corgi']);
  });

  it('consumes only as many batch values as there are rows', async () => {
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 10,
        provider: provider(async () => '["a","b","c","d","e"]'),
      }),
    );
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['a', 'b', 'c']);
  });

  it('strips enumeration from a list-mode single response', async () => {
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 1,
        provider: provider(async () => '1. Labrador\n2. Poodle\n3. Pug'),
      }),
    );
    expect(result.generated).toBe(3);
    // Each row takes the first entry it hasn't used yet.
    expect(cells).toEqual(['Labrador', 'Poodle', 'Pug']);
  });

  it('sends a values schema with list batches and a value schema with singles', async () => {
    const schemas: (Record<string, unknown> | undefined)[] = [];
    await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 2,
        provider: provider(async (req) => {
          schemas.push(req.responseSchema);
          return schemas.length === 1 ? '{"values":["a","b"]}' : '{"value":"c"}';
        }),
      }),
    );
    expect(cells).toEqual(['a', 'b', 'c']);
    expect(schemas).toEqual([batchValuesSchema(2), SINGLE_VALUE_SCHEMA]);
  });

  it('sends the echo schema for row-transform batches but none for singles', async () => {
    inputs = { A: ['x', 'y', 'z'] };
    const schemas: (Record<string, unknown> | undefined)[] = [];
    await generateColumn(
      options({
        template: 'Number {{A}}',
        batchSize: 3,
        provider: provider(async (req) => {
          schemas.push(req.responseSchema);
          return '{"values":["1","2","3"]}';
        }),
      }),
    );
    expect(schemas).toEqual([echoBatchSchema(3, ['A'])]);

    cells = [null, null, null];
    schemas.length = 0;
    await generateColumn(
      options({
        template: 'Echo {{A}}',
        batchSize: 1,
        provider: provider(async (req) => {
          schemas.push(req.responseSchema);
          return 'ok';
        }),
      }),
    );
    expect(schemas).toEqual([undefined, undefined, undefined]);
  });

  it('matches batch outputs to rows by echoed input, not position', async () => {
    inputs = { A: ['Rome', 'Paris', 'Cairo'] };
    const result = await generateColumn(
      options({
        template: 'A famous monument in {{A}}',
        batchSize: 3,
        provider: provider(async (req) =>
          req.prompt.includes('# Rows')
            ? // The model answers out of order and skips Paris entirely.
              '{"values":[{"A":"Cairo","output":"Pyramids"},{"A":"Rome","output":"Colosseum"}]}'
            : 'Eiffel Tower',
        ),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['Colosseum', 'Eiffel Tower', 'Pyramids']);
    expect(result.notes.join(' ')).toContain('1 of 3');
  });

  it('rejects a batch that parrots the inputs back one row late (echo drift)', async () => {
    inputs = { A: ['Rome', 'Sao Paulo', 'Tehran'] };
    let batchCalls = 0;
    const result = await generateColumn(
      options({
        template: 'A famous monument in {{A}}',
        batchSize: 3,
        provider: provider(async (req) => {
          if (req.prompt.includes('# Rows')) {
            batchCalls++;
            // The screenshot failure: plain array echoing the previous row's
            // input instead of answering — positionally shaped, content junk.
            return '["Colosseum", "rome", "sao paulo"]';
          }
          return 'a real monument';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(batchCalls).toBe(1);
    // Nothing misassigned: every row was retried individually instead.
    expect(cells).toEqual(['a real monument', 'a real monument', 'a real monument']);
  });

  it('never regenerates validated cells', async () => {
    cells = [null, 'approved', null];
    validatedIds = [1];
    let calls = 0;
    const result = await generateColumn(
      options({ provider: provider(async () => `v${++calls}`) }),
    );
    expect(result.generated).toBe(2);
    expect(cells[1]).toBe('approved');
  });

  it('counts empty responses in the notes instead of looping on them', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({
        provider: provider(async () => {
          calls++;
          return '   '; // blank output: stays null, must not be re-requested
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(0);
    expect(calls).toBe(3); // one per row, no retry loop within the run
    expect(result.notes.join(' ')).toContain('empty response');
  });

  it('stops after three consecutive failures', async () => {
    const result = await generateColumn(
      options({
        provider: provider(async () => {
          throw new Error('model exploded');
        }),
      }),
    );
    expect(result.reason).toBe('too-many-failures');
    expect(result.generated).toBe(0);
    expect(result.notes.length).toBe(3);
  });

  it('reports failure when the only batch fails, not a 0-cell success', async () => {
    const result = await generateColumn(
      options({
        batchSize: 10, // all 3 rows in one batch → one failure ends the run
        provider: provider(async () => {
          throw new Error('boom');
        }),
      }),
    );
    expect(result.reason).toBe('too-many-failures');
  });

  it('recovers the failure counter after a success', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({
        provider: provider(async () => {
          calls++;
          // Fail on every second request: never 3 consecutive failures.
          if (calls % 2 === 1) throw new Error('flaky');
          return 'ok';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBeGreaterThan(0);
  });

  it('cancels cleanly when shouldStop flips', async () => {
    let served = 0;
    let stop = false;
    const result = await generateColumn(
      options({
        shouldStop: () => stop,
        provider: provider(async () => {
          served++;
          if (served === 2) stop = true;
          return `v${served}`;
        }),
      }),
    );
    expect(result.reason).toBe('cancelled');
    expect(result.generated).toBe(2);
  });

  it('falls back to single rows when a row-transform batch cannot be parsed', async () => {
    inputs = { A: ['a', 'b', 'c'] };
    const prompts: string[] = [];
    const result = await generateColumn(
      options({
        template: 'Use {{A}}',
        batchSize: 3,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          // First (batch) request returns prose; singles then succeed.
          return prompts.length === 1 ? 'sorry, no JSON here' : 'single';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(result.notes.join(' ')).toContain('3 of 3 rows were requested one at a time');
    expect(result.notes.join(' ')).toContain("didn't clearly match them");
    expect(cells).toEqual(['single', 'single', 'single']);
  });

  it('re-asks only the unmatched rows when a combined reply partially drifts', async () => {
    inputs = { A: ['row one text here', 'row two text here', 'row three text here'] };
    const prompts: string[] = [];
    const result = await generateColumn(
      options({
        template: 'Use {{A}}',
        batchSize: 3,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          if (prompts.length === 1) {
            return JSON.stringify({
              values: [
                { A: 'row one text here', output: 'one' },
                { A: 'row three text here', output: 'three' },
                { A: 'something else entirely', output: 'bogus' },
              ],
            });
          }
          return 'two';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['one', 'two', 'three']);
    expect(prompts.length).toBe(2);
    expect(result.notes.join(' ')).toContain('1 of 3 rows were requested one at a time');
    expect(result.notes.join(' ')).not.toContain('bogus');
  });

  it('falls back to single rows when an unmetered model rejects a batch (context overflow)', async () => {
    inputs = { A: ['a', 'b', 'c'] };
    const prompts: string[] = [];
    const result = await generateColumn(
      options({
        template: 'Use {{A}}',
        batchSize: 3,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          if (prompts.length === 1) throw new Error('context window exceeded');
          return 'single';
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['single', 'single', 'single']);
    expect(result.notes.join(' ')).toContain('A combined request for 3 rows failed');
    expect(result.notes.join(' ')).toContain('requested one at a time');
    expect(result.notes.join(' ')).toContain('context window exceeded');
  });

  it('falls back to single rows when an unmetered list batch errors', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 3,
        provider: provider(async () => {
          calls++;
          if (calls === 1) throw new Error('context window exceeded');
          return `breed ${calls}`;
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['breed 2', 'breed 3', 'breed 4']);
    expect(result.notes.join(' ')).toContain('A combined request for 3 values failed');
    expect(result.notes.join(' ')).toContain('requested one at a time');
  });

  it('falls back to single rows when a list batch holds no usable values', async () => {
    const prompts: string[] = [];
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 3,
        provider: provider(async (req) => {
          prompts.push(req.prompt);
          calls++;
          return calls === 1 ? 'sorry, no JSON here' : `breed ${calls}`;
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(result.notes.join(' ')).toContain('returned nothing usable');
    expect(result.notes.join(' ')).toContain('requested one at a time');
    expect(cells).toEqual(['breed 2', 'breed 3', 'breed 4']);
  });

  it('passes a scaled maxTokens for batch requests', async () => {
    const seen: (number | undefined)[] = [];
    await generateColumn(
      options({
        batchSize: 3,
        provider: provider(async (req) => {
          seen.push(req.maxTokens);
          return JSON.stringify(['a', 'b', 'c']);
        }),
      }),
    );
    expect(seen).toEqual([batchMaxTokens(3)]);
  });

  it('retries transient server errors with backoff on metered runs', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const run = generateColumn(
      options({
        provider: provider(async () => {
          calls++;
          if (calls <= 2) throw new OpenRouterRequestError(502, 'bad gateway');
          return `recovered ${calls}`;
        }, 'openrouter'),
      }),
    );
    await vi.runAllTimersAsync();
    const result = await run;
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(calls).toBe(5); // 2 failures + 3 successes, run not aborted
  });

  it('stops immediately with an actionable message when the selected model is provider-restricted', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({
        provider: provider(async () => {
          calls++;
          throw new OpenRouterProviderError('x/y:free', ['venice'], ['openai']);
        }, 'openrouter'),
      }),
    );
    // Fatal on the FIRST 404 — no three-strike death spiral against the budget.
    expect(result.reason).toBe('provider-unavailable');
    expect(result.generated).toBe(0);
    expect(calls).toBe(1);
    expect(result.notes.length).toBe(1);
    expect(result.notes[0]).toContain('Allowed Providers');
  });

  it('stops immediately with the privacy-settings fix when OpenRouter blocks free models by data policy', async () => {
    let calls = 0;
    const result = await generateColumn(
      options({
        provider: provider(async () => {
          calls++;
          throw new OpenRouterDataPolicyError(
            'x/y:free',
            'No endpoints found matching your data policy (Free model training)',
          );
        }, 'openrouter'),
      }),
    );
    expect(result.reason).toBe('provider-unavailable');
    expect(result.generated).toBe(0);
    expect(calls).toBe(1);
    expect(result.notes[0]).toContain('openrouter.ai/settings/privacy');
  });

  it('cancels cleanly when the model boot is aborted (Stop during download)', async () => {
    const abort = new AbortController();
    let completed = 0;
    const result = await generateColumn(
      options({
        signal: abort.signal,
        provider: {
          kind: 'local',
          prepare: async (_onProgress, signal) => {
            await new Promise<void>((_, reject) => {
              signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              );
              abort.abort();
            });
          },
          complete: async () => {
            completed++;
            return 'x';
          },
        },
      }),
    );
    expect(result.reason).toBe('cancelled');
    expect(result.generated).toBe(0);
    expect(result.notes).toEqual([]);
    expect(completed).toBe(0);
  });

  it('does not retry non-transient statuses', async () => {
    vi.useFakeTimers();
    const run = generateColumn(
      options({
        provider: provider(async () => {
          throw new OpenRouterRequestError(401, 'bad key');
        }, 'openrouter'),
      }),
    );
    await vi.runAllTimersAsync();
    const result = await run;
    expect(result.reason).toBe('too-many-failures');
  });

  it('retries transient cloud endpoint 503s with backoff on unmetered runs and reports progress', async () => {
    vi.useFakeTimers();
    cells = [null];
    let calls = 0;
    const activities: string[] = [];
    const run = generateColumn(
      options({
        batchSize: 1,
        onProgress: (p) => {
          if (p.activity) activities.push(p.activity);
        },
        provider: provider(async () => {
          calls++;
          if (calls <= 2) {
            throw new CloudRequestError(
              503,
              'Google Gemini request failed (503): This model is currently experiencing high demand. The provider is temporarily busy — wait a moment, then click Generate again.',
              'transient',
            );
          }
          return 'recovered';
        }),
      }),
    );
    await vi.runAllTimersAsync();
    const result = await run;
    expect(result.reason).toBe('complete');
    expect(cells).toEqual(['recovered']);
    expect(calls).toBe(3); // 2 backoff retries (5s + 15s), then success
    expect(activities.join(' ')).toContain('request failed (503) — retrying in 5s');
    expect(activities.join(' ')).toContain('request failed (503) — retrying in 15s');
  });

  it('does not fall back to single-row requests after a batch transient outage exhausts retries', async () => {
    vi.useFakeTimers();
    inputs = { A: ['a', 'b', 'c'] };
    let calls = 0;
    const run = generateColumn(
      options({
        template: 'Use {{A}}',
        batchSize: 3,
        provider: provider(async () => {
          calls++;
          throw new CloudRequestError(
            503,
            'Google Gemini request failed (503): This model is currently experiencing high demand. The provider is temporarily busy — wait a moment, then click Generate again.',
            'transient',
          );
        }),
      }),
    );
    await vi.runAllTimersAsync();
    const result = await run;
    expect(result.reason).toBe('too-many-failures');
    expect(calls).toBe(3); // batch attempt + 2 backoff retries; no per-row repeat
    expect(result.notes.at(-1)).toContain('Rows 1–3 failed');
    expect(result.notes.at(-1)).toContain('temporarily busy');
    expect(result.notes.at(-1)).not.toContain('requested one at a time');
  });

  it('does not retry a cloud invalid-key 400 (auth) as if it were a schema rejection', async () => {
    cells = [null];
    let calls = 0;
    const result = await generateColumn(
      options({
        provider: provider(async () => {
          calls++;
          throw new CloudRequestError(
            400,
            'Google Gemini request failed (400): Please pass a valid API key. Check that your Google Gemini API key is valid.',
            'auth',
          );
        }),
      }),
    );
    expect(result.reason).toBe('too-many-failures');
    expect(calls).toBe(1);
    expect(result.notes.at(-1)).toContain('Row 1 failed');
    expect(result.notes.at(-1)).toContain('valid API key');
  });

  it('does not fall back to per-row requests when a cloud batch hits an auth error', async () => {
    inputs = { A: ['a', 'b', 'c'] };
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'Use {{A}}',
        batchSize: 3,
        provider: provider(async () => {
          calls++;
          throw new CloudRequestError(
            400,
            'Google Gemini request failed (400): Please pass a valid API key. Check that your Google Gemini API key is valid.',
            'auth',
          );
        }),
      }),
    );
    expect(result.reason).toBe('too-many-failures');
    expect(calls).toBe(1);
    expect(result.notes.at(-1)).toContain('Rows 1–3 failed');
    expect(result.notes.join(' ')).not.toContain('requested one at a time');
  });

  it('blames the single fallback row, not the whole batch, when fallback fails', async () => {
    inputs = { A: ['a', 'b', 'c'] };
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'Use {{A}}',
        batchSize: 3,
        provider: provider(async () => {
          calls++;
          throw new Error(calls === 1 ? 'context window exceeded' : 'single row broke');
        }),
      }),
    );
    expect(result.reason).toBe('too-many-failures');
    expect(calls).toBe(2); // batch, then the first single fallback
    expect(result.notes.at(-1)).toBe('Row 1 failed: single row broke');
    expect(result.notes.join(' ')).toContain('A combined request for 3 rows failed');
  });

  it('blames the actual list-mode fallback row when its single request fails', async () => {
    cells = [null, null, null];
    let calls = 0;
    const result = await generateColumn(
      options({
        template: 'names of dog breeds',
        batchSize: 3,
        provider: provider(async () => {
          calls++;
          if (calls === 1) return '["Labrador","Pug"]'; // first two fresh, third falls back
          throw new Error('third value request broke');
        }),
      }),
    );
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(2);
    expect(result.partial).toBe(true);
    expect(cells).toEqual(['Labrador', 'Pug', null]);
    expect(result.notes.at(-1)).toBe('Row 3 failed: third value request broke');
  });

  it('treats an aborted request as a clean stop, not a failure', async () => {
    const abort = new AbortController();
    const result = await generateColumn(
      options({
        signal: abort.signal,
        provider: provider(async () => {
          abort.abort();
          throw new DOMException('aborted', 'AbortError');
        }),
      }),
    );
    expect(result.reason).toBe('cancelled'); // stopped without generated work
    expect(result.notes).toEqual([]);
  });
});
