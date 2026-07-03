/**
 * The budget-aware AI column generator (PRD R11): fills a column by applying
 * a prompt template to each row through a completion provider, packing rows
 * into batched requests. OpenRouter runs are throttled to the free tier's
 * requests-per-minute cap, back off on 429s, and stop cleanly when the daily
 * budget runs out; on-device runs have no meter to respect.
 *
 * Resumability is structural: results are written to DuckDB per batch, and a
 * run (re)generates only cells that are still empty — so an interrupted run
 * continues from where it stopped.
 */
import {
  getRowCount,
  getRows,
  getRowsByIds,
  getValidatedRowIds,
  updateColumnCells,
} from '../duckdb/engine';
import { OpenRouterRequestError } from '../openrouter/client';
import {
  buildBatchPrompt,
  buildSinglePrompt,
  type FewShotExample,
  parseBatchResponse,
  SYSTEM_PROMPT,
} from './batch';
import { getBudget, recordAttempt, remaining } from './budget';
import type { CompletionProvider } from './provider';
import { extractRefs } from './template';

/** OpenRouter's free tier allows ~20 requests/minute; stay just under it. */
const MIN_REQUEST_INTERVAL_MS = 3100;
/** Backoff delays after consecutive 429s; give up on the batch afterwards. */
const RATE_LIMIT_BACKOFF_MS = [5_000, 15_000, 45_000];
/** Abort the run after this many consecutive failed requests. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** Rows fetched from DuckDB per scan while looking for empty cells. */
const SCAN_PAGE_SIZE = 200;
/** Validated cells included as few-shot examples per prompt (PRD R13). */
const FEW_SHOT_LIMIT = 5;

export interface GenerateOptions {
  sheetId: string;
  /** Target column; must already exist. */
  column: string;
  /** Prompt template with {{column}} references. */
  template: string;
  /** Where completions run: OpenRouter (metered) or on-device (not). */
  provider: CompletionProvider;
  /** Rows per request (PRD R11b). 1 disables batching. */
  batchSize: number;
  /** Regenerate cells that already have values. */
  overwrite: boolean;
  /** Polled between requests; return true to stop cleanly. */
  shouldStop: () => boolean;
  onProgress: (progress: GenerateProgress) => void;
}

export interface GenerateProgress {
  /** Cells written so far in this run. */
  generated: number;
  /** Cells this run still intends to fill (best-known estimate). */
  target: number;
  /** Today's request budget after the latest request; null for unmetered
   * (on-device) runs. */
  budgetUsed: number | null;
  budgetLimit: number | null;
  /** Human-readable current activity, e.g. "waiting out a rate limit". */
  activity: string;
}

export type StopReason =
  | 'complete'
  | 'cancelled'
  | 'budget-exhausted'
  | 'too-many-failures';

export interface GenerateResult {
  reason: StopReason;
  generated: number;
  /** Non-fatal problems worth surfacing (e.g. batches that fell back). */
  notes: string[];
  /** The column was promoted to VARCHAR while writing results. */
  promoted: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PendingRow {
  rowId: number;
  values: Record<string, string | number | boolean | null>;
}

/**
 * Scan the sheet for rows whose target cell needs generating. Validated
 * cells are never regenerated — they are the user's ground truth.
 */
async function collectPendingRows(
  opts: GenerateOptions,
  validated: Set<number>,
): Promise<PendingRow[]> {
  const refs = extractRefs(opts.template).filter((r) => r !== opts.column);
  const columnNames = [opts.column, ...refs];
  const total = await getRowCount(opts.sheetId);
  const pending: PendingRow[] = [];
  for (let offset = 0; offset < total; offset += SCAN_PAGE_SIZE) {
    const page = await getRows(opts.sheetId, columnNames, offset, SCAN_PAGE_SIZE);
    for (let i = 0; i < page.rowIds.length; i++) {
      const rowId = page.rowIds[i];
      const row = page.rows[i];
      if (rowId === undefined || row === undefined) continue;
      if (validated.has(rowId)) continue;
      const current = row[0];
      if (!opts.overwrite && current !== null && current !== '') continue;
      const values: PendingRow['values'] = {};
      refs.forEach((ref, j) => {
        values[ref] = row[j + 1] ?? null;
      });
      pending.push({ rowId, values });
    }
  }
  return pending;
}

/**
 * Load up to FEW_SHOT_LIMIT validated cells as few-shot examples: the row's
 * referenced input values plus the approved output.
 */
async function collectExamples(
  opts: GenerateOptions,
  validatedIds: number[],
): Promise<FewShotExample[]> {
  if (!validatedIds.length) return [];
  const refs = extractRefs(opts.template).filter((r) => r !== opts.column);
  const page = await getRowsByIds(
    opts.sheetId,
    [opts.column, ...refs],
    validatedIds.slice(0, FEW_SHOT_LIMIT),
  );
  const examples: FewShotExample[] = [];
  for (let i = 0; i < page.rowIds.length; i++) {
    const row = page.rows[i];
    const output = row?.[0];
    if (output === null || output === undefined || output === '') continue;
    const values: FewShotExample['values'] = {};
    refs.forEach((ref, j) => {
      values[ref] = row?.[j + 1] ?? null;
    });
    examples.push({ values, output: String(output) });
  }
  return examples;
}

/**
 * One request through the provider — throttled, budget-accounted, and
 * 429-retried when the provider is metered (OpenRouter); straight through
 * when it runs on-device. Returns the response text, or null if the run
 * should stop (budget/cancel/persistent rate limit).
 */
async function requestWithBudget(
  opts: GenerateOptions,
  prompt: string,
  state: { lastRequestAt: number },
  report: (activity: string) => void,
): Promise<string | null> {
  const metered = opts.provider.kind === 'openrouter';
  for (let attempt = 0; ; attempt++) {
    if (opts.shouldStop()) return null;
    if (metered) {
      if (remaining(getBudget()) <= 0) return null;
      const wait = state.lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      if (opts.shouldStop()) return null;
      state.lastRequestAt = Date.now();
      recordAttempt();
    }
    try {
      return await opts.provider.complete({ system: SYSTEM_PROMPT, prompt });
    } catch (err) {
      if (metered && err instanceof OpenRouterRequestError && err.status === 429) {
        const backoff = RATE_LIMIT_BACKOFF_MS[attempt];
        if (backoff === undefined) throw err;
        report(`rate limited — waiting ${Math.round(backoff / 1000)}s`);
        await sleep(backoff);
        continue;
      }
      throw err;
    }
  }
}

/** Fill the target column. Writes results per batch; safe to re-run anytime. */
export async function generateColumn(opts: GenerateOptions): Promise<GenerateResult> {
  const validatedIds = await getValidatedRowIds(opts.sheetId, opts.column);
  const pending = await collectPendingRows(opts, new Set(validatedIds));
  const examples = await collectExamples(opts, validatedIds);
  const notes: string[] = [];
  let generated = 0;
  let promoted = false;
  let consecutiveFailures = 0;
  const state = { lastRequestAt: 0 };
  const batchSize = Math.max(1, Math.floor(opts.batchSize));
  const metered = opts.provider.kind === 'openrouter';

  const report = (activity: string) => {
    const budget = metered ? getBudget() : null;
    opts.onProgress({
      generated,
      target: pending.length,
      budgetUsed: budget ? budget.used : null,
      budgetLimit: budget ? budget.limit : null,
      activity,
    });
  };
  report(pending.length ? 'starting' : 'nothing to generate');
  if (pending.length) {
    // On-device models pay a one-time download/compile here; surface it.
    await opts.provider.prepare(report);
  }

  const writeResults = async (rows: PendingRow[], texts: string[]) => {
    const updates = rows.map((row, i) => ({
      rowId: row.rowId,
      value: texts[i]?.trim() || null,
    }));
    const { promotedColumn } = await updateColumnCells(
      opts.sheetId,
      opts.column,
      updates,
    );
    if (promotedColumn) promoted = true;
    generated += updates.filter((u) => u.value !== null).length;
  };

  for (let start = 0; start < pending.length; start += batchSize) {
    if (opts.shouldStop()) return { reason: 'cancelled', generated, notes, promoted };
    if (metered && remaining(getBudget()) <= 0) {
      return { reason: 'budget-exhausted', generated, notes, promoted };
    }
    const batch = pending.slice(start, start + batchSize);
    report(`generating rows ${start + 1}–${start + batch.length} of ${pending.length}`);

    try {
      if (batch.length === 1) {
        const row = batch[0];
        if (!row) continue;
        const text = await requestWithBudget(
          opts,
          buildSinglePrompt(opts.template, row.values, examples),
          state,
          report,
        );
        if (text === null) break;
        await writeResults(batch, [text]);
      } else {
        const text = await requestWithBudget(
          opts,
          buildBatchPrompt(
            opts.template,
            batch.map((r) => r.values),
            examples,
          ),
          state,
          report,
        );
        if (text === null) break;
        try {
          await writeResults(batch, parseBatchResponse(text, batch.length));
        } catch (parseErr) {
          // The model couldn't hold the array format: retry this batch one
          // row at a time (costlier but always parseable).
          notes.push(
            `Batch of ${batch.length} fell back to single rows: ${
              parseErr instanceof Error ? parseErr.message : String(parseErr)
            }`,
          );
          for (const row of batch) {
            if (opts.shouldStop() || (metered && remaining(getBudget()) <= 0)) break;
            const single = await requestWithBudget(
              opts,
              buildSinglePrompt(opts.template, row.values, examples),
              state,
              report,
            );
            if (single === null) break;
            await writeResults([row], [single]);
          }
        }
      }
      consecutiveFailures = 0;
    } catch (err) {
      consecutiveFailures++;
      notes.push(
        `Rows ${start + 1}–${start + batch.length} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        return { reason: 'too-many-failures', generated, notes, promoted };
      }
    }
    report('writing results');
  }

  if (opts.shouldStop()) return { reason: 'cancelled', generated, notes, promoted };
  if (metered && remaining(getBudget()) <= 0 && generated < pending.length) {
    return { reason: 'budget-exhausted', generated, notes, promoted };
  }
  return { reason: 'complete', generated, notes, promoted };
}
