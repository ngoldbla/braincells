/**
 * Row batching for the free-tier budget (PRD R11b): pack N rows into one
 * request and ask for a JSON array of N strings back. Pure functions, unit
 * tested; the scheduler falls back to single-row requests when a model can't
 * hold the format.
 */
import type { CellValue } from '../duckdb/types';
import { extractRefs, renderTemplate } from './template';

/**
 * System preamble ported from Hugging Face AI Sheets' prompt templates
 * (Apache-2.0; see NOTICE).
 */
export const SYSTEM_PROMPT =
  'You are a rigorous, intelligent data-processing engine. Generate only the ' +
  'requested response format, with no explanations following the user instruction.';

/** Render the user message for a single-row request. */
export function buildSinglePrompt(
  template: string,
  row: Record<string, CellValue | undefined>,
): string {
  return renderTemplate(template, row);
}

/**
 * Render the user message for an N-row batch: the instruction template once,
 * plus each row's referenced values as JSON, and the required output shape.
 */
export function buildBatchPrompt(
  template: string,
  rows: Record<string, CellValue | undefined>[],
): string {
  const refs = extractRefs(template);
  const rowData = rows.map((row) =>
    Object.fromEntries(refs.map((r) => [r, row[r] === undefined ? null : row[r]])),
  );
  return [
    `Apply the instruction below independently to each of the ${rows.length} rows.`,
    `Reply with a JSON array of exactly ${rows.length} strings — element i is the`,
    'output for row i. Output raw JSON only: no explanations, no code fences.',
    '',
    '# Instruction (per row; {{name}} refers to that row\'s "name" value)',
    template,
    '',
    '# Rows',
    JSON.stringify(rowData),
  ].join('\n');
}

/**
 * Parse a batch response into exactly `count` strings, tolerating code fences
 * and prose around the array. Throws if the response doesn't contain a JSON
 * array of the right length — the caller then falls back to single-row mode.
 */
export function parseBatchResponse(text: string, count: number): string[] {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Batch response contained no JSON array');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('Batch response array is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('Batch response is not an array');
  if (parsed.length !== count) {
    throw new Error(`Batch response has ${parsed.length} items, expected ${count}`);
  }
  return parsed.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
}
