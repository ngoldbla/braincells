import type { ColumnInfo } from '@/lib/duckdb/types';
import { extractRefs } from './template';

export interface ColumnStarter {
  /** Stable id, used by tests and e2e. */
  id: 'classify' | 'summarize' | 'extract' | 'translate';
  /** Button label in the AI column dialog. */
  label: string;
  /** Suggested output column name. */
  columnName: string;
  /** Prompt template with one {{column}} reference. */
  template: string;
}

const TEXT_TYPE = /CHAR|TEXT|STRING|VARCHAR/i;

/**
 * Pick the column a starter prompt should reference: the first text-like
 * column, falling back to the first column when none looks textual.
 */
export function pickStarterSource(columns: ColumnInfo[]): string | null {
  const first = columns[0];
  if (!first) return null;
  const text = columns.find((c) => TEXT_TYPE.test(c.type));
  return (text ?? first).name;
}

/**
 * One-click prompts for the AI column dialog so a new user can fill a column
 * without writing a template. Every template uses exactly one {{column}}
 * reference into an existing column.
 */
/**
 * Template references that exist on the sheet but are entirely empty.
 * Generation skips rows when all referenced inputs are blank, so a template
 * pointing only at empty columns can never fill a cell.
 */
export function emptyTemplateRefs(
  template: string,
  knownColumns: string[],
  emptyColumns: string[],
): string[] {
  const known = new Set(knownColumns);
  const empty = new Set(emptyColumns);
  return extractRefs(template).filter((ref) => known.has(ref) && empty.has(ref));
}

/** True when every column currently holds no data (factory-fresh sheet). */
export function sheetLooksEmpty(columns: ColumnInfo[], emptyColumns: string[]): boolean {
  if (columns.length === 0) return true;
  const empty = new Set(emptyColumns);
  return columns.every((c) => empty.has(c.name));
}

export function buildStarters(columns: ColumnInfo[]): ColumnStarter[] {
  const source = pickStarterSource(columns) ?? 'text';
  const ref = `{{${source}}}`;
  return [
    {
      id: 'classify',
      label: 'Classify',
      columnName: 'sentiment',
      template: `Classify the sentiment of ${ref} as positive, negative, or mixed.`,
    },
    {
      id: 'summarize',
      label: 'Summarize',
      columnName: 'summary',
      template: `Summarize ${ref} in one short sentence.`,
    },
    {
      id: 'extract',
      label: 'Extract',
      columnName: 'key_info',
      template: `Extract the key facts from ${ref} as a short list.`,
    },
    {
      id: 'translate',
      label: 'Translate',
      columnName: 'translation',
      template: `Translate ${ref} into English.`,
    },
  ];
}
