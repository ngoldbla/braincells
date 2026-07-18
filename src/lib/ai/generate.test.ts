import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenRouterProviderError, OpenRouterRequestError } from '../openrouter/client';
import { batchMaxTokens, type GenerateOptions, generateColumn } from './generate';
import type { CompletionProvider, CompletionRequest } from './provider';

// The generator's engine access is narrow; mock it with an in-memory sheet.
vi.mock('../duckdb/engine', () => {
  return {
    getValidatedRowIds: vi.fn(async () => validatedIds),
    getRowsByIds: vi.fn(async () => ({ rowIds: [], rows: [] })),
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
    const result = await generateColumn(options({}));
    expect(result.reason).toBe('complete');
    expect(result.generated).toBe(3);
    expect(cells).toEqual(['value', 'value', 'value']);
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
    const result = await generateColumn(options({ template: 'Invent a color name' }));
    expect(result.generated).toBe(3);
    expect(result.notes).toEqual([]);
  });

  it('never regenerates validated cells', async () => {
    cells = [null, 'approved', null];
    validatedIds = [1];
    const result = await generateColumn(options({}));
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
          return 'v';
        }),
      }),
    );
    expect(result.reason).toBe('cancelled');
    expect(result.generated).toBe(2);
  });

  it('falls back to single rows when a batch response cannot be parsed', async () => {
    const prompts: string[] = [];
    const result = await generateColumn(
      options({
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
    expect(result.notes.join(' ')).toContain('fell back to single rows');
    expect(cells).toEqual(['single', 'single', 'single']);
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
          return 'recovered';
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
    expect(result.reason).toBe('complete'); // stopped without generated work
    expect(result.notes).toEqual([]);
  });
});
