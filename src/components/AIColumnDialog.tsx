'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { isCloudModel } from '@/lib/ai/cloudEndpoint';
import { isEndpointModel } from '@/lib/ai/endpoint';
import { isLocalModel } from '@/lib/ai/local';
import { rememberModel } from '@/lib/ai/modelPrefs';
import {
  buildStarters,
  type ColumnIdea,
  type ColumnStarter,
  emptyTemplateRefs,
  INDEPENDENT_IDEAS,
  pickStarterSource,
  sheetLooksEmpty,
} from '@/lib/ai/starters';
import { extractRefs } from '@/lib/ai/template';
import type { ColumnInfo } from '@/lib/duckdb/types';
import { getStoredKey } from '@/lib/openrouter/connection';
import { Modal } from './Modal';
import { ModelPicker } from './ModelPicker';

export interface AIColumnConfig {
  column: string;
  template: string;
  model: string;
  batchSize: number;
  overwrite: boolean;
}

const CHIP_CLASS =
  'rounded-xs border border-hairline bg-canvas px-2 py-1 text-xs text-ink hover:bg-surface-strong active:bg-surface-strong aria-pressed:border-info-border aria-pressed:bg-surface-strong';

/**
 * Configure an AI column: pick where AI runs (on-device model, OpenRouter
 * free tier, or a bring-your-own endpoint), then describe the column — either
 * from the meaning of referenced cells in each row, or as a small standalone
 * column with no reference at all.
 */
export function AIColumnDialog({
  columns,
  /** Columns with no non-empty cell; used to guide blank-sheet templates. */
  emptyColumns = [],
  /** Pre-filled values for a new column (e.g. the first-run example starter). */
  preset,
  /** When set, an existing AI column is being edited (name fixed). */
  existing,
  /** OAuth connect that returns to this dialog; falls back to the home link. */
  onConnectOpenRouter,
  onSubmit,
  onCancel,
}: {
  columns: ColumnInfo[];
  emptyColumns?: string[];
  preset?: { name: string; template: string; note?: string } | null;
  existing?: { column: string; template: string; model: string } | null;
  onConnectOpenRouter?: (draft: { name: string; template: string }) => void;
  onSubmit: (config: AIColumnConfig) => void;
  onCancel: () => void;
}) {
  const hasKey = useMemo(() => getStoredKey() !== null, []);
  const [name, setName] = useState(existing?.column ?? preset?.name ?? '');
  const [template, setTemplate] = useState(existing?.template ?? preset?.template ?? '');
  const templateRef = useRef<HTMLTextAreaElement>(null);
  const [model, setModel] = useState(existing?.model ?? '');
  // Unmetered providers start batched (20 rows per request, with automatic
  // single-row fallback if the context is tight); OpenRouter's meter prefers 10.
  const [batchSize, setBatchSize] = useState(
    existing &&
      (isLocalModel(existing.model) ||
        isEndpointModel(existing.model) ||
        isCloudModel(existing.model))
      ? 20
      : 10,
  );
  const [overwrite, setOverwrite] = useState(false);
  const [sourceColumn, setSourceColumn] = useState(() => {
    const refs = extractRefs(existing?.template ?? preset?.template ?? '');
    if (refs[0] && columns.some((c) => c.name === refs[0])) return refs[0];
    return pickStarterSource(columns) ?? columns[0]?.name ?? '';
  });

  const effectiveSource = columns.some((c) => c.name === sourceColumn)
    ? sourceColumn
    : (pickStarterSource(columns) ?? columns[0]?.name ?? '');
  const starters = useMemo(
    () => buildStarters(columns, effectiveSource),
    [columns, effectiveSource],
  );

  const refs = extractRefs(template);
  const knownNames = columns.map((c) => c.name);
  const knownColumns = new Set(knownNames);
  const unknownRefs = refs.filter((r) => !knownColumns.has(r));
  const emptyRefs = emptyTemplateRefs(template, knownNames, emptyColumns);
  const allColumnsEmpty = sheetLooksEmpty(columns, emptyColumns);
  const nameTaken = !existing && knownColumns.has(name.trim()) && name.trim() !== '';

  // Move focus to the prompt after picking a starter, unless the user has
  // already moved on to another field in the dialog (don't steal focus).
  const focusTemplate = () => {
    requestAnimationFrame(() => {
      const el = templateRef.current;
      if (!el) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== el &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT')
      ) {
        return;
      }
      el.focus();
    });
  };

  const applyStarter = (starter: ColumnStarter) => {
    setTemplate(starter.template);
    if (!existing) {
      setName((current) => (current.trim() === '' ? starter.columnName : current));
    }
    focusTemplate();
  };

  const applyIdea = (idea: ColumnIdea) => {
    setTemplate(idea.template);
    if (!existing) {
      setName((current) => (current.trim() === '' ? idea.columnName : current));
    }
    focusTemplate();
  };

  const changeSourceColumn = (next: string) => {
    const previous = refs[0] ?? effectiveSource;
    setSourceColumn(next);
    if (previous && previous !== next) {
      setTemplate((current) => current.replaceAll(`{{${previous}}}`, `{{${next}}}`));
    }
  };

  const insertReference = (columnName: string) => {
    const token = `{{${columnName}}}`;
    const el = templateRef.current;
    if (!el) {
      setTemplate((t) => `${t}${token}`);
      return;
    }
    const start = el.selectionStart ?? template.length;
    const end = el.selectionEnd ?? template.length;
    setTemplate(`${template.slice(0, start)}${token}${template.slice(end)}`);
    setSourceColumn(columnName);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const unmeteredSelected =
    isLocalModel(model) || isEndpointModel(model) || isCloudModel(model);
  const prevUnmeteredRef = useRef(unmeteredSelected);
  useEffect(() => {
    if (prevUnmeteredRef.current !== unmeteredSelected) {
      prevUnmeteredRef.current = unmeteredSelected;
      setBatchSize(unmeteredSelected ? 20 : 10);
    }
  }, [unmeteredSelected]);

  const modelAvailable = model !== '' && (unmeteredSelected || hasKey);
  const canSubmit =
    modelAvailable &&
    name.trim() !== '' &&
    !nameTaken &&
    template.trim() !== '' &&
    unknownRefs.length === 0 &&
    emptyRefs.length === 0;

  const promptReadsRefs =
    refs.length > 0 && unknownRefs.length === 0 && emptyRefs.length === 0;

  return (
    <Modal
      title={existing ? `AI column "${existing.column}"` : 'New AI column'}
      onClose={onCancel}
    >
      <form
        className="mt-4 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSubmit) return;
          rememberModel(model);
          onSubmit({
            column: name.trim(),
            template: template.trim(),
            model,
            batchSize,
            overwrite,
          });
        }}
      >
        {!existing && preset?.note && (
          <p className="rounded-sm border border-info-border bg-surface-soft px-3 py-2 text-sm text-body">
            {preset.note}
          </p>
        )}

        <section aria-labelledby="ai-model-step">
          <p id="ai-model-step" className="mb-2 text-sm font-medium text-ink">
            <span className="text-muted">Step 1 · </span>Choose where AI runs
          </p>
          <ModelPicker
            model={model}
            onChange={setModel}
            hasKey={hasKey}
            onConnectOpenRouter={
              onConnectOpenRouter
                ? () => onConnectOpenRouter({ name, template })
                : undefined
            }
          />
        </section>

        <section aria-labelledby="ai-column-step" className="space-y-4">
          <p id="ai-column-step" className="text-sm font-medium text-ink">
            <span className="text-muted">Step 2 · </span>
            {existing ? 'Describe the column' : 'Describe the new column'}
          </p>

          <div className="space-y-2.5 rounded-sm border border-hairline bg-surface-soft/50 p-3">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium uppercase tracking-[0.12em] text-muted">
                  From cells in each row
                </span>
                {columns.length > 0 && (
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Source
                    <select
                      aria-label="Source column"
                      value={effectiveSource}
                      onChange={(e) => changeSourceColumn(e.target.value)}
                      className="rounded-sm border border-hairline bg-canvas px-1.5 py-1 text-xs text-ink focus:border-info-border focus:outline-none"
                    >
                      {columns.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {columns.length > 0 ? (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {starters.map((starter) => (
                      <button
                        type="button"
                        key={starter.id}
                        onClick={() => applyStarter(starter)}
                        aria-pressed={template === starter.template}
                        className={CHIP_CLASS}
                      >
                        {starter.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-muted">
                    Starter prompts read the selected column in each row — the model
                    answers from the meaning of those cells.
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted">
                  This sheet has no columns yet. Add or import data, or generate a
                  standalone column below.
                </p>
              )}
            </div>

            <div className="space-y-1.5 border-t border-hairline pt-2.5">
              <span className="block text-xs font-medium uppercase tracking-[0.12em] text-muted">
                No reference — standalone
              </span>
              <div className="flex flex-wrap gap-1.5">
                {INDEPENDENT_IDEAS.map((idea) => (
                  <button
                    type="button"
                    key={idea.id}
                    onClick={() => applyIdea(idea)}
                    aria-pressed={template === idea.template}
                    className={CHIP_CLASS}
                  >
                    {idea.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted">
                {
                  "No {{column}} reference: each cell comes from the model's own knowledge — handy for a small standalone column like test data, names, or ideas."
                }
              </p>
            </div>

            {columns.length > 0 && allColumnsEmpty && (
              <p className="text-xs text-muted">
                This sheet has no data yet. Starter templates read from your first column
                — import or paste rows first, or pick a No reference idea (for example
                “Name one large world city.”).
              </p>
            )}
          </div>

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
              {'What should each cell contain? Reference other columns as {{column}}.'}
            </span>
            <textarea
              ref={templateRef}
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
                Unknown column{unknownRefs.length > 1 ? 's' : ''}:{' '}
                {unknownRefs.join(', ')}
              </span>
            )}
            {emptyRefs.length > 0 && (
              <span
                role="alert"
                className="mt-1 block text-sm font-medium text-signature-coral"
              >
                {emptyRefs.length === 1
                  ? `Column ${emptyRefs[0]} is`
                  : `Columns ${emptyRefs.join(', ')} are`}{' '}
                {
                  'empty on this sheet, so generation would skip every row. Import or paste data first, or rewrite the prompt to make a list without {{column}} references.'
                }
              </span>
            )}
            {template.trim() !== '' && refs.length === 0 && (
              <span className="mt-1 block text-xs text-muted">
                No column reference — each cell is generated from the model&apos;s own
                knowledge, one distinct value per row.
              </span>
            )}
            {promptReadsRefs && (
              <span className="mt-1 block text-xs text-muted">
                Reads {refs.map((r) => `{{${r}}}`).join(', ')} from each row.
              </span>
            )}
            {columns.length > 0 && (
              <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-muted">
                <span>Available — click to insert:</span>
                {columns.map((c) => (
                  <button
                    type="button"
                    key={c.name}
                    onClick={() => insertReference(c.name)}
                    title={`Insert {{${c.name}}}`}
                    className="rounded-xs border border-hairline bg-surface-soft px-1.5 py-0.5 font-mono text-xs text-ink hover:bg-surface-strong active:bg-surface-strong"
                  >
                    {`{{${c.name}}}`}
                  </button>
                ))}
              </span>
            )}
          </label>
        </section>

        <details
          open={Boolean(existing)}
          className="rounded-sm border border-hairline bg-surface-soft/40 p-3"
        >
          <summary className="cursor-pointer text-sm font-medium text-ink">
            Advanced options — rows per request &amp; regeneration
          </summary>
          <div className="mt-3 flex flex-wrap items-center gap-4">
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
        </details>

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
