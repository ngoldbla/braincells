'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { ConfirmDialog, TextPromptDialog } from '@/components/Modal';
import {
  addColumn,
  appendRows,
  dropColumn,
  exportSheet,
  getColumnMeta,
  getColumns,
  getRowCount,
  getSheet,
  renameColumn,
  renameSheet,
} from '@/lib/duckdb/engine';
import type { ColumnInfo, ColumnMeta, ExportFormat, SheetMeta } from '@/lib/duckdb/types';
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
  const [columnMeta, setColumnMeta] = useState<ColumnMeta[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'error' | 'info'; text: string } | null>(
    null,
  );
  const [dialog, setDialog] = useState<
    | { kind: 'rename-sheet' }
    | { kind: 'rename-column'; name: string }
    | { kind: 'drop-column'; name: string }
    | null
  >(null);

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
      setColumnMeta(await getColumnMeta(sheetId));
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
        <Link href="/" className="text-link underline active:text-link-active">
          Back to your sheets
        </Link>
      </ErrorScreen>
    );
  }
  if (error) {
    return (
      <ErrorScreen message={error}>
        <Link href="/" className="text-link underline active:text-link-active">
          Back to your sheets
        </Link>
      </ErrorScreen>
    );
  }
  if (!meta || !columns) {
    return <p className="p-6 text-sm text-muted">Opening sheet…</p>;
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-14 flex-wrap items-center gap-3 border-b border-hairline bg-canvas px-4">
        <Link href="/" className="text-sm font-medium text-muted active:text-ink">
          ← Sheets
        </Link>
        <button
          className="max-w-xs truncate text-base font-medium text-ink"
          title="Rename sheet"
          onClick={() => setDialog({ kind: 'rename-sheet' })}
        >
          {meta.name}
        </button>
        <span className="text-sm font-medium tracking-[0.16px] text-muted">
          {formatCount(totalRows)} rows
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            className="btn-inline"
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
            className="btn-inline"
            disabled={busy !== null}
            onClick={() => run('add-rows', () => appendRows(sheetId, 100))}
          >
            + 100 rows
          </button>
          <span className="mx-1 h-5 w-px bg-hairline" />
          {(['csv', 'xlsx', 'parquet'] as const).map((format) => (
            <button
              key={format}
              className="btn-inline uppercase"
              disabled={busy !== null}
              onClick={() => handleExport(format)}
            >
              {busy === `export-${format}` ? '…' : format}
            </button>
          ))}
        </div>
      </header>
      {banner && (
        <p
          className={`flex items-center justify-between gap-4 px-4 py-2 text-sm ${
            banner.kind === 'error'
              ? 'bg-signature-cream font-medium text-signature-coral'
              : 'bg-signature-mint text-signature-forest'
          }`}
        >
          <span>{banner.text}</span>
          <button
            className="shrink-0 font-medium underline"
            onClick={() => setBanner(null)}
          >
            Dismiss
          </button>
        </p>
      )}
      <div className="min-h-0 flex-1">
        <SheetGrid
          sheetId={sheetId}
          columns={columns}
          columnMeta={columnMeta}
          totalRows={totalRows}
          onError={(text) => setBanner({ kind: 'error', text })}
          onNotice={(text) => setBanner({ kind: 'info', text })}
          onRenameColumn={(name) => setDialog({ kind: 'rename-column', name })}
          onDropColumn={(name) => setDialog({ kind: 'drop-column', name })}
        />
      </div>

      {dialog?.kind === 'rename-sheet' && (
        <TextPromptDialog
          title="Rename sheet"
          initialValue={meta.name}
          submitLabel="Rename"
          onSubmit={(name) => {
            setDialog(null);
            run('rename', () => renameSheet(sheetId, name));
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename-column' && (
        <TextPromptDialog
          title={`Rename column "${dialog.name}"`}
          initialValue={dialog.name}
          submitLabel="Rename"
          onSubmit={(next) => {
            setDialog(null);
            if (next !== dialog.name) {
              run('rename-column', () => renameColumn(sheetId, dialog.name, next));
            }
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'drop-column' && (
        <ConfirmDialog
          title="Delete column"
          message={`Delete column "${dialog.name}" and all its data?`}
          confirmLabel="Delete column"
          onConfirm={() => {
            setDialog(null);
            run('drop-column', () => dropColumn(sheetId, dialog.name));
          }}
          onCancel={() => setDialog(null)}
        />
      )}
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
    <main className="mx-auto max-w-xl px-6 py-24 text-center">
      <p className="text-body">{message}</p>
      <div className="mt-4 text-sm text-muted">{children}</div>
    </main>
  );
}

export default function SheetPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted">Opening sheet…</p>}>
      <SheetView />
    </Suspense>
  );
}
