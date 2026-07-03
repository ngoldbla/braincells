/**
 * Prompt templates for AI columns (PRD G6/R12): plain text with {{column}}
 * references, substituted per row. Deliberately tiny — no logic, no partials —
 * so a template is readable by anyone and renders identically everywhere.
 */
import type { CellValue } from '../duckdb/types';

const REF_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** Column names referenced by a template, in order of first appearance. */
export function extractRefs(template: string): string[] {
  const seen = new Set<string>();
  for (const match of template.matchAll(REF_PATTERN)) {
    const name = (match[1] ?? '').trim();
    if (name) seen.add(name);
  }
  return [...seen];
}

/**
 * Cap on how much of one cell goes into a prompt. Without it, a single
 * multi-megabyte cell produces an oversized request the provider rejects —
 * counted as a run failure — on every attempt.
 */
export const MAX_CELL_CHARS = 4000;

/** Truncate an over-long cell value with an explicit marker the model sees. */
export function truncateCell(text: string): string {
  if (text.length <= MAX_CELL_CHARS) return text;
  return `${text.slice(0, MAX_CELL_CHARS)} […truncated]`;
}

function cellToText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  return truncateCell(String(value));
}

/** Substitute {{column}} references with the row's values (missing → ''). */
export function renderTemplate(
  template: string,
  row: Record<string, CellValue | undefined>,
): string {
  return template.replaceAll(REF_PATTERN, (_, name: string) =>
    cellToText(row[name.trim()]),
  );
}
