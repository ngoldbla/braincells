import type { ColumnInfo } from '@/lib/duckdb/types';
import { extractRefs } from './template';

export type StarterId = 'classify' | 'summarize' | 'extract' | 'translate';

export interface ColumnStarter {
  /** Stable id, used by tests and e2e. */
  id: StarterId;
  /** Button label in the AI column dialog. */
  label: string;
  /** Suggested output column name. */
  columnName: string;
  /** Prompt template with one {{column}} reference. */
  template: string;
}

/** A standalone column prompt with no {{column}} reference. */
export interface ColumnIdea {
  id: string;
  label: string;
  columnName: string;
  template: string;
}

/**
 * Ready-made prompts for small columns that need no source data: the model
 * generates one distinct value per row from its own knowledge.
 */
export const INDEPENDENT_IDEAS: ColumnIdea[] = [
  {
    id: 'cities',
    label: 'World cities',
    columnName: 'city',
    template: 'Name one large world city.',
  },
  {
    id: 'dog-breeds',
    label: 'Dog breeds',
    columnName: 'dog_breed',
    template: 'Name one dog breed.',
  },
  {
    id: 'product-names',
    label: 'Product names',
    columnName: 'product_name',
    template: 'Invent one short product name for a reusable water bottle.',
  },
];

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

/**
 * One-click prompts for the AI column dialog so a new user can fill a column
 * without writing a template. Every template uses exactly one {{column}}
 * reference into an existing column.
 */
export function buildStarters(
  columns: ColumnInfo[],
  sourceOverride?: string,
): ColumnStarter[] {
  const override =
    sourceOverride && columns.some((c) => c.name === sourceOverride)
      ? sourceOverride
      : null;
  const source = override ?? pickStarterSource(columns) ?? 'text';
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

/** Find a starter by id (e.g. from a URL param), ignoring unknown ids. */
export function findStarter(columns: ColumnInfo[], id: string): ColumnStarter | null {
  return buildStarters(columns).find((s) => s.id === id) ?? null;
}

/** An output column name not already taken on the sheet. */
export function uniqueColumnName(base: string, columns: ColumnInfo[]): string {
  const taken = new Set(columns.map((c) => c.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export interface StarterPreset {
  id: StarterId;
  label: string;
  name: string;
  template: string;
}

/**
 * A ready-to-submit dialog preset for a starter: its prompt, plus a column
 * name that doesn't collide with existing columns.
 */
export function starterPreset(columns: ColumnInfo[], id: string): StarterPreset | null {
  const starter = findStarter(columns, id);
  if (!starter) return null;
  return {
    id: starter.id,
    label: starter.label,
    name: uniqueColumnName(starter.columnName, columns),
    template: starter.template,
  };
}
