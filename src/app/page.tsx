'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeShowcase } from '@/components/HomeShowcase';
import { ImportDropzone, type ImportDropzoneHandle } from '@/components/ImportDropzone';
import { ConfirmDialog, TextPromptDialog } from '@/components/Modal';
import { OpenRouterCard } from '@/components/OpenRouterCard';
import { PasteTableDialog } from '@/components/PasteTableDialog';
import { StorageMeter } from '@/components/StorageMeter';
import { buildBackupZip, parseBackupZip } from '@/lib/backup';
import {
  createSheet,
  deleteSheet,
  type EngineMode,
  exportSheet,
  getColumnMeta,
  getEngineMode,
  getJobs,
  getValidations,
  importBackupSheet,
  importFile,
  listSheets,
  renameSheet,
  subscribeEngineIssues,
} from '@/lib/duckdb/engine';
import type { SheetInfo } from '@/lib/duckdb/types';
import {
  DEFAULT_EXAMPLE,
  type ExampleTemplate,
  exampleTemplateFile,
} from '@/lib/exampleTemplates';
import { downloadBytes, formatBytes, formatCount } from '@/lib/format';

export default function HomePage() {
  const router = useRouter();
  const [sheets, setSheets] = useState<SheetInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<EngineMode>('persistent');
  const [refreshToken, setRefreshToken] = useState(0);
  const [dialog, setDialog] = useState<
    | { kind: 'rename'; id: string; name: string }
    | { kind: 'delete'; id: string; name: string }
    | null
  >(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const dropzoneRef = useRef<ImportDropzoneHandle>(null);

  const refresh = useCallback(async () => {
    try {
      setSheets(await listSheets());
      setMode(await getEngineMode());
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Asynchronous storage failures (a background flush that couldn't write)
  // have no awaiting caller; surface them here.
  useEffect(() => subscribeEngineIssues(setError), []);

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

  const handleImport = (files: File[]) =>
    run('import', async () => {
      const created: string[] = [];
      for (const file of files) created.push(...(await importFile(file)));
      // A new sheet's contents live on its own page — staying on the home
      // list (below the fold) made "New blank sheet" and "Import" look like
      // they did nothing.
      if (created.length > 0) router.push(`/sheet/?id=${created[0]}`);
    });

  // First run without hunting for a file: create a fresh example sheet and
  // open it with the matching starter pre-filled in the AI column dialog.
  const openTemplate = (
    template: ExampleTemplate,
    busyLabel = `example-${template.id}`,
  ) =>
    run(busyLabel, async () => {
      const existing = await listSheets();
      const names = new Set(existing.map((s) => s.name));
      let name = template.sheetName;
      for (let n = 2; names.has(name); n++) name = `${template.sheetName} ${n}`;
      const [id] = await importFile(exampleTemplateFile(template, name));
      router.push(`/sheet/?id=${id}&example=${template.id}`);
    });
  const handleExample = () => openTemplate(DEFAULT_EXAMPLE, 'example');

  const handleBackup = () =>
    run('backup', async () => {
      const all = await listSheets();
      if (!all.length) throw new Error('Nothing to back up yet');
      const entries = [];
      for (const [index, sheet] of all.entries()) {
        // Serializing a large sheet takes a while; show which one we're on.
        setBusy(`backup ${index + 1}/${all.length}`);
        entries.push({
          id: sheet.id,
          name: sheet.name,
          parquet: await exportSheet(sheet.id, 'parquet', { includeRowKey: true }),
          createdAt: sheet.createdAt,
          updatedAt: sheet.updatedAt,
          columns: await getColumnMeta(sheet.id),
          jobs: await getJobs(sheet.id),
          validations: await getValidations(sheet.id),
        });
      }
      const zip = buildBackupZip(entries, new Date().toISOString());
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBytes(zip, `brain-cells-backup-${stamp}.zip`, 'application/zip');
    });

  const handleRestore = (file: File) =>
    run('restore', async () => {
      const entries = parseBackupZip(new Uint8Array(await file.arrayBuffer()));
      for (const entry of entries) {
        await importBackupSheet(entry);
      }
    });

  const spines = [
    'border-accent-cobalt',
    'border-accent-tangerine',
    'border-accent-lime',
    'border-accent-magenta',
    'border-accent-sunshine',
  ];

  return (
    <>
      {/* Ticker strip — the loudest first impression, ink on fixed sunshine */}
      <div className="overflow-hidden border-b-2 border-ink bg-[#ffc93c] text-[#1a1a1a]">
        <div className="marquee flex whitespace-nowrap py-2">
          {[0, 1].map((dup) => (
            <span
              key={dup}
              aria-hidden={dup === 1}
              className="flex shrink-0 items-center text-[11px] font-medium uppercase tracking-[0.28em]"
            >
              {['a', 'b', 'c', 'd'].map((seg) => (
                <span key={seg} className="flex items-center">
                  <span className="px-6">Local-first</span>
                  <span aria-hidden>◆</span>
                  <span className="px-6">No accounts</span>
                  <span aria-hidden>◆</span>
                  <span className="px-6">No servers</span>
                  <span aria-hidden>◆</span>
                  <span className="px-6">On-device AI by default</span>
                  <span aria-hidden>◆</span>
                </span>
              ))}
            </span>
          ))}
        </div>
      </div>

      {/* Masthead */}
      <nav className="border-b border-hairline bg-canvas">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
          <span className="text-lg font-medium tracking-[-0.01em] text-ink">
            Brain Cells
          </span>
          <span className="hidden text-[11px] font-medium uppercase tracking-[0.22em] text-muted sm:block">
            Free · Open source · Local-first
          </span>
        </div>
      </nav>

      <main>
        {/* Alerts */}
        {(((mode === 'memory' || mode === 'locked') && sheets !== null) || error) && (
          <div className="mx-auto max-w-6xl px-6 pt-6">
            {mode === 'memory' && sheets !== null && (
              <p
                role="alert"
                className="mb-3 border-l-4 border-signature-mustard bg-signature-cream p-4 text-sm text-ink"
              >
                This browser doesn't support persistent local storage (OPFS), so sheets
                will not survive closing the tab. Use a recent Chrome, Edge, Firefox, or
                Safari.
              </p>
            )}
            {mode === 'locked' && sheets !== null && (
              <p
                role="alert"
                className="mb-3 border-l-4 border-signature-mustard bg-signature-cream p-4 text-sm font-medium text-ink"
              >
                Brain Cells is already open in another tab, which owns this browser's
                sheet storage. Anything you do in this tab will NOT be saved. Close the
                other tab and reload this one to work here.
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="mb-3 border-l-4 border-signature-coral bg-signature-cream p-4 text-sm font-medium text-signature-coral"
              >
                {error}
              </p>
            )}
          </div>
        )}

        {/* Hero */}
        <header className="mx-auto max-w-6xl px-6 pt-12 pb-8 md:pt-16 md:pb-10">
          <div className="max-w-4xl">
            <p className="text-[11px] font-medium uppercase tracking-[0.28em] text-muted">
              <span className="mr-2 inline-block h-2 w-2 translate-y-px bg-accent-cobalt" />
              Free &amp; open-source AI spreadsheet
            </p>
            <h1 className="mt-5 text-[clamp(44px,8vw,104px)] font-light leading-[0.98] tracking-[-0.02em] text-ink">
              The spreadsheet
              <br />
              that{' '}
              <span className="box-decoration-clone bg-[#ffc93c] px-3 text-[#1a1a1a]">
                thinks.
              </span>
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-relaxed tracking-[0.16px] text-body">
              Import a CSV, describe a new column in plain English, and free AI models
              fill in every row. No accounts. With an on-device model, your data stays on
              your machine.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <button
                className="btn-primary"
                disabled={busy !== null}
                onClick={handleExample}
              >
                {busy === 'example' ? 'Loading example…' : 'Try an example'}
              </button>
              <button
                className="btn-secondary"
                disabled={busy !== null}
                onClick={() =>
                  run('create', async () => {
                    const id = await createSheet('Untitled sheet');
                    router.push(`/sheet/?id=${id}`);
                  })
                }
              >
                New blank sheet
              </button>
              <button
                className="btn-secondary"
                disabled={busy !== null}
                onClick={() => dropzoneRef.current?.open()}
              >
                Import a file
              </button>
              <button
                className="btn-secondary"
                disabled={busy !== null}
                onClick={() => setPasteOpen(true)}
              >
                Paste a table
              </button>
            </div>
            <p className="mt-5 max-w-xl text-sm leading-relaxed tracking-[0.16px] text-muted">
              <span className="font-medium text-ink">Try an example</span>&nbsp;opens 8
              customer reviews and a quick 4-step guide. A working model is picked for
              you: the default on-device model loads into this browser on first use (~0.3
              GB, temporary cache — no key needed), or use OpenRouter&rsquo;s free tier, a
              local Ollama / LM Studio server (detected automatically), or a free Google
              Gemini or Groq key.
            </p>
            <p className="mt-4 text-[11px] font-medium uppercase tracking-[0.2em] text-muted">
              No sign-up · Works offline · Scales to 100k rows
            </p>
          </div>
        </header>

        {/* Actual app screenshot */}
        <section
          aria-label="Brain Cells in action"
          className="mx-auto max-w-6xl px-6 pb-16 md:pb-20"
        >
          <figure className="border-2 border-ink bg-canvas">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b-2 border-ink bg-[#ffc93c] px-3 py-2 text-[11px] font-medium tracking-[0.18em] text-[#1a1a1a] uppercase">
              <span className="flex items-center gap-2">
                <span className="flex gap-0.5" aria-hidden>
                  {[
                    'bg-[#1a1a1a]',
                    'bg-accent-cobalt',
                    'bg-accent-tangerine',
                    'bg-[#fbfaf7]',
                  ].map((fill) => (
                    <span
                      key={fill}
                      className={`inline-block h-2.5 w-2.5 border border-[#1a1a1a] ${fill}`}
                    />
                  ))}
                </span>
                Actual app · Customer reviews example
              </span>
              <span>8 rows → sentiment column, filled by AI</span>
            </div>
            <Image
              src="/showcase/hero.png"
              alt="Brain Cells open on the 8-row customer reviews example sheet: an AI column has filled a sentiment column reading positive, negative, or mixed for every row."
              width={2400}
              height={1200}
              sizes="(max-width: 1152px) 100vw, 1152px"
              className="block h-auto w-full"
            />
          </figure>
          <figcaption className="mt-3 max-w-3xl text-sm leading-relaxed tracking-[0.16px] text-muted">
            Captured from the real app after one click on Create &amp; generate on the
            example sheet. Open it yourself with Try an example, or swap in your own CSV,
            Excel, or pasted table and describe the column you need.
          </figcaption>
        </section>

        <HomeShowcase busy={busy} onTry={(template) => void openTemplate(template)} />

        {/* Manifesto band — the maximalist color moment (fixed cobalt) */}
        <section className="border-y-2 border-ink bg-[#2d5bff] text-[#fbfaf7]">
          <div className="mx-auto max-w-6xl px-6 py-16">
            <p className="text-[11px] font-medium uppercase tracking-[0.28em] text-[#fbfaf7]/70">
              Why it's different
            </p>
            <div className="mt-8 grid grid-cols-1 gap-px overflow-hidden border border-[#fbfaf7]/25 bg-[#fbfaf7]/25 md:grid-cols-3">
              {[
                {
                  h: 'Runs on your machine',
                  p: 'DuckDB-WASM over OPFS keeps every sheet on-device — 100k rows, fully offline, nothing to upload.',
                },
                {
                  h: 'AI columns in plain English',
                  p: 'Describe a column, reference others as {{name}}, and batched, budget-aware jobs fill each row. Approve a cell to teach the model.',
                },
                {
                  h: 'Free & open source',
                  p: 'Apache-2.0. Run fully on-device with WebLLM, let it auto-detect a local Ollama or LM Studio server, or connect free OpenRouter, Gemini, or Groq models — zero keys required to start.',
                },
              ].map((col) => (
                <div key={col.h} className="bg-[#2d5bff] p-6">
                  <h3 className="text-xl font-normal tracking-[-0.01em]">{col.h}</h3>
                  <p className="mt-2 text-sm leading-relaxed tracking-[0.16px] text-[#fbfaf7]/80">
                    {col.p}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Workspace / dashboard */}
        <section
          id="your-sheets"
          aria-labelledby="your-sheets-heading"
          className="mx-auto max-w-6xl px-6 py-20"
        >
          <div className="flex items-baseline justify-between gap-4">
            <h2
              id="your-sheets-heading"
              className="text-[11px] font-medium uppercase tracking-[0.28em] text-muted"
            >
              Your sheets
            </h2>
            {sheets !== null && sheets.length > 0 && (
              <span className="text-[11px] font-medium uppercase tracking-[0.2em] text-muted">
                {formatCount(sheets.length)} {sheets.length === 1 ? 'sheet' : 'sheets'}
              </span>
            )}
          </div>

          <div className="mt-6 border-t border-ink">
            {sheets === null ? (
              <p className="py-10 text-sm text-muted">Loading your sheets…</p>
            ) : sheets.length === 0 ? (
              <p className="border-b border-hairline py-10 text-sm text-muted">
                No sheets yet. Try the example above, import a file below, or create a
                blank sheet to start.
              </p>
            ) : (
              <ul>
                {sheets.map((sheet, i) => (
                  <li
                    key={sheet.id}
                    className={`flex items-center justify-between gap-4 border-b border-hairline border-l-4 py-4 pl-4 transition-colors hover:bg-surface-soft ${
                      spines[i % spines.length]
                    }`}
                  >
                    <div className="flex min-w-0 items-baseline gap-4">
                      <span className="shrink-0 text-sm font-medium tabular-nums text-border-strong">
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0">
                        <Link
                          href={`/sheet/?id=${sheet.id}`}
                          className="block truncate text-xl font-normal tracking-[-0.01em] text-ink hover:text-link active:text-link-active"
                        >
                          {sheet.name}
                        </Link>
                        <p className="mt-0.5 text-sm tracking-[0.16px] text-muted">
                          {formatCount(sheet.rowCount)} rows ·{' '}
                          {formatBytes(sheet.sizeBytes)}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-2 pr-1">
                      <button
                        className="btn-inline"
                        onClick={() =>
                          setDialog({ kind: 'rename', id: sheet.id, name: sheet.name })
                        }
                      >
                        Rename
                      </button>
                      <button
                        className="btn-inline text-signature-coral"
                        onClick={() =>
                          setDialog({ kind: 'delete', id: sheet.id, name: sheet.name })
                        }
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-8">
            <ImportDropzone
              ref={dropzoneRef}
              onFiles={handleImport}
              busy={busy === 'import'}
            />
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-hairline pt-6">
            <StorageMeter refreshToken={refreshToken} />
            <div className="flex gap-2">
              <button
                className="btn-secondary"
                disabled={busy !== null}
                onClick={handleBackup}
              >
                {busy?.startsWith('backup')
                  ? `Preparing… ${busy.slice('backup'.length).trim()}`
                  : 'Download backup'}
              </button>
              <button
                className="btn-secondary"
                disabled={busy !== null}
                onClick={() => restoreInputRef.current?.click()}
              >
                {busy === 'restore' ? 'Restoring…' : 'Restore backup'}
              </button>
              <input
                ref={restoreInputRef}
                type="file"
                accept=".zip"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) handleRestore(file);
                }}
              />
            </div>
          </div>
        </section>

        {/* OpenRouter band */}
        <section className="mx-auto max-w-6xl px-6 pb-20">
          <OpenRouterCard />
        </section>

        {/* Footer */}
        <footer className="border-t-4 border-accent-cobalt bg-canvas">
          <div className="mx-auto flex max-w-6xl flex-wrap items-end justify-between gap-6 px-6 py-12">
            <div>
              <p className="text-lg font-medium tracking-[-0.01em] text-ink">
                Brain Cells
              </p>
              <p className="mt-2 max-w-md text-sm leading-relaxed tracking-[0.16px] text-muted">
                Open source (Apache-2.0), inspired by Hugging Face AI Sheets. No accounts,
                no server storage. With on-device models your data stays on your machine,
                and cloud models get what you send them. Our website counts page views
                without cookies, and where the law requires it, only if you say yes.
              </p>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <a
                href="/privacy/"
                className="text-[11px] font-medium uppercase tracking-[0.2em] text-ink underline decoration-2 underline-offset-4 hover:text-link"
              >
                Privacy
              </a>
              <a
                href="/privacy/"
                data-consent-open=""
                className="text-[11px] font-medium uppercase tracking-[0.2em] text-ink underline decoration-2 underline-offset-4 hover:text-link"
              >
                Privacy choices
              </a>
              <a
                href="https://github.com/ngoldbla/braincells"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] font-medium uppercase tracking-[0.2em] text-ink underline decoration-2 underline-offset-4 hover:text-link"
              >
                View source on GitHub
              </a>
            </div>
          </div>
        </footer>
      </main>

      {pasteOpen && (
        <PasteTableDialog
          onCancel={() => setPasteOpen(false)}
          onSubmit={(file) => {
            setPasteOpen(false);
            handleImport([file]);
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <TextPromptDialog
          title="Rename sheet"
          initialValue={dialog.name}
          submitLabel="Rename"
          onSubmit={(name) => {
            setDialog(null);
            run('rename', () => renameSheet(dialog.id, name));
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title="Delete sheet"
          message={`Delete "${dialog.name}"? This cannot be undone — consider downloading a backup first.`}
          confirmLabel="Delete sheet"
          onConfirm={() => {
            setDialog(null);
            run('delete', () => deleteSheet(dialog.id));
          }}
          onCancel={() => setDialog(null)}
        />
      )}
    </>
  );
}
