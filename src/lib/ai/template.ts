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

function cellToText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value);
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
