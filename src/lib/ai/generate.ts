/**
 * The budget-aware AI column generator (PRD R11): fills a column by applying
 * a prompt template to each row through a completion provider, packing rows
 * into batched requests. OpenRouter runs are throttled to the free tier's
 * requests-per-minute cap, back off on 429s and transient server errors, and
 * stop cleanly when the daily budget runs out; on-device runs have no meter
 * to respect.
 *
 * Resumability is structural: results are written to DuckDB per batch, and a
 * run (re)generates only cells that are still empty — so an interrupted run
 * continues from where it stopped. The "still empty and not validated"
 * filter runs in SQL (getPendingRows), streamed with a row-key cursor, so a
 * 100k-row sheet is never materialized in JS memory.
 */
import {
  countPendingRows,
  getDistinctColumnValues,
  getPendingRows,
  getRowsByIds,
  getValidatedRowIds,
  updateColumnCells,
} from '../duckdb/engine';
import {
  OpenRouterDataPolicyError,
  OpenRouterProviderError,
  OpenRouterRequestError,
} from '../openrouter/client';
import {
  batchValuesSchema,
  buildBatchPrompt,
  buildListBatchPrompt,
  buildListSinglePrompt,
  buildSinglePrompt,
  echoBatchSchema,
  extractListValue,
  type FewShotExample,
  MAX_USED_VALUES,
  parseEchoBatchResponse,
  parseListResponse,
  SINGLE_VALUE_SCHEMA,
  SYSTEM_PROMPT,
} from './batch';
import { getBudget, recordAttempt, remaining } from './budget';
import { CloudRequestError } from './cloudEndpoint';
import { EndpointRequestError } from './endpoint';
import { isAbortError } from './local';
import type { CompletionProvider } from './provider';
import { extractRefs } from './template';

/** OpenRouter's free tier allows ~20 requests/minute; stay just under it. */
const MIN_REQUEST_INTERVAL_MS = 3100;
/** Backoff delays after consecutive retryable failures; then give up. */
const RETRY_BACKOFF_MS = [5_000, 15_000, 45_000];
/** Shorter backoff for unmetered cloud/local endpoints: enough to ride out a
 * transient "high demand" 503 or burst limit without stalling for minutes. */
const UNMETERED_RETRY_BACKOFF_MS = [5_000, 15_000];
/** Abort the run after this many consecutive failed requests. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** Validated cells included as few-shot examples per prompt (PRD R13). */
const FEW_SHOT_LIMIT = 5;
/** Extra attempts when a list-mode value duplicates an already-used one.
 * Retries raise the sampling temperature: at temperature 0 the same prompt
 * deterministically reproduces the duplicate (verified on Qwen 0.5B). */
const LIST_DUP_RETRIES = 2;
/** Sampling temperatures for list-single attempts (attempt 0 is the model's
 * deterministic default). Higher values shake a weak model off its top pick. */
const LIST_RETRY_TEMPERATURES = [0.7, 1.0];
/** Consecutive rows with no fresh value before the run stops asking: the
 * model has run out of distinct answers, and every further request would be
 * wasted budget. Unmetered models get one extra row's worth of tries. */
const LIST_EXHAUSTED_STREAK = 3;
/** Cancel any single request that hasn't answered after this long. */
const REQUEST_TIMEOUT_MS = 120_000;
/**
 * Response-token budget for batched requests: enough for every row's answer
 * plus JSON overhead. A flat cap (the old 2048) guaranteed truncation for
 * large batches — the batch failed to parse and fell back to N single
 * requests, making batching cost MORE budget than not batching.
 */
export function batchMaxTokens(rows: number): number {
  return Math.min(8_000, 512 + 400 * rows);
}

/** Statuses worth retrying: rate limit and transient server-side failures. */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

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
  /** Aborts the in-flight request too, so Stop doesn't wait on a hung call. */
  signal?: AbortSignal;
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
  | 'too-many-failures'
  /** The selected model is unreachable on this account (provider allow-list);
   * retrying won't help, so stop at once with an actionable message. */
  | 'provider-unavailable';

export interface GenerateResult {
  reason: StopReason;
  generated: number;
  /** Non-fatal problems worth surfacing (e.g. batches that fell back). */
  notes: string[];
  /** The column was promoted to VARCHAR while writing results. */
  promoted: boolean;
  /** Some pending rows were left blank (empty responses or list exhaustion). */
  partial: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PendingRow {
  rowId: number;
  values: Record<string, string | number | boolean | null>;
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

/** The user's Stop plus a per-request timeout, combined for fetch. */
function requestSignal(user: AbortSignal | undefined): AbortSignal | undefined {
  const timeout =
    typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      : undefined;
  const signals = [user, timeout].filter((s): s is AbortSignal => s !== undefined);
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  return typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0];
}

function errorStatus(err: unknown): number | null {
  if (
    err instanceof OpenRouterRequestError ||
    err instanceof CloudRequestError ||
    err instanceof EndpointRequestError
  ) {
    return err.status;
  }
  return null;
}

/** Failures worth a backoff-and-retry rather than a strike against the run. */
function isTransient(err: unknown): boolean {
  const status = errorStatus(err);
  if (status !== null) return RETRYABLE_STATUSES.has(status);
  // Network failure (fetch rejects with TypeError) or the per-request timeout.
  if (err instanceof TypeError) return true;
  return err instanceof DOMException && err.name === 'TimeoutError';
}

/**
 * Failures that asking rows one at a time cannot fix: an outage/rate limit
 * already exhausted its retries, and a bad key or forbidden request would be
 * repeated identically for every row. Other batch errors (context overflow,
 * schema rejection) still fall back to per-row requests.
 */
function shouldSkipSingleFallback(err: unknown): boolean {
  if (isTransient(err)) return true;
  if (err instanceof CloudRequestError && err.reason === 'auth') return true;
  const status = errorStatus(err);
  return status === 401 || status === 403;
}

/**
 * One request through the provider — throttled, budget-accounted, and
 * retried with backoff on rate limits and transient failures when the
 * provider is metered (OpenRouter); straight through when it runs
 * on-device. Returns the response text, or null if the run should stop
 * (budget/cancel/persistent failure).
 */
async function requestWithBudget(
  opts: GenerateOptions,
  prompt: string,
  maxTokens: number | undefined,
  state: { lastRequestAt: number },
  report: (activity: string) => void,
  responseSchema?: Record<string, unknown>,
  sampling?: { temperature?: number; topP?: number },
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
      await recordAttempt();
    }
    try {
      return await opts.provider.complete({
        system: SYSTEM_PROMPT,
        prompt,
        maxTokens,
        temperature: sampling?.temperature,
        topP: sampling?.topP,
        responseSchema,
        signal: requestSignal(opts.signal),
      });
    } catch (err) {
      // The user's Stop aborts the in-flight request; that's a clean stop,
      // not a failure.
      if (opts.signal?.aborted || opts.shouldStop()) return null;
      // Transient failures back off and retry on every provider: OpenRouter's
      // rate limits/5xx, a free cloud endpoint's 503 "high demand" or burst
      // limit, and a local server restarting. A persistent failure then
      // surfaces to the run (on-device WebLLM keeps its own single attempt).
      if (isTransient(err)) {
        const schedule = metered ? RETRY_BACKOFF_MS : UNMETERED_RETRY_BACKOFF_MS;
        const backoff = schedule[attempt];
        if (backoff === undefined) throw err;
        const status = errorStatus(err);
        report(
          status === 429
            ? `rate limited — waiting ${Math.round(backoff / 1000)}s`
            : `request failed${status ? ` (${status})` : ''} — retrying in ${Math.round(backoff / 1000)}s`,
        );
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
  const refs = extractRefs(opts.template).filter((r) => r !== opts.column);
  // Rows where every referenced input is blank are excluded up front: the
  // model has nothing to answer from and would hallucinate a value.
  const pendingFilter = {
    overwrite: opts.overwrite,
    excludeRowIds: validatedIds,
    requireInputIn: refs,
  };
  const target = await countPendingRows(opts.sheetId, opts.column, pendingFilter);
  const examples = await collectExamples(opts, validatedIds);
  // A template with no {{refs}} is a request to *enumerate* — "names of dog
  // breeds" means one distinct value per row, not the same full list in every
  // cell. List mode prompts for N distinct values and carries the values
  // generated so far as a "do not repeat" set.
  const listMode = refs.length === 0;
  const usedValues: string[] = [];
  const usedKeys = new Set<string>();
  const rememberUsed = (value: string): boolean => {
    const key = value.trim().toLowerCase();
    if (!key) return false;
    if (usedKeys.has(key)) return true;
    usedKeys.add(key);
    usedValues.push(value);
    return false;
  };
  if (listMode) {
    // Values already in the column must not repeat. When overwriting, only
    // validated cells survive the run — everything else is about to be
    // replaced, so excluding it would be wrong.
    const seed = opts.overwrite
      ? examples.map((ex) => ex.output)
      : await getDistinctColumnValues(opts.sheetId, opts.column, MAX_USED_VALUES);
    for (const value of seed) rememberUsed(value);
  }
  const notes: string[] = [];
  if (refs.length) {
    const withBlankInputs =
      (await countPendingRows(opts.sheetId, opts.column, {
        ...pendingFilter,
        requireInputIn: [],
      })) - target;
    if (withBlankInputs > 0) {
      notes.push(
        `${withBlankInputs} row${withBlankInputs === 1 ? '' : 's'} skipped — ${
          refs.length === 1 ? `column ${refs[0]} is` : `the referenced columns are`
        } empty there.`,
      );
    }
  }
  let generated = 0;
  let processed = 0;
  let emptyOutputs = 0;
  let promoted = false;
  let consecutiveFailures = 0;
  let exhaustedStreak = 0;
  let listExhausted = false;
  let cursor: number | null = null;
  const state = { lastRequestAt: 0 };
  const batchSize = Math.max(1, Math.floor(opts.batchSize));
  const metered = opts.provider.kind === 'openrouter';
  /** Once a run has finished, late boot progress from a cancelled download
   * must not resurrect its progress banner. */
  let finished = false;
  const report = (activity: string) => {
    if (finished) return;
    const budget = metered ? getBudget() : null;
    opts.onProgress({
      generated,
      target,
      budgetUsed: budget ? budget.used : null,
      budgetLimit: budget ? budget.limit : null,
      activity,
    });
  };

  const writeResults = async (rows: PendingRow[], texts: string[]) => {
    const updates = rows.map((row, i) => ({
      rowId: row.rowId,
      value: texts[i]?.trim() || null,
    }));
    if (listMode) {
      for (const u of updates) {
        if (u.value !== null) rememberUsed(u.value);
      }
    }
    const { promotedColumn } = await updateColumnCells(
      opts.sheetId,
      opts.column,
      updates,
    );
    if (promotedColumn) promoted = true;
    generated += updates.filter((u) => u.value !== null).length;
    emptyOutputs += updates.filter((u) => u.value === null).length;
  };

  const finish = (reason: StopReason): GenerateResult => {
    finished = true;
    if (listExhausted) {
      notes.push(
        'The model stopped producing new distinct values; remaining rows were left blank. Rerun later or try a stronger model.',
      );
    }
    if (emptyOutputs > 0) {
      notes.push(
        `${emptyOutputs} row${emptyOutputs === 1 ? '' : 's'} got an empty response and stayed blank; Generate again retries them.`,
      );
    }
    return { reason, generated, notes, promoted, partial: generated < target };
  };

  report(target ? 'starting' : 'nothing to generate');
  if (target) {
    // On-device models pay a one-time download/compile here; surface it and
    // let Stop abort the wait (the download may keep warming the cache).
    try {
      await opts.provider.prepare(report, opts.signal);
    } catch (err) {
      if (opts.signal?.aborted || opts.shouldStop() || isAbortError(err)) {
        return finish('cancelled');
      }
      throw err;
    }
    if (opts.shouldStop()) return finish('cancelled');
  }

  /**
   * One list-mode value the sheet doesn't have yet. A duplicate answer gets
   * a bounded number of retries with an explicit "that one is used" nudge
   * and a higher sampling temperature — at temperature 0 an unchanged prompt
   * just reproduces the duplicate. Returns '' when the model can't produce a
   * fresh value (the row stays blank), null when the run should stop.
   */
  const requestListValue = async (): Promise<string | null> => {
    let rejected: string | undefined;
    for (let attempt = 0; attempt <= LIST_DUP_RETRIES; attempt++) {
      const retryTemperature = LIST_RETRY_TEMPERATURES[attempt - 1];
      const text = await requestWithBudget(
        opts,
        buildListSinglePrompt(opts.template, usedValues, rejected),
        undefined,
        state,
        report,
        SINGLE_VALUE_SCHEMA,
        retryTemperature === undefined
          ? undefined
          : { temperature: retryTemperature, topP: 0.95 },
      );
      if (text === null) return null;
      const fresh = extractListValue(text, usedKeys);
      if (fresh) return fresh;
      const any = extractListValue(text);
      if (!any) return ''; // empty response — nothing to retry against
      rejected = any;
    }
    return '';
  };

  /** Track whether list-mode rows are still yielding fresh values. */
  const exhaustionLimit = metered ? LIST_EXHAUSTED_STREAK : LIST_EXHAUSTED_STREAK + 1;
  const recordListOutcome = (value: string) => {
    if (value === '') {
      exhaustedStreak++;
      if (exhaustedStreak >= exhaustionLimit) listExhausted = true;
    } else {
      exhaustedStreak = 0;
    }
  };

  while (true) {
    if (opts.shouldStop()) return finish('cancelled');
    if (metered && remaining(getBudget()) <= 0) {
      return finish(processed >= target ? 'complete' : 'budget-exhausted');
    }
    // Stream the next chunk of still-empty rows; the cursor means a row that
    // produced an empty response isn't re-requested within this run.
    const page = await getPendingRows(opts.sheetId, opts.column, refs, {
      ...pendingFilter,
      afterRowKey: cursor,
      limit: batchSize,
    });
    if (!page.rowIds.length) break;
    cursor = page.rowIds[page.rowIds.length - 1] ?? cursor;
    const batch: PendingRow[] = page.rowIds.map((rowId, i) => {
      const values: PendingRow['values'] = {};
      refs.forEach((ref, j) => {
        const value = page.rows[i]?.[j];
        values[ref] = value === undefined ? null : value;
      });
      return { rowId, values };
    });
    report(`generating rows ${processed + 1}–${processed + batch.length} of ${target}`);
    /** Which row(s) the in-flight attempt actually covers, so a failure after
     * a batch-to-single fallback doesn't blame the whole original batch. */
    let failureScope =
      batch.length === 1
        ? `Row ${processed + 1}`
        : `Rows ${processed + 1}–${processed + batch.length}`;

    try {
      if (batch.length === 1 && listMode) {
        const row = batch[0];
        if (!row) continue;
        const value = await requestListValue();
        if (value === null) break;
        await writeResults(batch, [value]);
        recordListOutcome(value);
      } else if (batch.length === 1) {
        const row = batch[0];
        if (!row) continue;
        const text = await requestWithBudget(
          opts,
          buildSinglePrompt(opts.template, row.values, examples),
          undefined,
          state,
          report,
        );
        if (text === null) break;
        await writeResults(batch, [text]);
      } else if (listMode) {
        let text: string | null = null;
        let batchFailed = false;
        try {
          text = await requestWithBudget(
            opts,
            buildListBatchPrompt(opts.template, batch.length, usedValues),
            batchMaxTokens(batch.length),
            state,
            report,
            batchValuesSchema(batch.length),
          );
        } catch (err) {
          // Unmetered models may reject a big batch (e.g. the 4k context of
          // Qwen 0.5B); ask rows one at a time instead of failing the run.
          // A transient outage already backed off and retried inside
          // requestWithBudget, and an auth error won't improve per row.
          if (metered || shouldSkipSingleFallback(err)) throw err;
          batchFailed = true;
          notes.push(
            `A combined request for ${batch.length} values failed (${
              err instanceof Error ? err.message : String(err)
            }), so those values were requested one at a time.`,
          );
        }
        if (text === null && !batchFailed) break;
        // Whatever distinct values the response held fill the first rows;
        // rows it couldn't cover are asked for one at a time.
        const fresh = batchFailed
          ? []
          : parseListResponse(text ?? '', batch.length, usedKeys);
        if (fresh.length) {
          exhaustedStreak = 0;
          await writeResults(batch.slice(0, fresh.length), fresh);
        } else if (!batchFailed) {
          notes.push(
            `A combined request for ${batch.length} values returned nothing usable, so those values were requested one at a time.`,
          );
        }
        let stopRun = false;
        for (let i = fresh.length; i < batch.length; i++) {
          const row = batch[i];
          if (!row || listExhausted) break;
          if (opts.shouldStop() || (metered && remaining(getBudget()) <= 0)) break;
          failureScope = `Row ${processed + i + 1}`;
          const value = await requestListValue();
          if (value === null) {
            stopRun = true;
            break;
          }
          await writeResults([row], [value]);
          recordListOutcome(value);
        }
        if (stopRun) break;
      } else {
        let text: string | null = null;
        let batchFailed = false;
        try {
          text = await requestWithBudget(
            opts,
            buildBatchPrompt(
              opts.template,
              batch.map((r) => r.values),
              examples,
            ),
            batchMaxTokens(batch.length),
            state,
            report,
            echoBatchSchema(batch.length, refs),
          );
        } catch (err) {
          // Unmetered models can overflow their context on a large batch;
          // retry the rows individually instead of failing the whole run. A
          // transient failure already exhausted its retries for the batch,
          // and an auth error would fail identically for every row.
          if (metered || shouldSkipSingleFallback(err)) throw err;
          batchFailed = true;
          notes.push(
            `A combined request for ${batch.length} rows failed (${
              err instanceof Error ? err.message : String(err)
            }), so those rows were requested one at a time.`,
          );
        }
        if (text === null && !batchFailed) break;
        const matchedRows: PendingRow[] = [];
        const matchedTexts: string[] = [];
        const unmatched: { row: PendingRow; index: number }[] = [];
        if (batchFailed) {
          batch.forEach((row, index) => {
            unmatched.push({ row, index });
          });
        } else {
          // Outputs are matched to rows by their echoed inputs, never trusted
          // positionally; rows the response couldn't cover are retried one at
          // a time (costlier but immune to misalignment).
          const aligned = parseEchoBatchResponse(
            text ?? '',
            batch.map((r) => r.values),
            refs,
          );
          batch.forEach((row, i) => {
            const value = aligned[i];
            if (typeof value === 'string') {
              matchedRows.push(row);
              matchedTexts.push(value);
            } else {
              unmatched.push({ row, index: i });
            }
          });
          if (matchedRows.length) await writeResults(matchedRows, matchedTexts);
        }
        if (unmatched.length) {
          if (!batchFailed) {
            notes.push(
              `${unmatched.length} of ${batch.length} rows were requested one at a time because the model's combined reply didn't clearly match them.`,
            );
          }
          let stopRun = false;
          for (const { row, index } of unmatched) {
            if (opts.shouldStop() || (metered && remaining(getBudget()) <= 0)) break;
            failureScope = `Row ${processed + index + 1}`;
            const single = await requestWithBudget(
              opts,
              buildSinglePrompt(opts.template, row.values, examples),
              undefined,
              state,
              report,
            );
            if (single === null) {
              stopRun = true;
              break;
            }
            await writeResults([row], [single]);
          }
          if (stopRun) break;
        }
      }
      consecutiveFailures = 0;
    } catch (err) {
      // A provider-availability or data-policy 404 means every request for
      // the selected model will fail the same way — burning three strikes
      // (and budget) is pointless. Stop at once with the actionable fix.
      if (
        err instanceof OpenRouterProviderError ||
        err instanceof OpenRouterDataPolicyError
      ) {
        notes.push(err.message);
        return finish('provider-unavailable');
      }
      consecutiveFailures++;
      notes.push(
        `${failureScope} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        return finish('too-many-failures');
      }
    }
    processed += batch.length;
    report('writing results');
    if (listExhausted) break;
  }

  if (opts.shouldStop() || opts.signal?.aborted) return finish('cancelled');
  if (metered && remaining(getBudget()) <= 0 && processed < target) {
    return finish('budget-exhausted');
  }
  // A run that attempted work, produced nothing, and ended on a failure is
  // a failure — reporting it 'complete' would mark the job done and bury
  // the errors in the notes.
  if (consecutiveFailures > 0 && generated === 0 && processed > 0) {
    return finish('too-many-failures');
  }
  return finish('complete');
}
