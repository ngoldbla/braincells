'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { type AIColumnConfig, AIColumnDialog } from '@/components/AIColumnDialog';
import { GuidedTour } from '@/components/GuidedTour';
import { ConfirmDialog, TextPromptDialog } from '@/components/Modal';
import { PromptDialog } from '@/components/PromptDialog';
import { getBudget, remaining } from '@/lib/ai/budget';
import { isCloudModel } from '@/lib/ai/cloudEndpoint';
import { clearDialogDraft, saveDialogDraft, takeDialogDraft } from '@/lib/ai/dialogDraft';
import { isEndpointModel } from '@/lib/ai/endpoint';
import { type GenerateProgress, generateColumn } from '@/lib/ai/generate';
import {
  canRetryResult,
  describeResult,
  jobStatusFor,
  type ResumeConfig,
  resumeQueuedJobs,
} from '@/lib/ai/lifecycle';
import { isLocalModel } from '@/lib/ai/local';
import { createProvider } from '@/lib/ai/provider';
import { type StarterId, starterPreset } from '@/lib/ai/starters';
import { extractRefs } from '@/lib/ai/template';
import {
  addColumn,
  appendRows,
  dropColumn,
  exportSheet,
  getColumnMeta,
  getColumns,
  getEmptyColumnNames,
  getJobs,
  getRowCount,
  getSheet,
  renameColumn,
  renameSheet,
  reusableBlankColumn,
  setColumnConfig,
  setJobStatus,
  subscribeEngineIssues,
  upsertJob,
} from '@/lib/duckdb/engine';
import type { ColumnInfo, ColumnMeta, ExportFormat, SheetMeta } from '@/lib/duckdb/types';
import { exampleTemplatePreset } from '@/lib/exampleTemplates';
import { downloadBytes, formatCount } from '@/lib/format';
import { hasSeenGuide } from '@/lib/guide';
import { getStoredKey, startConnect } from '@/lib/openrouter/connection';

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

const EXPORT_LABEL: Record<ExportFormat, string> = {
  csv: 'CSV',
  xlsx: 'XLSX',
  parquet: 'Parquet',
};

interface AiColumnDialogState {
  kind: 'ai-column';
  existingName?: string;
  preset?: {
    name: string;
    template: string;
    note?: string;
    starterId?: StarterId;
  };
}

function SheetView() {
  const searchParams = useSearchParams();
  const sheetId = searchParams.get('id');
  // One-shot deep links: ?example=<id> imports-ready example presets (the
  // home-page gallery), ?starter=classify pre-fills a generic starter,
  // ?ai=1 just opens the dialog (returning from OpenRouter).
  const requestedStarter = searchParams.get('starter');
  const requestedExample = searchParams.get('example');
  const requestedAi = searchParams.get('ai') === '1';
  const [meta, setMeta] = useState<SheetMeta | null>(null);
  const [columns, setColumns] = useState<ColumnInfo[] | null>(null);
  const [columnMeta, setColumnMeta] = useState<ColumnMeta[]>([]);
  const [emptyColumns, setEmptyColumns] = useState<string[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    kind: 'error' | 'info';
    text: string;
    /** Set when the run stopped on something the user can retry in place. */
    retry?: ResumeConfig;
  } | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: 'rename-sheet' }
    | { kind: 'rename-column'; name: string }
    | { kind: 'drop-column'; name: string }
    | AiColumnDialogState
    | { kind: 'view-prompt'; column: string; rowId: number }
    | null
  >(null);
  const [aiJob, setAiJob] = useState<{
    column: string;
    model: string;
    progress: GenerateProgress | null;
  } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideChecked, setGuideChecked] = useState(false);
  const aiStopRef = useRef(false);
  const aiAbortRef = useRef<AbortController | null>(null);
  const autoResumedRef = useRef(false);
  // Bumped whenever a generation run writes a batch, so the grid refetches
  // and paints the new cells mid-run instead of only when the run ends.
  const [dataVersion, setDataVersion] = useState(0);
  const lastGeneratedRef = useRef(0);
  // A column the grid should scroll into view — new columns are appended at
  // the far right, off-screen on narrow viewports.
  const [revealColumn, setRevealColumn] = useState<{ name: string } | null>(null);

  // Open the AI column dialog with fresh blank-column knowledge already in
  // hand, so blank-sheet guidance is present on first paint instead of
  // flickering in after an async query.
  const openAiColumn = useCallback(
    async (next: AiColumnDialogState) => {
      if (!sheetId) return;
      try {
        setEmptyColumns(await getEmptyColumnNames(sheetId));
      } catch {
        setEmptyColumns([]);
      }
      setDialog(next);
    },
    [sheetId],
  );

  const refresh = useCallback(async () => {
    if (!sheetId) return;
    try {
      const sheet = await getSheet(sheetId);
      if (!sheet) {
        setError(
          'Sheet not found in this browser. Sheets are stored only in the browser where they were created, so this link may be from another browser or device, or the sheet may have been deleted.',
        );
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

  // First visit to any sheet: show the quick walkthrough once. A deep-linked
  // starter dialog waits until the guide is dismissed so the two never stack.
  useEffect(() => {
    if (guideChecked || !meta || !columns) return;
    setGuideChecked(true);
    if (!hasSeenGuide()) setGuideOpen(true);
  }, [guideChecked, meta, columns]);

  // Close the overflow menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Open the AI column dialog for a deep link once the sheet's columns are
  // known (the starter needs the review column), then strip the one-shot
  // params so closing the dialog or reloading doesn't reopen it.
  const autoDialogRef = useRef(false);
  useEffect(() => {
    if (autoDialogRef.current || !sheetId || !columns || columns.length === 0) return;
    if (!guideChecked || guideOpen) return;
    if (requestedStarter === null && requestedExample === null && !requestedAi) return;
    autoDialogRef.current = true;
    const draft = requestedAi ? takeDialogDraft() : null;
    const starter = requestedStarter ? starterPreset(columns, requestedStarter) : null;
    const example = exampleTemplatePreset(requestedExample);
    let preset:
      | { name: string; template: string; note?: string; starterId?: StarterId }
      | undefined;
    if (draft) {
      preset = {
        name: draft.name,
        template: draft.template,
        note: 'Welcome back — your prompt was kept while you connected OpenRouter. Click Create & generate to run it.',
      };
    } else if (starter) {
      preset = {
        name: starter.name,
        template: starter.template,
        starterId: starter.id,
        note: `Ready to try: the ${starter.label} starter is pre-filled. Click Create & generate to fill the ${starter.name} column, or edit the prompt first.`,
      };
    } else if (example) {
      preset = example;
    }
    void openAiColumn({ kind: 'ai-column', preset });
    // Strip the one-shot params without a Next navigation. router.replace()
    // re-suspends useSearchParams and, on hosts that normalize the path (Vercel
    // drops the trailing slash), reloads the page - closing the dialog we just
    // opened and discarding the prefilled starter.
    const clean = new URL(window.location.href);
    clean.searchParams.delete('starter');
    clean.searchParams.delete('example');
    clean.searchParams.delete('ai');
    window.history.replaceState(window.history.state, '', clean);
  }, [
    sheetId,
    columns,
    requestedStarter,
    requestedExample,
    requestedAi,
    guideChecked,
    guideOpen,
    openAiColumn,
  ]);

  // Name the tab after the open sheet so several sheets are distinguishable.
  useEffect(() => {
    document.title = meta ? `${meta.name} — Brain Cells` : 'Brain Cells';
    return () => {
      document.title = 'Brain Cells';
    };
  }, [meta]);

  // Background storage-flush failures have no awaiting caller; show them.
  useEffect(
    () => subscribeEngineIssues((text) => setBanner({ kind: 'error', text })),
    [],
  );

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

  const startGeneration = async (
    config: AIColumnConfig,
    isNew: boolean,
    resumed = false,
  ) => {
    if (!sheetId) return;
    const apiKey = getStoredKey();
    if (
      !apiKey &&
      !isLocalModel(config.model) &&
      !isEndpointModel(config.model) &&
      !isCloudModel(config.model)
    ) {
      setBanner({ kind: 'error', text: 'Connect OpenRouter before generating.' });
      return;
    }
    setDialog(null);
    setBanner(null);
    aiStopRef.current = false;
    lastGeneratedRef.current = 0;
    const abort = new AbortController();
    aiAbortRef.current = abort;
    setAiJob({ column: config.column, model: config.model, progress: null });
    try {
      if (isNew) {
        // On a factory-fresh blank sheet, a list-style prompt (no {{refs}})
        // fills the existing empty first column instead of appending a
        // fourth column to an otherwise blank grid. Templates with refs
        // keep their referenced columns intact.
        const reusable =
          extractRefs(config.template).length === 0
            ? await reusableBlankColumn(sheetId)
            : null;
        if (reusable) await renameColumn(sheetId, reusable, config.column);
        else await addColumn(sheetId, config.column);
      }
      if (!resumed) {
        await setColumnConfig(sheetId, config.column, {
          kind: 'ai',
          prompt: config.template,
          model: config.model,
        });
      }
      await upsertJob(sheetId, {
        column: config.column,
        status: 'queued',
        batchSize: config.batchSize,
      });
      await refresh();
      // Show the user the cells this run is about to fill (a run started
      // from the dialog is the user's focus; a background auto-resume must
      // not steal the scroll position).
      if (!resumed) setRevealColumn({ name: config.column });
      const result = await generateColumn({
        sheetId,
        column: config.column,
        template: config.template,
        provider: createProvider(config.model, apiKey),
        batchSize: config.batchSize,
        overwrite: config.overwrite,
        shouldStop: () => aiStopRef.current,
        signal: abort.signal,
        onProgress: (progress) => {
          setAiJob({ column: config.column, model: config.model, progress });
          // New cells just landed in DuckDB; repaint them.
          if (progress.generated !== lastGeneratedRef.current) {
            lastGeneratedRef.current = progress.generated;
            setDataVersion((v) => v + 1);
          }
        },
      });
      await setJobStatus(sheetId, config.column, jobStatusFor(result.reason));
      const failed =
        result.reason === 'too-many-failures' ||
        result.reason === 'provider-unavailable' ||
        (result.reason === 'complete' && result.generated === 0);
      setBanner({
        kind: failed ? 'error' : 'info',
        text: describeResult(config.column, result),
        retry: canRetryResult(result)
          ? {
              column: config.column,
              template: config.template,
              model: config.model,
              batchSize: config.batchSize,
              overwrite: false,
            }
          : undefined,
      });
      if (result.notes.length > 0) console.warn('AI column notes:', result.notes);
    } catch (err) {
      // An unexpected failure shouldn't retry itself on every reopen. If
      // even parking the job fails, say so — a job wrongly left 'queued'
      // auto-resumes (and re-fails) forever.
      const parked = await setJobStatus(sheetId, config.column, 'stopped').then(
        () => true,
        () => false,
      );
      setBanner({
        kind: 'error',
        text: `AI column "${config.column}" failed: ${
          err instanceof Error ? err.message : String(err)
        }${parked ? '' : ' (The job could not be paused and will retry when this sheet reopens.)'}`,
      });
    } finally {
      setAiJob(null);
      await refresh();
    }
  };

  // Auto-resume (PRD R11d): the policy lives in lib/ai/lifecycle.ts; this
  // effect just binds it to the page's engine, key, budget, and banner.
  // biome-ignore lint/correctness/useExhaustiveDependencies: one resume pass per mount
  useEffect(() => {
    if (!sheetId || autoResumedRef.current) return;
    autoResumedRef.current = true;
    resumeQueuedJobs(sheetId, {
      getJobs,
      getColumnMeta,
      setJobStatus,
      // Endpoint, cloud-endpoint, and on-device models are keyless with
      // respect to OpenRouter — for resume policy they behave like local ones.
      isLocalModel: (m) => isLocalModel(m) || isEndpointModel(m) || isCloudModel(m),
      hasKey: () => getStoredKey() !== null,
      budgetRemaining: () => remaining(getBudget()),
      shouldStop: () => aiStopRef.current, // the user stopped a resumed run
      run: (config) => startGeneration(config, false, true),
    })
      .then((paused) => {
        if (paused.length) {
          setBanner({
            kind: 'info',
            text: `Unfinished generation is paused: ${paused.join(', ')}. It resumes when you reopen this sheet.`,
          });
        }
      })
      .catch((err) => {
        setBanner({
          kind: 'error',
          text: `Could not resume generation: ${
            err instanceof Error ? err.message : String(err)
          }`,
        });
      });
  }, [sheetId]);

  // Refresh which columns are empty whenever the AI column dialog opens so
  // blank-sheet guidance reflects current data (or newly imported rows).
  useEffect(() => {
    if (dialog?.kind !== 'ai-column' || !sheetId) return;
    let stale = false;
    getEmptyColumnNames(sheetId)
      .then((names) => {
        if (!stale) setEmptyColumns(names);
      })
      .catch(() => {
        if (!stale) setEmptyColumns([]);
      });
    return () => {
      stale = true;
    };
  }, [dialog?.kind, sheetId]);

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
        <Link href="/" className="btn-secondary inline-block">
          Back to your sheets
        </Link>
      </ErrorScreen>
    );
  }
  if (!meta || !columns) {
    return <p className="p-6 text-sm text-muted">Opening sheet…</p>;
  }

  return (
    <div className="flex h-dvh flex-col">
      {/* The grid below composites its own layers (canvas in a sticky
          scroller); iOS Safari can let those bleed outside the grid's box
          during momentum scrolling. Keep all chrome in a higher stacking
          layer (z-10) and clip the grid subtree (z-0 + overflow-hidden) so
          cells can never paint over the header or banners. */}
      <header className="relative z-10 flex min-h-12 items-center gap-2 border-b border-hairline bg-canvas px-3 py-2 sm:gap-3 sm:px-4">
        <Link
          href="/"
          aria-label="Back to your sheets"
          className="shrink-0 text-sm font-medium text-muted active:text-ink"
        >
          ←<span className="ml-1 hidden sm:inline">Sheets</span>
        </Link>
        <button
          className="min-w-0 flex-1 truncate text-left text-sm font-medium text-ink sm:text-base"
          title="Rename sheet"
          onClick={() => setDialog({ kind: 'rename-sheet' })}
        >
          {meta.name}
        </button>
        <span className="shrink-0 text-xs font-medium tracking-[0.16px] text-muted sm:text-sm">
          {formatCount(totalRows)} rows
        </span>
        <button
          className="btn-primary shrink-0 px-3 py-1.5 text-sm"
          disabled={busy !== null || aiJob !== null}
          onClick={() => void openAiColumn({ kind: 'ai-column' })}
        >
          + AI column
        </button>
        <div className="relative shrink-0" ref={menuRef}>
          <button
            type="button"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="sheet-actions-menu"
            className="btn-inline px-2.5 py-1.5 text-base leading-none"
            onClick={() => setMenuOpen((open) => !open)}
          >
            ⋯
          </button>
          {menuOpen && (
            <div
              id="sheet-actions-menu"
              role="menu"
              aria-label="Sheet actions"
              className="absolute right-0 z-30 mt-1 w-56 border border-hairline bg-canvas p-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                className="block w-full px-2.5 py-2 text-left text-sm text-ink hover:bg-surface-soft disabled:text-border-strong"
                disabled={busy !== null}
                onClick={() => {
                  setMenuOpen(false);
                  void run('add-column', async () => {
                    const name = await addColumn(sheetId);
                    setRevealColumn({ name });
                  });
                }}
              >
                + Add column
              </button>
              <button
                type="button"
                role="menuitem"
                className="block w-full px-2.5 py-2 text-left text-sm text-ink hover:bg-surface-soft disabled:text-border-strong"
                disabled={busy !== null}
                onClick={() => {
                  setMenuOpen(false);
                  void run('add-rows', () => appendRows(sheetId, 100));
                }}
              >
                + Add 100 rows
              </button>
              <div className="my-1 border-t border-hairline" />
              {(['csv', 'xlsx', 'parquet'] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  role="menuitem"
                  className="block w-full px-2.5 py-2 text-left text-sm text-ink hover:bg-surface-soft disabled:text-border-strong"
                  disabled={busy !== null}
                  onClick={() => {
                    setMenuOpen(false);
                    void handleExport(format);
                  }}
                >
                  Export {EXPORT_LABEL[format]}
                </button>
              ))}
              <div className="my-1 border-t border-hairline" />
              <button
                type="button"
                role="menuitem"
                className="block w-full px-2.5 py-2 text-left text-sm text-ink hover:bg-surface-soft"
                onClick={() => {
                  setMenuOpen(false);
                  setGuideOpen(true);
                }}
              >
                How this works
              </button>
              <a
                href="/privacy/"
                data-consent-open=""
                role="menuitem"
                className="block w-full px-2.5 py-2 text-left text-sm text-ink hover:bg-surface-soft"
                onClick={() => setMenuOpen(false)}
              >
                Privacy choices
              </a>
            </div>
          )}
        </div>
      </header>
      {aiJob && (
        <div
          role="status"
          aria-live="polite"
          className="relative z-10 flex items-start justify-between gap-3 bg-signature-cream px-4 py-2 text-sm text-ink"
        >
          <div className="min-w-0">
            <p className="font-medium">
              ✨ Generating &quot;{aiJob.column}&quot;
              {aiJob.progress &&
                ` — ${aiJob.progress.generated}/${aiJob.progress.target} cells`}
            </p>
            {aiJob.progress && (
              <p className="mt-0.5 break-words text-xs text-body sm:text-sm">
                {aiJob.progress.activity}
                {aiJob.progress.budgetLimit === null || aiJob.progress.budgetUsed === null
                  ? isLocalModel(aiJob.model)
                    ? ' · running on this device'
                    : isEndpointModel(aiJob.model)
                      ? ' · running on your local server'
                      : isCloudModel(aiJob.model)
                        ? ' · running via your cloud endpoint'
                        : ''
                  : ` · ${Math.max(
                      0,
                      aiJob.progress.budgetLimit - aiJob.progress.budgetUsed,
                    )} of ${aiJob.progress.budgetLimit} free requests left today`}
              </p>
            )}
          </div>
          <button
            className="shrink-0 font-medium underline"
            onClick={() => {
              // Stop cleanly AND abort the in-flight request, so stopping
              // doesn't wait for a slow or hung completion to return.
              aiStopRef.current = true;
              aiAbortRef.current?.abort();
            }}
          >
            Stop
          </button>
        </div>
      )}
      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`relative z-10 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm ${
            banner.kind === 'error'
              ? 'bg-signature-cream font-medium text-signature-coral'
              : 'bg-signature-mint text-signature-forest'
          }`}
        >
          <span className="min-w-0 flex-1 basis-52">{banner.text}</span>
          <span className="flex shrink-0 items-center gap-3">
            {banner.retry && (
              <button
                className="font-medium underline"
                disabled={aiJob !== null}
                onClick={() => {
                  const retry = banner.retry;
                  if (retry) void startGeneration({ ...retry, overwrite: false }, false);
                }}
              >
                Generate again
              </button>
            )}
            <button className="font-medium underline" onClick={() => setBanner(null)}>
              Dismiss
            </button>
          </span>
        </div>
      )}
      <div className="relative z-0 min-h-0 flex-1 overflow-hidden">
        <SheetGrid
          sheetId={sheetId}
          columns={columns}
          columnMeta={columnMeta}
          totalRows={totalRows}
          dataVersion={dataVersion}
          revealColumn={revealColumn}
          onRenameColumn={(name) => setDialog({ kind: 'rename-column', name })}
          onDropColumn={(name) => setDialog({ kind: 'drop-column', name })}
          onConfigureAI={(name) =>
            void openAiColumn({ kind: 'ai-column', existingName: name })
          }
          onViewPrompt={(column, rowId) =>
            setDialog({ kind: 'view-prompt', column, rowId })
          }
          onSheetMutated={async () => {
            await refresh();
            setDataVersion((v) => v + 1);
          }}
          onError={(text) => setBanner({ kind: 'error', text })}
          onNotice={(text) => setBanner({ kind: 'info', text })}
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
          emptyColumns={emptyColumns}
          preset={dialog.preset}
          existing={(() => {
            if (!dialog.existingName) return null;
            const m = columnMeta.find(
              (c) => c.name === dialog.existingName && c.kind === 'ai',
            );
            return m
              ? { column: m.name, template: m.prompt ?? '', model: m.model ?? '' }
              : { column: dialog.existingName, template: '', model: '' };
          })()}
          onConnectOpenRouter={(draft) => {
            if (dialog.existingName) {
              // Editing an existing column: come back to the sheet itself.
              void startConnect(`/sheet/?id=${sheetId}`);
              return;
            }
            if (draft.template.trim()) {
              // Keep whatever prompt/name is in the dialog across OAuth.
              saveDialogDraft(draft);
            } else {
              // Never let an abandoned earlier attempt's draft win over the
              // starter preset or a fresh dialog on return.
              clearDialogDraft();
            }
            const params = new URLSearchParams({ id: sheetId, ai: '1' });
            if (!draft.template.trim() && dialog.preset?.starterId) {
              params.set('starter', dialog.preset.starterId);
            }
            void startConnect(`/sheet/?${params.toString()}`);
          }}
          onSubmit={(config) => startGeneration(config, !dialog.existingName)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'view-prompt' && (
        <PromptDialog
          sheetId={sheetId}
          column={dialog.column}
          rowId={dialog.rowId}
          onClose={() => setDialog(null)}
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
      {guideOpen && <GuidedTour onClose={() => setGuideOpen(false)} />}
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
