import { describe, expect, it } from 'vitest';
import { buildStarters } from './ai/starters';
import { extractRefs } from './ai/template';
import { exampleSheetCsv } from './example';
import {
  DEFAULT_EXAMPLE,
  EXAMPLE_TEMPLATES,
  exampleTemplateFile,
  exampleTemplatePreset,
  findExampleTemplate,
} from './exampleTemplates';

/** Minimal RFC-4180-ish parser for the test fixtures (quotes, commas). */
function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

describe('example templates', () => {
  it('ships four distinct one-click examples', () => {
    expect(EXAMPLE_TEMPLATES.map((t) => t.id)).toEqual([
      'reviews',
      'tickets',
      'catalog',
      'notes',
    ]);
    expect(DEFAULT_EXAMPLE.id).toBe('reviews');
    expect(new Set(EXAMPLE_TEMPLATES.map((t) => t.sheetName)).size).toBe(4);
    expect(new Set(EXAMPLE_TEMPLATES.map((t) => t.screenshot)).size).toBe(4);
    for (const tpl of EXAMPLE_TEMPLATES) {
      expect(tpl.screenshot.startsWith('/showcase/')).toBe(true);
      expect(tpl.screenshotAlt).toContain('Brain Cells');
    }
  });

  it('reuses the original customer reviews example data', () => {
    expect(DEFAULT_EXAMPLE.csv).toBe(exampleSheetCsv());
  });

  it.each(
    EXAMPLE_TEMPLATES.map((tpl) => [tpl.id, tpl] as const),
  )('%s has a well-formed CSV with the source column first', (_id, tpl) => {
    const lines = tpl.csv.trim().split('\n');
    expect(lines.length).toBe(9);
    const header = parseCsvLine(lines[0] ?? '');
    expect(header).toContain(tpl.source);
    expect(header).not.toContain(tpl.column);
    for (const line of lines.slice(1)) {
      const cells = parseCsvLine(line);
      expect(cells.length).toBe(header.length);
      expect((cells[0] ?? '').trim().length).toBeGreaterThan(0);
    }
  });

  it.each(
    EXAMPLE_TEMPLATES.map((tpl) => [tpl.id, tpl] as const),
  )('%s prompt matches its starter chip and reads only its source column', (_id, tpl) => {
    const header = parseCsvLine(tpl.csv.split('\n')[0] ?? '').map((name) => ({
      name,
      type: 'VARCHAR',
    }));
    const starter = buildStarters(header, tpl.source).find((s) => s.id === tpl.starterId);
    expect(starter).toBeDefined();
    expect(tpl.template).toBe(starter?.template);
    expect(tpl.column).toBe(starter?.columnName);
    expect(extractRefs(tpl.template)).toEqual([tpl.source]);
  });

  it('builds a ready dialog preset for known example ids only', () => {
    const preset = exampleTemplatePreset('notes');
    expect(preset).toEqual({
      name: 'key_info',
      template: 'Extract the key facts from {{notes}} as a short list.',
      starterId: 'extract',
      note: expect.stringContaining('Meeting notes'),
    });
    expect(exampleTemplatePreset('notes')?.note).toContain('Ready to try');
    expect(exampleTemplatePreset('nope')).toBeNull();
    expect(exampleTemplatePreset(null)).toBeNull();
    expect(findExampleTemplate('catalog')?.sheetName).toBe('Product catalog (example)');
    expect(findExampleTemplate('')).toBeNull();
  });

  it('names the CSV file from the requested sheet name', () => {
    const file = exampleTemplateFile(DEFAULT_EXAMPLE, 'Customer reviews (example) 2');
    expect(file.name).toBe('Customer reviews (example) 2.csv');
    expect(file.type).toBe('text/csv');
    expect(exampleTemplateFile(DEFAULT_EXAMPLE).name).toBe(
      'Customer reviews (example).csv',
    );
  });
});
