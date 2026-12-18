'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBudget, remaining } from '@/lib/ai/budget';
import {
  ENDPOINT_HINT_COMMAND,
  ENDPOINT_MODEL_PREFIX,
  endpointModelId,
  getEndpointKey,
  getEndpointUrl,
  isEndpointModel,
  listEndpointModels,
  normalizeEndpointUrl,
  setEndpointKey,
  setEndpointUrl,
} from '@/lib/ai/endpoint';
import {
  detectLocalModelMode,
  isLocalModel,
  LOCAL_MODELS,
  LOCAL_MODELS_F32,
  type LocalModelMode,
} from '@/lib/ai/local';
import {
  buildStarters,
  type ColumnStarter,
  emptyTemplateRefs,
  sheetLooksEmpty,
} from '@/lib/ai/starters';
import { extractRefs } from '@/lib/ai/template';
import type { ColumnInfo } from '@/lib/duckdb/types';
import { isPaidEligible } from '@/lib/openrouter/account';
import {
  isFreeModel,
  listModels,
  modelPriceLabel,
  type OpenRouterModel,
  rankFreeModels,
} from '@/lib/openrouter/client';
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
 * Configure an AI column (PRD G6/R9/R10/R12): name it, describe it in
 * natural language with {{column}} references, pick a model — an OpenRouter
 * :free model, or an on-device WebLLM model that needs no key — generate.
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
  // A credited account (detected from /auth/key on connect) may pick paid
  // models; a free account only sees the :free tier to avoid errors it can't pay past.
  const paidEligible = useMemo(() => isPaidEligible(), []);
  const [name, setName] = useState(existing?.column ?? preset?.name ?? '');
  const [template, setTemplate] = useState(existing?.template ?? preset?.template ?? '');
  const templateRef = useRef<HTMLTextAreaElement>(null);
  const [model, setModel] = useState(existing?.model ?? '');
  // Providers start batched: 20 rows for unmetered local models (Qwen 0.5B
  // returns 20 distinct list values in one request, filling a new 20-row
  // sheet; large batches fall back to single rows if context runs out), 10
  // for OpenRouter to stretch its request budget.
  const [batchSize, setBatchSize] = useState(
    existing && (isLocalModel(existing.model) || isEndpointModel(existing.model))
      ? 20
      : 10,
  );
  const [overwrite, setOverwrite] = useState(false);
  const [models, setModels] = useState<OpenRouterModel[] | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  /** Models a local OpenAI-compatible server (llama.cpp — e.g. Bonsai) has
   * loaded; null while probing or when no server answered. */
  const [endpointModels, setEndpointModels] = useState<string[] | null>(null);
  const [endpointUrl, setEndpointUrlValue] = useState(() => getEndpointUrl());
  const [endpointKey, setEndpointKeyValue] = useState(() => getEndpointKey() ?? '');
  const [endpointStatus, setEndpointStatus] = useState<{
    kind: 'idle' | 'checking' | 'ok' | 'error';
    message: string;
  }>({ kind: 'idle', message: '' });
  // WebGPU capability is async (requestAdapter): 'checking' avoids briefly
  // claiming there's no support while the adapter request is in flight.
  const [localMode, setLocalMode] = useState<LocalModelMode | 'checking'>(() => {
    if (globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY) return 'full';
    if (typeof navigator !== 'undefined' && 'gpu' in navigator) return 'checking';
    return 'none';
  });
  const canUseLocal = localMode === 'full' || localMode === 'f32';
  const localCatalog = localMode === 'f32' ? LOCAL_MODELS_F32 : LOCAL_MODELS;

  useEffect(() => {
    let stale = false;
    detectLocalModelMode().then((mode) => {
      if (!stale) setLocalMode(mode);
    });
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    let stale = false;
    listEndpointModels()
      .then((ids) => {
        if (stale || ids.length === 0) return;
        setEndpointModels(ids);
        // Restore a remembered endpoint model once we know the server has it.
        setModel((current) => {
          let last: string | null = null;
          try {
            last = localStorage.getItem(LAST_MODEL_KEY);
          } catch {}
          if (
            (!current || current === last) &&
            last &&
            isEndpointModel(last) &&
            ids.includes(endpointModelId(last))
          ) {
            return last;
          }
          if (current) return current;
          // No key, no usable WebGPU: the server is the only provider — select it.
          if (!hasKey && localMode !== 'checking' && !canUseLocal && ids[0]) {
            return `${ENDPOINT_MODEL_PREFIX}${ids[0]}`;
          }
          return current;
        });
      })
      .catch(() => {
        // No local server running — the common case, not an error.
      });
    return () => {
      stale = true;
    };
  }, [hasKey, canUseLocal, localMode]);

  useEffect(() => {
    const rememberLast = (): string | null => {
      try {
        return localStorage.getItem(LAST_MODEL_KEY);
      } catch {
        return null;
      }
    };
    if (!hasKey) {
      // Zero-key mode: only on-device models (and a configured local server)
      // are selectable.
      if (canUseLocal) {
        setModel((current) => {
          if (current && localCatalog.some((m) => m.id === current)) return current;
          if (current && isEndpointModel(current)) return current;
          const last = rememberLast();
          if (last && localCatalog.some((m) => m.id === last)) return last;
          return localCatalog[0]?.id ?? '';
        });
      }
      return;
    }
    let stale = false;
    listModels()
      .then((all) => {
        if (stale) return;
        // Free users only see the free tier; credited users get the whole
        // catalog (paid models are gated in the dropdown below). Rank the
        // free list so tool-only/non-text endpoints don't lead and become the
        // default; fall back to the raw free list only if nothing is ranked.
        const rankedFree = rankFreeModels(all.filter(isFreeModel));
        const freeChoices = rankedFree.length ? rankedFree : all.filter(isFreeModel);
        const list = paidEligible
          ? [...freeChoices, ...all.filter((m) => !isFreeModel(m))]
          : freeChoices;
        setModels(list);
        setModel((current) => {
          if (current) return current;
          const last = rememberLast();
          if (
            last &&
            (list.some((m) => m.id === last) ||
              (canUseLocal && localCatalog.some((m) => m.id === last)))
          ) {
            return last;
          }
          // Default to the best-ranked free model so nobody lands on a paid
          // model or a specialized endpoint by accident.
          return list.find(isFreeModel)?.id ?? list[0]?.id ?? '';
        });
      })
      .catch((err) => {
        if (!stale) {
          setModelError(err instanceof Error ? err.message : String(err));
          // The cloud list is unreachable; on-device models still work.
          if (canUseLocal) {
            setModel((current) => (current ? current : (localCatalog[0]?.id ?? '')));
          }
        }
      });
    return () => {
      stale = true;
    };
  }, [hasKey, canUseLocal, paidEligible, localCatalog]);

  // If WebGPU turns out to lack shader-f16, swap an already-selected q4f16
  // model for the 32-bit compatibility one instead of failing at generation.
  useEffect(() => {
    if (!canUseLocal) return;
    setModel((current) =>
      current && isLocalModel(current) && !localCatalog.some((m) => m.id === current)
        ? (localCatalog[0]?.id ?? '')
        : current,
    );
  }, [canUseLocal, localCatalog]);

  const starters = useMemo(() => buildStarters(columns), [columns]);
  const applyStarter = (starter: ColumnStarter) => {
    setTemplate(starter.template);
    if (!existing) {
      setName((current) => (current.trim() === '' ? starter.columnName : current));
    }
    requestAnimationFrame(() => templateRef.current?.focus());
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
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const checkEndpoint = async (urlToCheck: string, keyToUse: string) => {
    let normalized: string;
    try {
      normalized = normalizeEndpointUrl(urlToCheck);
    } catch (err) {
      setEndpointStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    setEndpointUrl(normalized);
    setEndpointKey(keyToUse);
    setEndpointUrlValue(normalized);
    setEndpointKeyValue(keyToUse.trim());
    setEndpointStatus({ kind: 'checking', message: 'Checking server…' });
    try {
      const ids = await listEndpointModels(normalized, fetch, keyToUse.trim() || null);
      if (!ids.length) {
        setEndpointModels(null);
        setEndpointStatus({
          kind: 'error',
          message: 'The server answered, but no models are loaded.',
        });
        return;
      }
      setEndpointModels(ids);
      setEndpointStatus({
        kind: 'ok',
        message: `Connected — found ${ids.length} model${ids.length === 1 ? '' : 's'}.`,
      });
      // An explicit "Save & check server" is the user choosing this server:
      // select its first model, keeping an existing choice if still loaded.
      setModel((current) =>
        isEndpointModel(current) && ids.includes(endpointModelId(current))
          ? current
          : `${ENDPOINT_MODEL_PREFIX}${ids[0]}`,
      );
    } catch (err) {
      setEndpointModels(null);
      setEndpointStatus({
        kind: 'error',
        message: `Could not reach ${normalized} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
  };

  const localSelected = isLocalModel(model);
  const endpointSelected = isEndpointModel(model);
  const unmeteredSelected = localSelected || endpointSelected;
  const prevUnmeteredRef = useRef(unmeteredSelected);
  useEffect(() => {
    if (prevUnmeteredRef.current !== unmeteredSelected) {
      prevUnmeteredRef.current = unmeteredSelected;
      setBatchSize(unmeteredSelected ? 20 : 10);
    }
  }, [unmeteredSelected]);

  const budget = getBudget();
  const freeModels = useMemo(() => (models ?? []).filter(isFreeModel), [models]);
  const paidModels = useMemo(
    () => (models ?? []).filter((m) => !isFreeModel(m)),
    [models],
  );
  const selectedIsPaid = paidModels.some((m) => m.id === model);
  const refs = extractRefs(template);
  const knownColumns = new Set(columns.map((c) => c.name));
  const unknownRefs = refs.filter((r) => !knownColumns.has(r));
  const emptyRefs = emptyTemplateRefs(template, [...knownColumns], emptyColumns);
  const allColumnsEmpty = sheetLooksEmpty(columns, emptyColumns);
  const nameTaken = !existing && knownColumns.has(name.trim()) && name.trim() !== '';
  const canSubmit =
    (hasKey || unmeteredSelected) &&
    name.trim() !== '' &&
    !nameTaken &&
    template.trim() !== '' &&
    model !== '' &&
    unknownRefs.length === 0 &&
    emptyRefs.length === 0;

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
        {!existing && preset?.note && (
          <p className="rounded-sm border border-info-border bg-surface-soft px-3 py-2 text-sm text-body">
            {preset.note}
          </p>
        )}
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

        <div>
          <span className="mb-1 block text-sm text-muted">Start from a template</span>
          <div className="flex flex-wrap gap-1.5">
            {starters.map((starter) => (
              <button
                type="button"
                key={starter.id}
                onClick={() => applyStarter(starter)}
                aria-pressed={template === starter.template}
                className="rounded-xs border border-hairline bg-surface-soft px-2 py-1 text-xs text-ink hover:bg-surface-strong active:bg-surface-strong aria-pressed:border-info-border aria-pressed:bg-surface-strong"
              >
                {starter.label}
              </button>
            ))}
          </div>
          {columns.length > 0 && allColumnsEmpty && (
            <span className="mt-1.5 block text-xs text-muted">
              This sheet has no data yet. Starter templates read from your first column —
              import or paste rows first, or write a list prompt that references no column
              (for example “Name one large world city.”).
            </span>
          )}
        </div>

        <label className="block">
          <span className="mb-1 block text-sm text-muted">
            What should each cell contain? Reference other columns as {'{{column}}'}.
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
              Unknown column{unknownRefs.length > 1 ? 's' : ''}: {unknownRefs.join(', ')}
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
              empty on this sheet, so generation would skip every row. Import or paste
              data first, or rewrite the prompt to make a list without {'{{column}}'}{' '}
              references.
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

        <div>
          <span className="mb-1 block text-sm text-muted">Model</span>
          <select
            aria-label="Model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
          >
            {localMode === 'checking' && (
              <option value="">Checking on-device support…</option>
            )}
            {hasKey && models === null && !modelError && (
              <option value="">Loading models…</option>
            )}
            {canUseLocal && (
              <optgroup label="On this device — no key, nothing leaves the browser">
                {localCatalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(endpointModels?.length ?? 0) > 0 && (
              <optgroup label="Local server — llama.cpp / Ollama / LM Studio, no key">
                {endpointModels?.map((id) => (
                  <option key={id} value={`${ENDPOINT_MODEL_PREFIX}${id}`}>
                    {id} — local server
                  </option>
                ))}
              </optgroup>
            )}
            {freeModels.length > 0 && (
              <optgroup label="OpenRouter (free tier)">
                {freeModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.id}
                  </option>
                ))}
              </optgroup>
            )}
            {paidModels.length > 0 && (
              <optgroup label="OpenRouter (paid — uses your credits)">
                {paidModels.map((m) => {
                  const price = modelPriceLabel(m);
                  return (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                      {price ? ` — ${price}` : ''}
                    </option>
                  );
                })}
              </optgroup>
            )}
          </select>
          {modelError && (
            <span className="mt-1 block text-sm text-signature-coral">
              OpenRouter model list unavailable: {modelError}
            </span>
          )}
          {localMode === 'checking' && !hasKey && (
            <span className="mt-1 block text-sm text-muted">
              Checking whether this browser can run an on-device model…
            </span>
          )}
          {!hasKey && canUseLocal && (
            <span className="mt-1 block text-sm text-muted">
              No OpenRouter key connected — on-device models still work.{' '}
              {onConnectOpenRouter ? (
                <button
                  type="button"
                  onClick={() => onConnectOpenRouter({ name, template })}
                  className="text-link underline active:text-link-active"
                >
                  Connect OpenRouter
                </button>
              ) : (
                <Link href="/" className="text-link underline active:text-link-active">
                  Connect OpenRouter
                </Link>
              )}{' '}
              for the cloud free tier — you&apos;ll come right back here.
            </span>
          )}
          {!hasKey && localMode === 'none' && !(endpointModels?.length ?? 0) && (
            <span className="mt-1 block text-sm text-muted">
              No OpenRouter key connected, and this browser can&apos;t run WebGPU
              on-device models.{' '}
              {onConnectOpenRouter ? (
                <button
                  type="button"
                  onClick={() => onConnectOpenRouter({ name, template })}
                  className="text-link underline active:text-link-active"
                >
                  Connect OpenRouter
                </button>
              ) : (
                <Link href="/" className="text-link underline active:text-link-active">
                  Connect OpenRouter
                </Link>
              )}{' '}
              for the free cloud tier — you&apos;ll come right back here — or configure a
              local server below.
            </span>
          )}
          {localSelected && localMode === 'f32' && (
            <span className="mt-1 block text-sm text-muted">
              This browser&apos;s WebGPU lacks 16-bit shader support, so the compatibility
              model is selected instead. It still runs fully on-device, just more slowly.
            </span>
          )}
        </div>

        <details className="rounded-sm border border-hairline bg-surface-soft/50 p-3">
          <summary className="cursor-pointer text-sm font-medium text-ink">
            Local server — llama.cpp, Ollama, LM Studio
            {endpointModels?.length ? ` (${endpointModels.length} found)` : ''}
          </summary>
          <p className="mt-2 text-sm text-muted">
            Use a model served on this machine. Only localhost / 127.0.0.1 is allowed —
            remote endpoints are blocked by the app&apos;s security policy.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-muted">Server URL</span>
              <input
                type="text"
                aria-label="Local server URL"
                value={endpointUrl}
                onChange={(e) => setEndpointUrlValue(e.target.value)}
                placeholder="http://localhost:8080/v1"
                spellCheck={false}
                className="w-full rounded-sm border border-hairline bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-info-border focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted">API key (optional)</span>
              <input
                type="password"
                aria-label="Local server API key"
                value={endpointKey}
                onChange={(e) => setEndpointKeyValue(e.target.value)}
                placeholder="Only if your server requires one"
                className="w-full rounded-sm border border-hairline bg-canvas px-2 py-1.5 text-xs text-ink focus:border-info-border focus:outline-none"
              />
            </label>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-inline"
              disabled={endpointStatus.kind === 'checking'}
              onClick={() => checkEndpoint(endpointUrl, endpointKey)}
            >
              {endpointStatus.kind === 'checking' ? 'Checking…' : 'Save & check server'}
            </button>
            {endpointStatus.message && (
              <span
                role={endpointStatus.kind === 'error' ? 'alert' : 'status'}
                className={`text-xs ${
                  endpointStatus.kind === 'error'
                    ? 'font-medium text-signature-coral'
                    : 'text-muted'
                }`}
              >
                {endpointStatus.message}
              </span>
            )}
          </div>
          <p className="mt-2 text-xs text-muted">
            Ollama: <code className="text-ink">http://localhost:11434/v1</code> ·
            llama.cpp: <code className="text-ink">http://localhost:8080/v1</code> (
            <code className="text-ink">{ENDPOINT_HINT_COMMAND}</code> for 1-bit Bonsai, up
            to 27B).
          </p>
        </details>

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

        {localSelected ? (
          <p className="text-sm text-muted">
            Runs entirely on this device over WebGPU. The first use downloads the model
            once (hundreds of megabytes — progress and MB downloaded show in the sheet
            header; keep the tab open, it can take a few minutes on a slow connection) and
            caches it in the browser; nothing is sent anywhere.
          </p>
        ) : endpointSelected ? (
          <p className="text-sm text-muted">
            Runs on your local inference server at {endpointUrl} — free and unmetered;
            nothing leaves your machine.
          </p>
        ) : selectedIsPaid ? (
          <p className="text-sm text-muted">
            Paid model — each request draws on your OpenRouter credits.{' '}
            {remaining(budget)} of {budget.limit} requests left in today&apos;s safety
            cap. Batching {batchSize} rows per request uses fewer.
          </p>
        ) : (
          <p className="text-sm text-muted">
            {remaining(budget)} of {budget.limit} free requests left today. Batching{' '}
            {batchSize} rows per request stretches them further.
          </p>
        )}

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
