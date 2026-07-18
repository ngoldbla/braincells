'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBudget, remaining } from '@/lib/ai/budget';
import {
  ENDPOINT_HINT_COMMAND,
  ENDPOINT_MODEL_PREFIX,
  endpointModelId,
  getEndpointUrl,
  isEndpointModel,
  listEndpointModels,
} from '@/lib/ai/endpoint';
import { isLocalModel, LOCAL_MODELS, localModelsAvailable } from '@/lib/ai/local';
import { extractRefs } from '@/lib/ai/template';
import type { ColumnInfo } from '@/lib/duckdb/types';
import { isPaidEligible } from '@/lib/openrouter/account';
import {
  isFreeModel,
  listModels,
  modelPriceLabel,
  type OpenRouterModel,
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
  const canUseLocal = useMemo(() => localModelsAvailable(), []);
  // A credited account (detected from /auth/key on connect) may pick paid
  // models; a free account only sees the :free tier to avoid errors it can't pay past.
  const paidEligible = useMemo(() => isPaidEligible(), []);
  const [name, setName] = useState(existing?.column ?? '');
  const [template, setTemplate] = useState(existing?.template ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  // Unmetered models get single-row requests from the start (see the effect
  // below, which only catches mid-dialog switches, not the initial model).
  const [batchSize, setBatchSize] = useState(
    existing && (isLocalModel(existing.model) || isEndpointModel(existing.model))
      ? 1
      : 10,
  );
  const [overwrite, setOverwrite] = useState(false);
  const [models, setModels] = useState<OpenRouterModel[] | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  /** Models a local OpenAI-compatible server (llama.cpp — e.g. Bonsai) has
   * loaded; null while probing or when no server answered. */
  const [endpointModels, setEndpointModels] = useState<string[] | null>(null);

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
          // No key, no WebGPU: the server is the only provider — select it.
          if (!hasKey && !canUseLocal && ids[0]) {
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
  }, [hasKey, canUseLocal]);

  useEffect(() => {
    const rememberLast = (): string | null => {
      try {
        return localStorage.getItem(LAST_MODEL_KEY);
      } catch {
        return null;
      }
    };
    if (!hasKey) {
      // Zero-key mode: only on-device models are selectable.
      if (canUseLocal) {
        setModel((current) => {
          if (current && isLocalModel(current)) return current;
          const last = rememberLast();
          if (last && LOCAL_MODELS.some((m) => m.id === last)) return last;
          return LOCAL_MODELS[0]?.id ?? '';
        });
      }
      return;
    }
    let stale = false;
    listModels()
      .then((all) => {
        if (stale) return;
        // Free users only see the free tier; credited users get the whole
        // catalog (paid models are gated in the dropdown below).
        const list = paidEligible ? all : all.filter(isFreeModel);
        setModels(list);
        setModel((current) => {
          if (current) return current;
          const last = rememberLast();
          if (
            last &&
            (list.some((m) => m.id === last) ||
              (canUseLocal && LOCAL_MODELS.some((m) => m.id === last)))
          ) {
            return last;
          }
          // Default to the first free model so nobody lands on a paid model by
          // accident; fall back to the first of whatever's available.
          return list.find(isFreeModel)?.id ?? list[0]?.id ?? '';
        });
      })
      .catch((err) => {
        if (!stale) {
          setModelError(err instanceof Error ? err.message : String(err));
          // The cloud list is unreachable; on-device models still work.
          if (canUseLocal) {
            setModel((current) => (current ? current : (LOCAL_MODELS[0]?.id ?? '')));
          }
        }
      });
    return () => {
      stale = true;
    };
  }, [hasKey, canUseLocal, paidEligible]);

  // Small on-device/local-server models handle the JSON batch format poorly
  // and have no request cap to stretch; default them to single-row requests.
  const localSelected = isLocalModel(model);
  const endpointSelected = isEndpointModel(model);
  const unmeteredSelected = localSelected || endpointSelected;
  const prevUnmeteredRef = useRef(unmeteredSelected);
  useEffect(() => {
    if (prevUnmeteredRef.current !== unmeteredSelected) {
      prevUnmeteredRef.current = unmeteredSelected;
      setBatchSize(unmeteredSelected ? 1 : 10);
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
  const nameTaken = !existing && knownColumns.has(name.trim()) && name.trim() !== '';
  const canSubmit =
    (hasKey || unmeteredSelected) &&
    name.trim() !== '' &&
    !nameTaken &&
    template.trim() !== '' &&
    model !== '' &&
    unknownRefs.length === 0;

  if (!hasKey && !canUseLocal && !endpointModels?.length) {
    return (
      <Modal title="AI column" onClose={onCancel}>
        <p className="mt-2 text-sm text-body">
          AI columns run through OpenRouter&apos;s free models, and no key is connected
          yet. (This browser has no WebGPU, so on-device models aren&apos;t available
          either.)
        </p>
        <p className="mt-3 text-sm">
          <Link href="/" className="text-link underline active:text-link-active">
            Connect OpenRouter on the home page
          </Link>{' '}
          <span className="text-muted">— one click, no account with us.</span>
        </p>
        <p className="mt-3 text-sm text-muted">
          Or serve a model from this machine with a local llama.cpp server — e.g.{' '}
          <code className="text-ink">{ENDPOINT_HINT_COMMAND}</code> — and reopen this
          dialog.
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
          <span className="mb-1 block text-sm text-muted">Model</span>
          <select
            aria-label="Model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
          >
            {hasKey && models === null && !modelError && (
              <option value="">Loading models…</option>
            )}
            {canUseLocal && (
              <optgroup label="On this device — no key, nothing leaves the browser">
                {LOCAL_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(endpointModels?.length ?? 0) > 0 && (
              <optgroup label="Local server — llama.cpp / Bonsai, no key">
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
          {!hasKey && canUseLocal && (
            <span className="mt-1 block text-sm text-muted">
              No OpenRouter key connected — on-device models still work.{' '}
              <Link href="/" className="text-link underline active:text-link-active">
                Connect on the home page
              </Link>{' '}
              for the cloud free tier.
            </span>
          )}
          {!endpointModels && (
            <span className="mt-1 block text-sm text-muted">
              Bigger free models (1-bit Bonsai, up to 27B): start a local server with{' '}
              <code className="text-ink">{ENDPOINT_HINT_COMMAND}</code> and reopen this
              dialog.
            </span>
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

        {localSelected ? (
          <p className="text-sm text-muted">
            Runs entirely on this device over WebGPU. The first use downloads the model
            once and caches it in the browser; nothing is sent anywhere.
          </p>
        ) : endpointSelected ? (
          <p className="text-sm text-muted">
            Runs on your local inference server at {getEndpointUrl()} — free and
            unmetered; nothing leaves your machine.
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
