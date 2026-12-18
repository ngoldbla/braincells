/**
 * Prompt inspection (PRD R13): reconstruct the exact prompt the generator
 * would send for one cell of an AI column — instruction, {{column}}
 * substitutions from that row, and the few-shot examples promoted from
 * validated cells. Pure over engine reads, so the UI can show it without
 * touching generation state.
 */
import {
  getColumnMeta,
  getDistinctColumnValues,
  getRowsByIds,
  getValidatedRowIds,
} from '../duckdb/engine';
import type { CellValue } from '../duckdb/types';
import {
  buildListSinglePrompt,
  buildSinglePrompt,
  type FewShotExample,
  MAX_USED_VALUES,
  SYSTEM_PROMPT,
} from './batch';
import { extractRefs } from './template';

/** Matches FEW_SHOT_LIMIT in generate.ts: examples shown to the model. */
const FEW_SHOT_LIMIT = 5;

export interface PromptPreview {
  system: string;
  prompt: string;
  kind: 'single' | 'list';
  /** Number of validated cells included as few-shot examples. */
  exampleCount: number;
  /** Referenced input columns (empty in list mode). */
  refs: string[];
}

export async function buildPromptPreview(opts: {
  sheetId: string;
  column: string;
  /** Zero-based row key / grid row index. */
  rowId: number;
}): Promise<PromptPreview> {
  const meta = (await getColumnMeta(opts.sheetId)).find(
    (m) => m.name === opts.column && m.kind === 'ai',
  );
  if (!meta?.prompt) {
    throw new Error(`"${opts.column}" is not an AI column with a prompt.`);
  }
  const template = meta.prompt;
  const refs = extractRefs(template).filter((ref) => ref !== opts.column);
  const listMode = refs.length === 0;

  if (listMode) {
    const used = await getDistinctColumnValues(
      opts.sheetId,
      opts.column,
      MAX_USED_VALUES,
    );
    return {
      system: SYSTEM_PROMPT,
      prompt: buildListSinglePrompt(template, used),
      kind: 'list',
      exampleCount: 0,
      refs: [],
    };
  }

  const validatedIds = await getValidatedRowIds(opts.sheetId, opts.column);
  const exampleIds = validatedIds.slice(0, FEW_SHOT_LIMIT);
  const examples: FewShotExample[] = [];
  if (exampleIds.length) {
    const page = await getRowsByIds(opts.sheetId, [opts.column, ...refs], exampleIds);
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
  }

  const rowPage = await getRowsByIds(opts.sheetId, refs, [opts.rowId]);
  const rowValues: Record<string, CellValue | undefined> = {};
  refs.forEach((ref, j) => {
    rowValues[ref] = rowPage.rows[0]?.[j] ?? null;
  });

  return {
    system: SYSTEM_PROMPT,
    prompt: buildSinglePrompt(template, rowValues, examples),
    kind: 'single',
    exampleCount: examples.length,
    refs,
  };
}
