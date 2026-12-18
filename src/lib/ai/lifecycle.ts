/**
 * Generation-run lifecycle policy (PRD R11d), extracted from the sheet page
 * so the correctness-sensitive parts — how a run's outcome persists in the
 * job queue, and which interrupted jobs auto-resume on open — are plain
 * functions with injected dependencies, unit-testable without a browser.
 */
import type { ColumnMeta, GenerationJob, JobStatus } from '../duckdb/types';
import type { GenerateResult, StopReason } from './generate';

/**
 * How a run's outcome persists in the job queue: only exhausting the daily
 * budget (or closing the tab, which leaves the row untouched) keeps a job
 * 'queued' for auto-resume — an explicit stop or repeated failures should
 * wait for the user.
 */
export function jobStatusFor(reason: StopReason): JobStatus {
  if (reason === 'complete') return 'done';
  if (reason === 'budget-exhausted') return 'queued';
  return 'stopped';
}

/**
 * Whether the result banner should offer a one-click retry. Cancelled and
 * failed runs stay parked until the user asks; budget-exhausted runs already
 * resume on their own, and complete runs have nothing left to fill.
 */
export function isRetryableReason(reason: StopReason): boolean {
  return (
    reason === 'cancelled' ||
    reason === 'too-many-failures' ||
    reason === 'provider-unavailable'
  );
}

/**
 * Whether the result banner should offer Generate again: stopped/failed runs
 * wait on the user, and a "complete" run that left rows blank (empty model
 * responses or list exhaustion) can pick those rows up in a new run.
 */
export function canRetryResult(
  result: Pick<GenerateResult, 'reason' | 'partial'>,
): boolean {
  return (
    isRetryableReason(result.reason) || (result.reason === 'complete' && result.partial)
  );
}

/** One-line human summary of a finished run, shown in the banner. */
export function describeResult(column: string, result: GenerateResult): string {
  const base = `AI column "${column}": ${result.generated} cell${
    result.generated === 1 ? '' : 's'
  } generated`;
  // Surface why a run left rows blank or skipped them: hiding these notes in
  // the console made partial results look like silent failures.
  const withNotes = (summary: string) =>
    result.notes.length ? `${summary} ${result.notes.join(' ')}` : summary;
  switch (result.reason) {
    case 'complete':
      return withNotes(`${base}.`);
    case 'cancelled':
      return withNotes(`${base} before you stopped it. Generate again to continue.`);
    case 'budget-exhausted':
      return withNotes(
        `${base}; today's free request budget is used up. Reopen this sheet after the budget resets and generation resumes on its own.`,
      );
    case 'too-many-failures':
      return `${base}, then stopped after repeated request failures. ${result.notes.at(-1) ?? ''}`;
    case 'provider-unavailable':
      // The note is a complete, actionable sentence (which providers serve the
      // model and where to edit the account allow-list); lead with it.
      return (
        result.notes.at(-1) ??
        `AI column "${column}": the selected model isn’t reachable on your OpenRouter account.`
      );
  }
}

export interface ResumeConfig {
  column: string;
  template: string;
  model: string;
  batchSize: number;
  overwrite: false;
}

export interface ResumeDeps {
  getJobs(sheetId: string): Promise<GenerationJob[]>;
  getColumnMeta(sheetId: string): Promise<ColumnMeta[]>;
  setJobStatus(sheetId: string, column: string, status: JobStatus): Promise<void>;
  isLocalModel(model: string): boolean;
  /** An OpenRouter key is connected. */
  hasKey(): boolean;
  /** Requests left in today's free budget. */
  budgetRemaining(): number;
  /** Run one resumed generation to completion (including its own errors). */
  run(config: ResumeConfig, job: GenerationJob): Promise<void>;
  /** The user stopped a resumed run; ends the whole pass. */
  shouldStop(): boolean;
}

/**
 * Auto-resume: a job still 'queued' when the sheet opens was interrupted —
 * tab closed mid-run, or the daily budget ran out — so pick it back up
 * without a click, as long as a key and budget are available. Returns
 * descriptions of jobs that stayed paused, for the banner.
 */
export async function resumeQueuedJobs(
  sheetId: string,
  deps: ResumeDeps,
): Promise<string[]> {
  const queued = (await deps.getJobs(sheetId)).filter((j) => j.status === 'queued');
  if (!queued.length) return [];
  const metaList = await deps.getColumnMeta(sheetId);
  const paused: string[] = [];
  for (const job of queued) {
    if (deps.shouldStop()) break;
    const config = metaList.find(
      (c) => c.name === job.column && c.kind === 'ai' && c.prompt && c.model,
    );
    if (!config?.prompt || !config.model) {
      // The column's AI configuration is gone; nothing to resume.
      await deps.setJobStatus(sheetId, job.column, 'stopped');
      continue;
    }
    // On-device jobs always resume; OpenRouter jobs need a key and budget,
    // and stay queued for a later reopen otherwise.
    if (!deps.isLocalModel(config.model)) {
      if (!deps.hasKey()) {
        paused.push(`"${job.column}" (connect OpenRouter to resume)`);
        continue;
      }
      if (deps.budgetRemaining() <= 0) {
        paused.push(`"${job.column}" (today's free request budget is used up)`);
        continue;
      }
    }
    await deps.run(
      {
        column: job.column,
        template: config.prompt,
        model: config.model,
        batchSize: job.batchSize,
        overwrite: false,
      },
      job,
    );
  }
  return paused;
}
