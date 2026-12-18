/**
 * Turn clipboard text (a table copied from a spreadsheet, web page, or CSV)
 * into a File the normal import pipeline can ingest. Pure helper so it can
 * be unit tested without a browser.
 */
export interface TableTextFile {
  name: string;
  text: string;
  /** 'tsv' when the first row is tab-delimited, otherwise 'csv'. */
  format: 'tsv' | 'csv';
  mime: string;
}

export function tableFromClipboardText(
  rawText: string,
  rawName = 'Pasted data',
): TableTextFile {
  const text = rawText.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  if (!text.trim()) {
    throw new Error('Nothing to import — paste a table first.');
  }
  const firstRow = text.split('\n').find((line) => line.trim() !== '') ?? '';
  const format = firstRow.includes('\t') ? 'tsv' : 'csv';
  const base = rawName.trim() || 'Pasted data';
  // Avoid double extensions when a user types "sheet.csv" as the name.
  const stem = base.replace(/\.(?:csv|tsv|txt)$/i, '');
  return {
    name: `${stem}.${format}`,
    text,
    format,
    mime: format === 'tsv' ? 'text/tab-separated-values' : 'text/csv',
  };
}

export function clipboardTextToFile(rawText: string, rawName = 'Pasted data'): File {
  const table = tableFromClipboardText(rawText, rawName);
  return new File([table.text], table.name, { type: table.mime });
}
