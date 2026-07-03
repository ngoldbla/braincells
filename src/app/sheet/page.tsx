'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import {
  addColumn,
  appendRows,
  dropColumn,
  exportSheet,
  getColumns,
  getRowCount,
  getSheet,
  renameColumn,
  renameSheet,
} from '@/lib/duckdb/engine';
import type { ColumnInfo, ExportFormat, SheetMeta } from '@/lib/duckdb/types';
import { downloadBytes, formatCount } from '@/lib/format';

// The grid draws to <canvas>; skip prerendering it.
const SheetGrid = dynamic(
  () => import('@/components/SheetGrid').then((m) => m.SheetGrid),
  { ssr: false },
);

const EXPORT_MIME: Record<ExportFormat, string> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  parquet: 'application/vnd.apache.parquet',
};

function SheetView() {
  const sheetId = useSearchParams().get('id');
  const [meta, setMeta] = useState<SheetMeta | null>(null);
  const [columns, setColumns] = useState<ColumnInfo[] | null>(null);
  const [totalRows, setTotalRows] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!sheetId) return;
    try {
      const sheet = await getSheet(sheetId);
      if (!sheet) {
        setError('Sheet not found. It may have been deleted.');
        return;
      }
      setMeta(sheet);
      setColumns(await getColumns(sheetId));
      setTotalRows(await getRowCount(sheetId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sheetId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExport = (format: ExportFormat) =>
    run(`export-${format}`, async () => {
      if (!sheetId || !meta) return;
      const bytes = await exportSheet(sheetId, format);
      const safeName = meta.name.replaceAll(/[^\w\- ]+/g, '').trim() || 'sheet';
      downloadBytes(bytes, `${safeName}.${format}`, EXPORT_MIME[format]);
    });

  if (!sheetId) {
    return (
      <ErrorScreen message="No sheet selected.">
        <Link href="/" className="underline">
          Back to your sheets
        </Link>
      </ErrorScreen>
    );
  }
  if (error) {
    return (
      <ErrorScreen message={error}>
        <Link href="/" className="underline">
          Back to your sheets
        </Link>
      </ErrorScreen>
    );
  }
  if (!meta || !columns) {
    return <p className="p-6 text-sm text-stone-400">Opening sheet…</p>;
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-stone-200 bg-white px-4 py-2">
        <Link href="/" className="text-sm text-stone-500 hover:underline">
          ← Sheets
        </Link>
        <button
          className="max-w-xs truncate font-semibold text-stone-900 hover:underline"
          title="Rename sheet"
          onClick={() => {
            const name = prompt('Rename sheet', meta.name);
            if (name?.trim()) run('rename', () => renameSheet(sheetId, name.trim()));
          }}
        >
          {meta.name}
        </button>
        <span className="text-xs text-stone-400">{formatCount(totalRows)} rows</span>
        <div className="ml-auto flex items-center gap-2 text-sm">
          <button
            className="rounded-lg border border-stone-300 px-3 py-1.5 hover:bg-stone-50"
            disabled={busy !== null}
            onClick={() =>
              run('add-column', async () => {
                await addColumn(sheetId);
              })
            }
          >
            + Column
          </button>
          <button
            className="rounded-lg border border-stone-300 px-3 py-1.5 hover:bg-stone-50"
            disabled={busy !== null}
            onClick={() => run('add-rows', () => appendRows(sheetId, 100))}
          >
            + 100 rows
          </button>
          <span className="mx-1 h-5 w-px bg-stone-200" />
          {(['csv', 'xlsx', 'parquet'] as const).map((format) => (
            <button
              key={format}
              className="rounded-lg border border-stone-300 px-3 py-1.5 uppercase hover:bg-stone-50"
              disabled={busy !== null}
              onClick={() => handleExport(format)}
            >
              {busy === `export-${format}` ? '…' : format}
            </button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1">
        <SheetGrid
          sheetId={sheetId}
          columns={columns}
          totalRows={totalRows}
          onRenameColumn={(name) => {
            const next = prompt(`Rename column "${name}"`, name);
            if (next?.trim() && next.trim() !== name) {
              run('rename-column', () => renameColumn(sheetId, name, next.trim()));
            }
          }}
          onDropColumn={(name) => {
            if (confirm(`Delete column "${name}" and all its data?`)) {
              run('drop-column', () => dropColumn(sheetId, name));
            }
          }}
        />
      </div>
    </div>
  );
}

function ErrorScreen({
  message,
  children,
}: {
  message: string;
  children?: React.ReactNode;
}) {
  return (
    <main className="mx-auto max-w-xl px-6 py-16 text-center">
      <p className="text-stone-700">{message}</p>
      <div className="mt-4 text-sm text-stone-500">{children}</div>
    </main>
  );
}

export default function SheetPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-stone-400">Opening sheet…</p>}>
      <SheetView />
    </Suspense>
  );
}
