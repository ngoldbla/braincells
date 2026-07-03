/**
 * Row batching for the free-tier budget (PRD R11b): pack N rows into one
 * request and ask for a JSON array of N strings back. Pure functions, unit
 * tested; the scheduler falls back to single-row requests when a model can't
 * hold the format.
 */
import type { CellValue } from '../duckdb/types';
import { extractRefs, renderTemplate, truncateCell } from './template';

/**
 * System preamble ported from Hugging Face AI Sheets' prompt templates
 * (Apache-2.0; see NOTICE).
 */
export const SYSTEM_PROMPT =
  'You are a rigorous, intelligent data-processing engine. Generate only the ' +
  'requested response format, with no explanations following the user instruction.';

/**
 * A cell the user validated as correct (PRD R13): the row's referenced
 * values plus the approved output, shown to the model as a worked example.
 */
export interface FewShotExample {
  values: Record<string, CellValue | undefined>;
  output: string;
}

function exampleRowData(
  refs: string[],
  values: Record<string, CellValue | undefined>,
): Record<string, CellValue> {
  return Object.fromEntries(
    refs.map((r) => {
      const value = values[r];
      if (value === undefined) return [r, null];
      return [r, typeof value === 'string' ? truncateCell(value) : value];
    }),
  );
}

/** Render the user message for a single-row request. */
export function buildSinglePrompt(
  template: string,
  row: Record<string, CellValue | undefined>,
  examples: FewShotExample[] = [],
): string {
  if (!examples.length) return renderTemplate(template, row);
  const parts = [
    'The user marked these outputs as correct for the same instruction.',
    'Match their style and format exactly.',
    '',
  ];
  examples.forEach((ex, i) => {
    parts.push(
      `# Example ${i + 1}`,
      renderTemplate(template, ex.values),
      `# Correct output ${i + 1}`,
      ex.output,
      '',
    );
  });
  parts.push(
    '# Now respond to this. Output only the answer.',
    renderTemplate(template, row),
  );
  return parts.join('\n');
}

/**
 * Render the user message for an N-row batch: the instruction template once,
 * plus each row's referenced values as JSON, and the required output shape.
 */
export function buildBatchPrompt(
  template: string,
  rows: Record<string, CellValue | undefined>[],
  examples: FewShotExample[] = [],
): string {
  const refs = extractRefs(template);
  const rowData = rows.map((row) => exampleRowData(refs, row));
  const exampleSection = examples.length
    ? [
        '',
        '# Validated examples (input row → correct output, approved by the user)',
        ...examples.map(
          (ex) =>
            `${JSON.stringify(exampleRowData(refs, ex.values))} → ${JSON.stringify(ex.output)}`,
        ),
      ]
    : [];
  return [
    `Apply the instruction below independently to each of the ${rows.length} rows.`,
    `Reply with a JSON array of exactly ${rows.length} strings — element i is the`,
    'output for row i. Output raw JSON only: no explanations, no code fences.',
    '',
    '# Instruction (per row; {{name}} refers to that row\'s "name" value)',
    template,
    ...exampleSection,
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
