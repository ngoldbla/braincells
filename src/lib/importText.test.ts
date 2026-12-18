import { describe, expect, it } from 'vitest';
import { clipboardTextToFile, tableFromClipboardText } from './importText';

describe('tableFromClipboardText', () => {
  it('detects a tab-delimited table from a spreadsheet', () => {
    const table = tableFromClipboardText('name\tscore\nalice\t1\nbob\t2\n');
    expect(table.format).toBe('tsv');
    expect(table.name).toBe('Pasted data.tsv');
    expect(table.mime).toBe('text/tab-separated-values');
    expect(table.text).toBe('name\tscore\nalice\t1\nbob\t2\n');
  });

  it('falls back to CSV for comma or single-column text', () => {
    expect(tableFromClipboardText('name,score\nalice,1').format).toBe('csv');
    expect(tableFromClipboardText('one column\nx\ny').format).toBe('csv');
  });

  it('normalizes CRLF line endings and strips a BOM', () => {
    expect(tableFromClipboardText('\uFEFFa\tb\r\nc\td\r\n').text).toBe('a\tb\nc\td\n');
  });

  it('uses and sanitizes the sheet name', () => {
    expect(tableFromClipboardText('a,b\n1,2', '  Sales 2026 ').name).toBe(
      'Sales 2026.csv',
    );
    expect(tableFromClipboardText('a\tb\n1\t2', 'report.tsv').name).toBe('report.tsv');
    expect(tableFromClipboardText('a,b', '   ').name).toBe('Pasted data.csv');
  });

  it('rejects empty input', () => {
    expect(() => tableFromClipboardText('   \n\t ')).toThrow(/paste a table/i);
  });

  it('builds a File with the detected MIME type', () => {
    const file = clipboardTextToFile('a\tb\n1\t2', 'pasted');
    expect(file.name).toBe('pasted.tsv');
    expect(file.type).toBe('text/tab-separated-values');
  });
});
