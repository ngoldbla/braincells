'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ImportDropzone } from '@/components/ImportDropzone';
import { OpenRouterCard } from '@/components/OpenRouterCard';
import { StorageMeter } from '@/components/StorageMeter';
import { buildBackupZip, parseBackupZip } from '@/lib/backup';
import {
  createSheet,
  deleteSheet,
  exportSheet,
  importBackupSheet,
  importFile,
  isPersistent,
  listSheets,
  renameSheet,
} from '@/lib/duckdb/engine';
import type { SheetInfo } from '@/lib/duckdb/types';
import { downloadBytes, formatBytes, formatCount } from '@/lib/format';

export default function HomePage() {
  const [sheets, setSheets] = useState<SheetInfo[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [persistent, setPersistent] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      setSheets(await listSheets());
      setPersistent(await isPersistent());
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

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

  const handleImport = (files: File[]) =>
    run('import', async () => {
      for (const file of files) await importFile(file);
    });

  const handleBackup = () =>
    run('backup', async () => {
      const all = await listSheets();
      if (!all.length) throw new Error('Nothing to back up yet');
      const entries = [];
      for (const sheet of all) {
        entries.push({
          id: sheet.id,
          name: sheet.name,
          parquet: await exportSheet(sheet.id, 'parquet', { includeRowKey: true }),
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
        await importBackupSheet(entry.name, entry.parquet);
      }
    });

  return (
    <main className="mx-auto max-w-4xl px-6 py-10">
      <header className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight text-stone-900">Brain Cells</h1>
        <p className="mt-1 text-stone-500">
          The free, local-first AI spreadsheet. Your data lives in this browser — we never
          see it, so back it up.
        </p>
      </header>

      {!persistent && sheets !== null && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          This browser doesn't support persistent local storage (OPFS), so sheets will not
          survive closing the tab. Use a recent Chrome, Edge, Firefox, or Safari.
        </p>
      )}

      {error && (
        <p className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>
      )}

      <div className="space-y-6">
        <ImportDropzone onFiles={handleImport} busy={busy === 'import'} />

        <section className="rounded-xl border border-stone-200 bg-white">
          <div className="flex items-center justify-between border-b border-stone-100 px-5 py-3">
            <h2 className="font-semibold text-stone-800">Your sheets</h2>
            <button
              className="rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700"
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

          {sheets === null ? (
            <p className="px-5 py-8 text-sm text-stone-400">Loading your sheets…</p>
          ) : sheets.length === 0 ? (
            <p className="px-5 py-8 text-sm text-stone-400">
              No sheets yet. Import a file above or create a blank sheet.
            </p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {sheets.map((sheet) => (
                <li
                  key={sheet.id}
                  className="flex items-center justify-between gap-4 px-5 py-3"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/sheet/?id=${sheet.id}`}
                      className="truncate font-medium text-stone-800 hover:underline"
                    >
                      {sheet.name}
                    </Link>
                    <p className="text-xs text-stone-400">
                      {formatCount(sheet.rowCount)} rows · {formatBytes(sheet.sizeBytes)}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2 text-sm">
                    <button
                      className="rounded border border-stone-200 px-2 py-1 hover:bg-stone-50"
                      onClick={() => {
                        const name = prompt('Rename sheet', sheet.name);
                        if (name?.trim()) {
                          run('rename', () => renameSheet(sheet.id, name.trim()));
                        }
                      }}
                    >
                      Rename
                    </button>
                    <button
                      className="rounded border border-stone-200 px-2 py-1 text-red-700 hover:bg-red-50"
                      onClick={() => {
                        if (
                          confirm(
                            `Delete "${sheet.name}"? This cannot be undone — consider downloading a backup first.`,
                          )
                        ) {
                          run('delete', () => deleteSheet(sheet.id));
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 px-5 py-3">
            <StorageMeter refreshToken={refreshToken} />
            <div className="flex gap-2 text-sm">
              <button
                className="rounded-lg border border-stone-300 px-3 py-1.5 hover:bg-stone-50"
                disabled={busy !== null}
                onClick={handleBackup}
              >
                {busy === 'backup' ? 'Preparing…' : 'Download backup'}
              </button>
              <button
                className="rounded-lg border border-stone-300 px-3 py-1.5 hover:bg-stone-50"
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

      <footer className="mt-10 text-xs text-stone-400">
        Open source (Apache-2.0), inspired by Hugging Face AI Sheets. No accounts, no
        server storage — everything stays on your machine.
      </footer>
    </main>
  );
}
