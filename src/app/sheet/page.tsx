'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { type AIColumnConfig, AIColumnDialog } from '@/components/AIColumnDialog';
import { ConfirmDialog, TextPromptDialog } from '@/components/Modal';
import {
  type GenerateProgress,
  type GenerateResult,
  generateColumn,
} from '@/lib/ai/generate';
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
  setColumnConfig,
} from '@/lib/duckdb/engine';
import type { ColumnInfo, ColumnMeta, ExportFormat, SheetMeta } from '@/lib/duckdb/types';
import { downloadBytes, formatCount } from '@/lib/format';
import { getStoredKey } from '@/lib/openrouter/connection';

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
    | { kind: 'ai-column'; existingName?: string }
    | null
  >(null);
  const [aiJob, setAiJob] = useState<{
    column: string;
    progress: GenerateProgress | null;
  } | null>(null);
  const aiStopRef = useRef(false);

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

  const describeResult = (column: string, result: GenerateResult): string => {
    const base = `AI column "${column}": ${result.generated} cell${
      result.generated === 1 ? '' : 's'
    } generated`;
    switch (result.reason) {
      case 'complete':
        return `${base}.`;
      case 'cancelled':
        return `${base} before you stopped it. Generate again to continue.`;
      case 'budget-exhausted':
        return `${base}; today's free request budget is used up. Generate again tomorrow to continue — already-filled cells are kept.`;
      case 'too-many-failures':
        return `${base}, then stopped after repeated request failures. ${result.notes.at(-1) ?? ''}`;
    }
  };

  const startGeneration = async (config: AIColumnConfig, isNew: boolean) => {
    if (!sheetId) return;
    const apiKey = getStoredKey();
    if (!apiKey) {
      setBanner({ kind: 'error', text: 'Connect OpenRouter before generating.' });
      return;
    }
    setDialog(null);
    aiStopRef.current = false;
    setAiJob({ column: config.column, progress: null });
    try {
      if (isNew) await addColumn(sheetId, config.column);
      await setColumnConfig(sheetId, config.column, {
        kind: 'ai',
        prompt: config.template,
        model: config.model,
      });
      await refresh();
      const result = await generateColumn({
        sheetId,
        column: config.column,
        template: config.template,
        model: config.model,
        apiKey,
        batchSize: config.batchSize,
        overwrite: config.overwrite,
        shouldStop: () => aiStopRef.current,
        onProgress: (progress) => setAiJob({ column: config.column, progress }),
      });
      setBanner({
        kind: result.reason === 'too-many-failures' ? 'error' : 'info',
        text: describeResult(config.column, result),
      });
      if (result.notes.length > 0) console.warn('AI column notes:', result.notes);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: `AI column "${config.column}" failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    } finally {
      setAiJob(null);
      await refresh();
    }
  };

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
            disabled={busy !== null || aiJob !== null}
            onClick={() => setDialog({ kind: 'ai-column' })}
          >
            ✨ AI column
          </button>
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
      {aiJob && (
        <div className="flex items-center justify-between gap-4 bg-signature-cream px-4 py-2 text-sm text-ink">
          <span>
            ✨ Generating &quot;{aiJob.column}&quot;
            {aiJob.progress &&
              ` — ${aiJob.progress.generated}/${aiJob.progress.target} cells (${aiJob.progress.activity}) · ${Math.max(
                0,
                aiJob.progress.budgetLimit - aiJob.progress.budgetUsed,
              )} of ${aiJob.progress.budgetLimit} free requests left today`}
          </span>
          <button
            className="shrink-0 font-medium underline"
            onClick={() => {
              aiStopRef.current = true;
            }}
          >
            Stop
          </button>
        </div>
      )}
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
          onConfigureAI={(name) => setDialog({ kind: 'ai-column', existingName: name })}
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
      {dialog?.kind === 'ai-column' && (
        <AIColumnDialog
          columns={columns}
          existing={(() => {
            if (!dialog.existingName) return null;
            const m = columnMeta.find(
              (c) => c.name === dialog.existingName && c.kind === 'ai',
            );
            return m
              ? { column: m.name, template: m.prompt ?? '', model: m.model ?? '' }
              : { column: dialog.existingName, template: '', model: '' };
          })()}
          onSubmit={(config) => startGeneration(config, !dialog.existingName)}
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
