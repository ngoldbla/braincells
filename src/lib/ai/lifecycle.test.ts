import { describe, expect, it, vi } from 'vitest';
import type { ColumnMeta, GenerationJob } from '../duckdb/types';
import type { GenerateResult } from './generate';
import {
  canRetryResult,
  describeResult,
  isRetryableReason,
  jobStatusFor,
  type ResumeDeps,
  resumeQueuedJobs,
} from './lifecycle';

describe('jobStatusFor', () => {
  it('keeps only budget-exhausted runs queued for auto-resume', () => {
    expect(jobStatusFor('complete')).toBe('done');
    expect(jobStatusFor('budget-exhausted')).toBe('queued');
    expect(jobStatusFor('cancelled')).toBe('stopped');
    expect(jobStatusFor('too-many-failures')).toBe('stopped');
    expect(jobStatusFor('provider-unavailable')).toBe('stopped');
  });
});

describe('describeResult', () => {
  const result = (
    reason: GenerateResult['reason'],
    generated = 3,
    partial = false,
  ): GenerateResult => ({
    reason,
    generated,
    notes: ['last note'],
    promoted: false,
    partial,
  });

  it('covers every stop reason with the cell count', () => {
    expect(describeResult('col', result('complete'))).toContain(
      'AI column "col": 3 cells generated.',
    );
    expect(describeResult('col', result('cancelled'))).toContain('stopped it');
    expect(describeResult('col', result('budget-exhausted'))).toContain(
      'resumes on its own',
    );
    expect(describeResult('col', result('too-many-failures'))).toContain('last note');
    // A provider-availability stop surfaces its actionable note verbatim.
    expect(describeResult('col', result('provider-unavailable'))).toContain('last note');
  });

  it('surfaces notes on completed runs so partial fills explain why rows are blank', () => {
    expect(
      describeResult('col', {
        reason: 'complete',
        generated: 1,
        notes: ['The model stopped producing new distinct values.'],
        promoted: false,
        partial: true,
      }),
    ).toBe(
      'AI column "col": 1 cell generated. The model stopped producing new distinct values.',
    );
  });

  it('keeps the summary clean when there are no notes', () => {
    expect(
      describeResult('col', {
        reason: 'complete',
        generated: 3,
        notes: [],
        promoted: false,
        partial: false,
      }),
    ).toBe('AI column "col": 3 cells generated.');
  });

  it('uses the singular for one cell', () => {
    expect(describeResult('col', result('complete', 1))).toContain(
      'AI column "col": 1 cell generated.',
    );
  });
});

function aiColumn(name: string, model = 'meta/model:free'): ColumnMeta {
  return { name, width: null, kind: 'ai', prompt: `Do {{x}} for ${name}`, model };
}

function queuedJob(column: string, batchSize = 4): GenerationJob {
  return { column, status: 'queued', batchSize };
}

function makeDeps(overrides: Partial<ResumeDeps> = {}): ResumeDeps {
  return {
    getJobs: vi.fn(async () => [queuedJob('a')]),
    getColumnMeta: vi.fn(async () => [aiColumn('a')]),
    setJobStatus: vi.fn(async () => {}),
    isLocalModel: (model) => model.startsWith('local/'),
    hasKey: () => true,
    budgetRemaining: () => 10,
    run: vi.fn(async () => {}),
    shouldStop: () => false,
    ...overrides,
  };
}

describe('resumeQueuedJobs', () => {
  it('resumes a queued job with its stored config and batch size', async () => {
    const deps = makeDeps();
    const paused = await resumeQueuedJobs('sheet', deps);
    expect(paused).toEqual([]);
    expect(deps.run).toHaveBeenCalledWith(
      {
        column: 'a',
        template: 'Do {{x}} for a',
        model: 'meta/model:free',
        batchSize: 4,
        overwrite: false,
      },
      queuedJob('a'),
    );
  });

  it('ignores done and stopped jobs', async () => {
    const deps = makeDeps({
      getJobs: async () => [
        { column: 'a', status: 'done', batchSize: 1 },
        { column: 'b', status: 'stopped', batchSize: 1 },
      ],
    });
    await resumeQueuedJobs('sheet', deps);
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('stops a job whose AI configuration is gone', async () => {
    const deps = makeDeps({ getColumnMeta: async () => [] });
    await resumeQueuedJobs('sheet', deps);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.setJobStatus).toHaveBeenCalledWith('sheet', 'a', 'stopped');
  });

  it('leaves cloud jobs paused without a key, and says why', async () => {
    const deps = makeDeps({ hasKey: () => false });
    const paused = await resumeQueuedJobs('sheet', deps);
    expect(deps.run).not.toHaveBeenCalled();
    expect(paused).toEqual(['"a" (connect OpenRouter to resume)']);
  });

  it('leaves cloud jobs paused with no budget left', async () => {
    const deps = makeDeps({ budgetRemaining: () => 0 });
    const paused = await resumeQueuedJobs('sheet', deps);
    expect(deps.run).not.toHaveBeenCalled();
    expect(paused).toEqual(['"a" (today\'s free request budget is used up)']);
  });

  it('resumes on-device jobs without key or budget', async () => {
    const deps = makeDeps({
      getColumnMeta: async () => [aiColumn('a', 'local/llama')],
      hasKey: () => false,
      budgetRemaining: () => 0,
    });
    const paused = await resumeQueuedJobs('sheet', deps);
    expect(paused).toEqual([]);
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it('offers a retry only for runs that wait on the user', async () => {
    expect(isRetryableReason('cancelled')).toBe(true);
    expect(isRetryableReason('too-many-failures')).toBe(true);
    expect(isRetryableReason('provider-unavailable')).toBe(true);
    expect(isRetryableReason('budget-exhausted')).toBe(false);
    expect(isRetryableReason('complete')).toBe(false);
  });

  it('offers retry for a completed run that left rows blank', () => {
    expect(canRetryResult({ reason: 'complete', partial: true })).toBe(true);
    expect(canRetryResult({ reason: 'complete', partial: false })).toBe(false);
    expect(canRetryResult({ reason: 'budget-exhausted', partial: true })).toBe(false);
    expect(canRetryResult({ reason: 'cancelled', partial: true })).toBe(true);
    expect(canRetryResult({ reason: 'too-many-failures', partial: false })).toBe(true);
    expect(canRetryResult({ reason: 'provider-unavailable', partial: false })).toBe(true);
  });

  it('halts the pass when the user stops a resumed run', async () => {
    let stopped = false;
    const deps = makeDeps({
      getJobs: async () => [queuedJob('a'), queuedJob('b')],
      getColumnMeta: async () => [aiColumn('a'), aiColumn('b')],
      run: vi.fn(async () => {
        stopped = true; // the user hits Stop during the first resumed run
      }),
      shouldStop: () => stopped,
    });
    await resumeQueuedJobs('sheet', deps);
    expect(deps.run).toHaveBeenCalledTimes(1);
  });
});
