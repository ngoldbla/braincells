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
 * Render the user message for an N-row batch. Each reply element must repeat
 * the row's input values alongside the answer — the echo is what lets the
 * parser match outputs to rows by content instead of trusting positions,
 * which a weak model drifts away from mid-batch.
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
        '# Validated examples (row values plus the correct "output", approved by the user)',
        ...examples.map((ex) =>
          JSON.stringify({ ...exampleRowData(refs, ex.values), output: ex.output }),
        ),
      ]
    : [];
  return [
    `Apply the instruction below independently to each of the ${rows.length} rows.`,
    `Reply with JSON: {"values": [...]} holding exactly ${rows.length} objects —`,
    'each object repeats one row\'s values exactly as given and adds "output":',
    'your answer for that row. Output raw JSON only: no explanations, no code fences.',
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
 * JSON schema for an echoing batch response: each element repeats the row's
 * referenced values and adds the answer under "output".
 */
export function echoBatchSchema(count: number, refs: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      values: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            ...Object.fromEntries(
              refs.map((r) => [r, { type: ['string', 'number', 'boolean', 'null'] }]),
            ),
            output: { type: 'string' },
          },
          required: [...refs.filter((r) => r !== 'output'), 'output'],
          additionalProperties: false,
        },
        minItems: count,
        maxItems: count,
      },
    },
    required: ['values'],
    additionalProperties: false,
  };
}

/** The response's values array, raw: {"values": […]}, a bare array, or the
 * outermost bracketed array inside prose/fences. */
function extractRawArray(text: string): unknown[] | null {
  const trimmed = text.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('[');
    const end = trimmed.lastIndexOf(']');
    if (start === -1 || end <= start) return null;
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const values = (parsed as Record<string, unknown>).values;
    return Array.isArray(values) ? values : null;
  }
  return Array.isArray(parsed) ? parsed : null;
}

/**
 * Normalize an echoed input for tolerant matching: NFKC, lowercase, unify
 * curly quotes, collapse punctuation/whitespace runs. Weak on-device models
 * copy inputs with changed punctuation; the words still identify the row.
 * Unicode letters/numbers are kept so non-Latin sheets match too.
 */
function normalizeEchoText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Minimum shared-prefix length for a fuzzy echo match: shorter echoes could
 * belong to more than one row. */
const ECHO_PREFIX_MIN = 16;

/**
 * Parse an echoing batch response into an array aligned to `rows` (null =
 * no trustworthy value for that row). Never throws. Outputs are assigned by
 * matching each element's echoed input values to a row — never by position —
 * so a model that drifts or skips mid-batch produces blanks, not values
 * landing on the wrong rows. A light drift (punctuation changes, a shortened
 * echo, or a few extra trailing words) is accepted only when exactly one
 * unfilled row matches. A plain string array of the right length is accepted
 * positionally as a last resort (the pre-echo reply shape), unless it mostly
 * parrots the input values back — the signature of a degenerated model
 * echoing the row list.
 */
export function parseEchoBatchResponse(
  text: string,
  rows: Record<string, CellValue | undefined>[],
  refs: string[],
): (string | null)[] {
  const out: (string | null)[] = rows.map(() => null);
  const items = extractRawArray(text);
  if (!items) return out;
  // A column literally named "output" would collide with the answer field;
  // leave it out of the echo key (matching degrades gracefully).
  const echoRefs = refs.filter((r) => r !== 'output');
  const exactKey = (values: Record<string, unknown>): string =>
    echoRefs
      .map((r) =>
        String(values[r] ?? '')
          .trim()
          .toLowerCase(),
      )
      .join('\x1f');
  const fuzzyKey = (values: Record<string, unknown>): string =>
    echoRefs.map((r) => normalizeEchoText(values[r])).join('\x1f');
  let matched = 0;
  if (echoRefs.length) {
    // Pass 1: exact (trim + case-folded) echoes. Duplicate input values are
    // consumed in order.
    const waiting = new Map<string, number[]>();
    rows.forEach((row, i) => {
      const key = exactKey(row);
      const queue = waiting.get(key);
      if (queue) queue.push(i);
      else waiting.set(key, [i]);
    });
    const leftovers: { item: Record<string, unknown>; output: string }[] = [];
    for (const item of items) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const el = item as Record<string, unknown>;
      if (typeof el.output !== 'string' || el.output.trim() === '') continue;
      const rowIndex = waiting.get(exactKey(el))?.shift();
      if (rowIndex === undefined) {
        leftovers.push({ item: el, output: el.output });
        continue;
      }
      out[rowIndex] = el.output;
      matched++;
    }
    // Pass 2: unique-prefix match for lightly altered echoes. Never guess
    // between rows: ambiguous or too-short echoes stay unmatched and are
    // re-asked one row at a time by the scheduler.
    if (leftovers.length) {
      const remaining = new Map<number, string>();
      rows.forEach((row, i) => {
        if (out[i] === null) remaining.set(i, fuzzyKey(row));
      });
      for (const { item, output } of leftovers) {
        const itemKey = fuzzyKey(item);
        if (!itemKey) continue;
        const candidates: number[] = [];
        for (const [rowIndex, rowKey] of remaining) {
          if (!rowKey) continue;
          if (itemKey === rowKey) {
            candidates.push(rowIndex);
            continue;
          }
          const [shorter, longer] =
            itemKey.length <= rowKey.length ? [itemKey, rowKey] : [rowKey, itemKey];
          if (
            shorter.length >= ECHO_PREFIX_MIN &&
            shorter.length * 2 >= longer.length &&
            longer.startsWith(shorter)
          ) {
            candidates.push(rowIndex);
          }
        }
        if (candidates.length !== 1) continue;
        const rowIndex = candidates[0] as number;
        out[rowIndex] = output;
        remaining.delete(rowIndex);
        matched++;
      }
    }
  }
  if (matched > 0) return out;
  if (items.length !== rows.length) return out;
  if (!items.every((v): v is string => typeof v === 'string')) return out;
  if (echoRefs.length) {
    // Echo-drift guard: a degenerated model parrots the input list back as
    // "Rome, Italy"-style lines, shifted. An output that begins with SOME
    // OTHER row's input (and not its own) is that signature; a real answer
    // mentioning its own row's value is not. Half or more → distrust the
    // whole array.
    const norm = (v: unknown) =>
      String(v ?? '')
        .trim()
        .toLowerCase();
    const rowInputs = rows.map((row) =>
      echoRefs.map((r) => norm(row[r])).filter((v) => v.length >= 2),
    );
    const echoes = items.filter((item, i) => {
      const output = norm(item);
      const startsWithRow = (j: number) =>
        rowInputs[j]?.some((v) => output.startsWith(v)) ?? false;
      if (startsWithRow(i)) return false;
      return rows.some((_, j) => j !== i && startsWithRow(j));
    }).length;
    if (echoes * 2 >= items.length) return out;
  }
  return items.slice();
}
