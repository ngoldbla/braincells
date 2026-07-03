'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ImportDropzone } from '@/components/ImportDropzone';
import { ConfirmDialog, TextPromptDialog } from '@/components/Modal';
import { OpenRouterCard } from '@/components/OpenRouterCard';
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
import { downloadBytes, formatBytes, formatCount } from '@/lib/format';

export default function HomePage() {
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
  const restoreInputRef = useRef<HTMLInputElement>(null);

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
      for (const file of files) await importFile(file);
    });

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

  return (
    <>
      <nav className="border-b border-hairline bg-canvas">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-6">
          <span className="text-base font-medium text-ink">Brain Cells</span>
          <span className="text-sm text-muted">Free · Open source · Local-first</span>
        </div>
      </nav>

      <main className="mx-auto max-w-4xl px-6 pb-24">
        <header className="py-24">
          <h1 className="text-[40px] leading-[1.2] font-normal text-ink">
            The free, local-first AI spreadsheet.
          </h1>
          <p className="mt-4 max-w-2xl text-xl leading-normal font-normal text-muted">
            Your data lives in this browser — we never see it, so back it up.
          </p>
          <div className="mt-8">
            <button
              className="btn-primary"
              disabled={busy !== null}
              onClick={() =>
                run('create', async () => {
                  await createSheet('Untitled sheet');
                })
              }
            >
              New blank sheet
            </button>
          </div>
        </header>

        {mode === 'memory' && sheets !== null && (
          <p
            role="alert"
            className="mb-6 rounded-md bg-signature-cream p-4 text-sm text-ink"
          >
            This browser doesn't support persistent local storage (OPFS), so sheets will
            not survive closing the tab. Use a recent Chrome, Edge, Firefox, or Safari.
          </p>
        )}

        {mode === 'locked' && sheets !== null && (
          <p
            role="alert"
            className="mb-6 rounded-md bg-signature-cream p-4 text-sm font-medium text-ink"
          >
            Brain Cells is already open in another tab, which owns this browser's sheet
            storage. Anything you do in this tab will NOT be saved. Close the other tab
            and reload this one to work here.
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mb-6 rounded-md bg-signature-cream p-4 text-sm font-medium text-signature-coral"
          >
            {error}
          </p>
        )}

        <div className="space-y-12">
          <ImportDropzone onFiles={handleImport} busy={busy === 'import'} />

          <section className="rounded-lg border border-hairline bg-canvas">
            <div className="border-b border-hairline px-6 py-4">
              <h2 className="text-base font-medium text-ink">Your sheets</h2>
            </div>

            {sheets === null ? (
              <p className="px-6 py-10 text-sm text-muted">Loading your sheets…</p>
            ) : sheets.length === 0 ? (
              <p className="px-6 py-10 text-sm text-muted">
                No sheets yet. Import a file above or create a blank sheet.
              </p>
            ) : (
              <ul className="divide-y divide-hairline">
                {sheets.map((sheet) => (
                  <li
                    key={sheet.id}
                    className="flex items-center justify-between gap-4 px-6 py-3"
                  >
                    <div className="min-w-0">
                      <Link
                        href={`/sheet/?id=${sheet.id}`}
                        className="truncate text-sm font-medium text-link active:text-link-active"
                      >
                        {sheet.name}
                      </Link>
                      <p className="mt-0.5 text-sm font-medium tracking-[0.16px] text-muted">
                        {formatCount(sheet.rowCount)} rows ·{' '}
                        {formatBytes(sheet.sizeBytes)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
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

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline px-6 py-4">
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

          <OpenRouterCard />
        </div>

        <footer className="mt-24 border-t border-hairline pt-8 text-sm text-muted">
          Open source (Apache-2.0), inspired by Hugging Face AI Sheets. No accounts, no
          server storage — everything stays on your machine.
        </footer>
      </main>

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
