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
 * Cap on how many already-generated values ride along in a list-mode prompt.
 * Bounds prompt growth on long columns; the most recent values matter most.
 */
export const MAX_USED_VALUES = 200;

function usedSection(used: string[]): string[] {
  if (!used.length) return [];
  return [
    '',
    '# Already used — do not repeat any of these',
    JSON.stringify(used.slice(-MAX_USED_VALUES).map(truncateCell)),
  ];
}

/**
 * JSON schema for a batched response — {"values": [...count strings...]}.
 * Providers with constrained decoding (WebLLM/XGrammar, llama.cpp grammars,
 * OpenRouter structured outputs) enforce it; the prompt asks for the same
 * shape so unconstrained models converge on it too. The object wrapper is
 * required by OpenAI-style strict json_schema mode (no array roots).
 */
export function batchValuesSchema(count: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      values: {
        type: 'array',
        items: { type: 'string' },
        minItems: count,
        maxItems: count,
      },
    },
    required: ['values'],
    additionalProperties: false,
  };
}

/** JSON schema for a single list-mode value — {"value": "..."}. */
export const SINGLE_VALUE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: { value: { type: 'string' } },
  required: ['value'],
  additionalProperties: false,
};

/**
 * User message for a list-mode batch (template references no columns): the
 * task is "produce N distinct values", not "transform each row" — asking the
 * per-row question N times just yields the same full list in every cell.
 */
export function buildListBatchPrompt(
  template: string,
  count: number,
  used: string[] = [],
): string {
  return [
    `Generate exactly ${count} distinct values satisfying the instruction below —`,
    'one value per array element. Each element is ONE short answer: no numbering,',
    'no duplicates, no explanations.',
    `Reply with JSON: {"values": [...]} holding exactly ${count} strings.`,
    'Output raw JSON only: no explanations, no code fences.',
    '',
    '# Instruction',
    template,
    ...usedSection(used),
  ].join('\n');
}

/** User message for a single list-mode value: demands ONE answer, never a list. */
export function buildListSinglePrompt(
  template: string,
  used: string[] = [],
  rejected?: string,
): string {
  const parts = [
    template,
    '',
    'Answer with exactly ONE value: a single short answer, not a list —',
    'no numbering, no explanation.',
    'Reply with JSON: {"value": "<your answer>"} and nothing else.',
  ];
  if (used.length) {
    parts.push(
      'Do not repeat any of these already-used values:',
      JSON.stringify(used.slice(-MAX_USED_VALUES).map(truncateCell)),
    );
  }
  if (rejected !== undefined) {
    parts.push(
      `Your previous answer ${JSON.stringify(truncateCell(rejected))} was already used. Answer with a DIFFERENT value.`,
    );
  }
  return parts.join('\n');
}

const LIST_MARKER = /^\s*(?:[-*•]|\d+[.)])\s*/;

/** Keep string elements; render numbers/booleans; drop anything else. */
function coerceValues(items: unknown[]): string[] {
  return items
    .map((v) => {
      if (typeof v === 'string') return v.trim();
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      return '';
    })
    .filter((v) => v !== '');
}

/** Values from a full-text JSON parse: {"values":[…]}, {"value":…}, or bare. */
function jsonListValues(text: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.values)) parsed = obj.values;
    else if ('value' in obj) parsed = [obj.value];
    else return null;
  }
  if (Array.isArray(parsed)) return coerceValues(parsed);
  if (typeof parsed === 'string' || typeof parsed === 'number') {
    return coerceValues([parsed]);
  }
  return null;
}

/** Values from the outermost bracketed JSON array inside prose/fences. */
function bracketSliceValues(text: string): string[] | null {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed) ? coerceValues(parsed) : null;
  } catch {
    return null;
  }
}

/** Values from plain lines, stripped of list markers and wrapping quotes. */
function lineValues(text: string, count: number): string[] {
  const lines = text
    .split('\n')
    .map((l) =>
      l
        .trim()
        .replace(LIST_MARKER, '')
        .replace(/^"(.*)"$/, '$1')
        .trim(),
    )
    .filter((l) => l !== '');
  // One prose line answering a request for many values is a refusal, not a
  // value — return nothing so the caller falls back to single-value requests.
  if (count > 1 && lines.length < 2) return [];
  if (lines.length >= 2) {
    const [first, ...rest] = lines;
    const isBareInt = (s: string) => /^\d+$/.test(s);
    // A bare number or colon-terminated line ahead of real values is a
    // count/header, not a value — unless the whole list is numeric (a
    // legitimately numeric enumeration like years must survive intact).
    if (
      first !== undefined &&
      (isBareInt(first) || first.endsWith(':')) &&
      !(isBareInt(first) && rest.every(isBareInt))
    ) {
      return rest;
    }
  }
  return lines;
}

/**
 * Parse a list-mode response into up to `count` distinct values. Never
 * throws: any response yields zero or more usable values. Tolerates the
 * {"values": …} / {"value": …} JSON shapes, bare arrays, fenced arrays, and
 * enumerated plain-text lists; drops a leading count/header line ("4",
 * "Here are 190 cities:") so it is never written into a cell; and skips
 * values already in `used` (keys are trim().toLowerCase()).
 */
export function parseListResponse(
  text: string,
  count: number,
  used?: ReadonlySet<string>,
): string[] {
  const trimmed = text.trim();
  const candidates =
    jsonListValues(trimmed) ?? bracketSliceValues(trimmed) ?? lineValues(trimmed, count);
  const seen = new Set<string>();
  const values: string[] = [];
  for (const candidate of candidates) {
    if (values.length >= count) break;
    const key = candidate.toLowerCase();
    if (seen.has(key) || used?.has(key)) continue;
    seen.add(key);
    values.push(candidate);
  }
  return values;
}

/**
 * Salvage one value from a list-mode single response: a weak model may
 * return a header line, an enumerated list, or a JSON blob — take the first
 * usable value that isn't already used, never a count or a raw JSON dump.
 */
export function extractListValue(text: string, used?: ReadonlySet<string>): string {
  return parseListResponse(text, 1, used)[0] ?? '';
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
    `Reply with JSON: {"values": [...]} holding exactly ${rows.length} strings —`,
    'element i is the output for row i. Output raw JSON only: no explanations,',
    'no code fences.',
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
