'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { getBudget, remaining } from '@/lib/ai/budget';
import { extractRefs } from '@/lib/ai/template';
import type { ColumnInfo } from '@/lib/duckdb/types';
import { listFreeModels, type OpenRouterModel } from '@/lib/openrouter/client';
import { getStoredKey } from '@/lib/openrouter/connection';
import { Modal } from './Modal';

const LAST_MODEL_KEY = 'braincells.ai.lastModel';

export interface AIColumnConfig {
  column: string;
  template: string;
  model: string;
  batchSize: number;
  overwrite: boolean;
}

/**
 * Configure an AI column (PRD G6/R9/R12): name it, describe it in natural
 * language with {{column}} references, pick a :free model, generate.
 */
export function AIColumnDialog({
  columns,
  /** When set, an existing AI column is being edited (name fixed). */
  existing,
  onSubmit,
  onCancel,
}: {
  columns: ColumnInfo[];
  existing?: { column: string; template: string; model: string } | null;
  onSubmit: (config: AIColumnConfig) => void;
  onCancel: () => void;
}) {
  const hasKey = useMemo(() => getStoredKey() !== null, []);
  const [name, setName] = useState(existing?.column ?? '');
  const [template, setTemplate] = useState(existing?.template ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [batchSize, setBatchSize] = useState(10);
  const [overwrite, setOverwrite] = useState(false);
  const [models, setModels] = useState<OpenRouterModel[] | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasKey) return;
    let stale = false;
    listFreeModels()
      .then((list) => {
        if (stale) return;
        setModels(list);
        setModel((current) => {
          if (current) return current;
          let last: string | null = null;
          try {
            last = localStorage.getItem(LAST_MODEL_KEY);
          } catch {}
          if (last && list.some((m) => m.id === last)) return last;
          return list[0]?.id ?? '';
        });
      })
      .catch((err) => {
        if (!stale) {
          setModelError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      stale = true;
    };
  }, [hasKey]);

  const budget = getBudget();
  const refs = extractRefs(template);
  const knownColumns = new Set(columns.map((c) => c.name));
  const unknownRefs = refs.filter((r) => !knownColumns.has(r));
  const nameTaken = !existing && knownColumns.has(name.trim()) && name.trim() !== '';
  const canSubmit =
    hasKey &&
    name.trim() !== '' &&
    !nameTaken &&
    template.trim() !== '' &&
    model !== '' &&
    unknownRefs.length === 0;

  if (!hasKey) {
    return (
      <Modal title="AI column" onClose={onCancel}>
        <p className="mt-2 text-sm text-body">
          AI columns run through OpenRouter&apos;s free models, and no key is connected
          yet.
        </p>
        <p className="mt-3 text-sm">
          <Link href="/" className="text-link underline active:text-link-active">
            Connect OpenRouter on the home page
          </Link>{' '}
          <span className="text-muted">— one click, no account with us.</span>
        </p>
        <div className="mt-4 flex justify-end">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Close
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={existing ? `AI column "${existing.column}"` : 'New AI column'}
      onClose={onCancel}
    >
      <form
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSubmit) return;
          try {
            localStorage.setItem(LAST_MODEL_KEY, model);
          } catch {}
          onSubmit({
            column: name.trim(),
            template: template.trim(),
            model,
            batchSize,
            overwrite,
          });
        }}
      >
        {!existing && (
          <label className="block">
            <span className="mb-1 block text-sm text-muted">Column name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="sentiment"
              className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
            />
            {nameTaken && (
              <span className="mt-1 block text-sm text-signature-coral">
                A column with this name already exists.
              </span>
            )}
          </label>
        )}

        <label className="block">
          <span className="mb-1 block text-sm text-muted">
            What should each cell contain? Reference other columns as {'{{column}}'}.
          </span>
          <textarea
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            rows={4}
            placeholder={
              columns[0]
                ? `Classify the sentiment of {{${columns[0].name}}} as positive, negative, or mixed.`
                : 'Classify the sentiment of {{comment}} as positive, negative, or mixed.'
            }
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
          />
          {unknownRefs.length > 0 && (
            <span className="mt-1 block text-sm text-signature-coral">
              Unknown column{unknownRefs.length > 1 ? 's' : ''}: {unknownRefs.join(', ')}
            </span>
          )}
          {columns.length > 0 && (
            <span className="mt-1 block text-sm text-muted">
              Available: {columns.map((c) => c.name).join(', ')}
            </span>
          )}
        </label>

        <div>
          <span className="mb-1 block text-sm text-muted">Model (free tier)</span>
          {modelError ? (
            <span className="block text-sm text-signature-coral">{modelError}</span>
          ) : (
            <select
              aria-label="Model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
            >
              {models === null && <option value="">Loading models…</option>}
              {models?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.id}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-body">
            <span className="text-muted">Rows per request</span>
            <select
              value={batchSize}
              onChange={(e) => setBatchSize(Number(e.target.value))}
              className="rounded-sm border border-hairline bg-canvas px-2 py-1 text-sm text-ink focus:border-info-border focus:outline-none"
            >
              {[1, 5, 10, 20].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label
            className="flex items-center gap-2 text-sm text-body"
            title="Cells you marked as correct are never regenerated"
          >
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(e) => setOverwrite(e.target.checked)}
            />
            Regenerate filled cells (keeps validated ones)
          </label>
        </div>

        <p className="text-sm text-muted">
          {remaining(budget)} of {budget.limit} free requests left today. Batching{' '}
          {batchSize} rows per request stretches them further.
        </p>

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            {existing ? 'Save & generate' : 'Create & generate'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
