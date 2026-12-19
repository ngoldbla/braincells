'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBudget, remaining } from '@/lib/ai/budget';
import {
  CLOUD_PROVIDER_IDS,
  CLOUD_PROVIDERS,
  type CloudProviderId,
  cloudModelId,
  cloudModelKey,
  cloudProviderOf,
  getCloudKey,
  isCloudModel,
  listCloudModels,
  setCloudKey,
} from '@/lib/ai/cloudEndpoint';
import {
  DEFAULT_ENDPOINT_URL,
  detectLocalServer,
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
import { getRememberedModel } from '@/lib/ai/modelPrefs';
import { isPaidEligible } from '@/lib/openrouter/account';
import {
  isFreeModel,
  listModels,
  modelPriceLabel,
  type OpenRouterModel,
  rankFreeModels,
} from '@/lib/openrouter/client';

export type ModelSource = 'device' | 'openrouter' | 'endpoint';
type EndpointProvider = 'local' | CloudProviderId;

interface Status {
  kind: 'idle' | 'checking' | 'ok' | 'error';
  message: string;
}

const IDLE: Status = { kind: 'idle', message: '' };

const SOURCE_TABS: { id: ModelSource; label: string }[] = [
  { id: 'device', label: 'On this device' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'endpoint', label: 'Your endpoint' },
];

const LOCAL_PRESETS = [
  { id: 'ollama', label: 'Ollama', url: 'http://localhost:11434/v1' },
  { id: 'lmstudio', label: 'LM Studio', url: 'http://localhost:1234/v1' },
  { id: 'llamacpp', label: 'llama.cpp', url: DEFAULT_ENDPOINT_URL },
];

function sourceForModel(model: string, hasKey: boolean): ModelSource {
  if (isLocalModel(model)) return 'device';
  if (isEndpointModel(model) || isCloudModel(model)) return 'endpoint';
  if (model) return 'openrouter';
  const localPreview =
    Boolean(globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY) ||
    (typeof navigator !== 'undefined' && 'gpu' in navigator);
  if (hasKey) return 'openrouter';
  return localPreview ? 'device' : 'openrouter';
}

/**
 * Pick where the model runs: a small on-device WebLLM model (downloads once
 * into the browser's temporary cache, no key), OpenRouter's free cloud tier,
 * or a bring-your-own OpenAI-compatible endpoint (local Ollama / LM Studio /
 * llama.cpp server, or a free Google Gemini / Groq API key).
 */
export function ModelPicker({
  model,
  onChange,
  hasKey,
  onConnectOpenRouter,
}: {
  model: string;
  onChange: (model: string) => void;
  hasKey: boolean;
  onConnectOpenRouter?: () => void;
}) {
  const paidEligible = useMemo(() => isPaidEligible(), []);
  const [source, setSource] = useState<ModelSource>(() => sourceForModel(model, hasKey));

  // On-device support (async WebGPU adapter check).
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

  // OpenRouter models (free tier ranked first; paid listed only when eligible).
  const [models, setModels] = useState<OpenRouterModel[] | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  useEffect(() => {
    if (!hasKey) return;
    let stale = false;
    listModels()
      .then((all) => {
        if (stale) return;
        const rankedFree = rankFreeModels(all.filter(isFreeModel));
        const freeChoices = rankedFree.length ? rankedFree : all.filter(isFreeModel);
        setModels(
          paidEligible
            ? [...freeChoices, ...all.filter((m) => !isFreeModel(m))]
            : freeChoices,
        );
        setModelError(null);
      })
      .catch((err) => {
        if (!stale) setModelError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      stale = true;
    };
  }, [hasKey, paidEligible]);

  // Local OpenAI-compatible server (llama.cpp / Ollama / LM Studio).
  const [endpointProvider, setEndpointProvider] = useState<EndpointProvider>(
    () => cloudProviderOf(model) ?? 'local',
  );
  const [endpointUrl, setEndpointUrlValue] = useState(() => getEndpointUrl());
  const [endpointKey, setEndpointKeyValue] = useState(() => getEndpointKey() ?? '');
  const [endpointModels, setEndpointModels] = useState<string[] | null>(null);
  const [endpointStatus, setEndpointStatus] = useState<Status>(IDLE);
  const [cloudKeys, setCloudKeys] = useState<Record<CloudProviderId, string>>(() => ({
    gemini: getCloudKey('gemini') ?? '',
    groq: getCloudKey('groq') ?? '',
  }));
  const [cloudModels, setCloudModels] = useState<
    Record<CloudProviderId, string[] | null>
  >({ gemini: null, groq: null });
  const [cloudStatus, setCloudStatus] = useState<Record<CloudProviderId, Status>>({
    gemini: IDLE,
    groq: IDLE,
  });
  const cloudProbedRef = useRef<Record<CloudProviderId, string | null>>({
    gemini: null,
    groq: null,
  });
  const modelRef = useRef(model);
  modelRef.current = model;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const endpointProviderRef = useRef(endpointProvider);
  endpointProviderRef.current = endpointProvider;
  const [localProbeDone, setLocalProbeDone] = useState(false);

  // Probe common local server ports once, quietly: a running Ollama, LM
  // Studio, or llama.cpp server is picked up without configuring anything.
  // No server running is the common case, not an error.
  useEffect(() => {
    let stale = false;
    detectLocalServer(getEndpointUrl(), fetch)
      .then((found) => {
        if (stale) return;
        setLocalProbeDone(true);
        if (!found) return;
        setEndpointUrl(found.url);
        setEndpointUrlValue(found.url);
        setEndpointModels(found.models);
        setEndpointStatus({
          kind: 'ok',
          message: `Found a local server at ${found.url} — ${found.models.length} model${
            found.models.length === 1 ? '' : 's'
          } ready.`,
        });
      })
      .catch(() => {
        if (!stale) setLocalProbeDone(true);
      });
    return () => {
      stale = true;
    };
  }, []);

  // Pick a model for the active source whenever the current one doesn't fit.
  useEffect(() => {
    if (source === 'device') {
      if (localMode === 'checking') return;
      if (!canUseLocal) {
        if (model) onChange('');
        return;
      }
      if (model && localCatalog.some((m) => m.id === model)) return;
      const remembered = getRememberedModel();
      const pick =
        remembered && localCatalog.some((m) => m.id === remembered)
          ? remembered
          : (localCatalog[0]?.id ?? '');
      if (pick !== model) onChange(pick);
      return;
    }
    if (source === 'openrouter') {
      if (!hasKey || !models) return;
      if (model && models.some((m) => m.id === model)) return;
      const remembered = getRememberedModel();
      const pick =
        remembered && models.some((m) => m.id === remembered)
          ? remembered
          : (models.find(isFreeModel)?.id ?? models[0]?.id ?? '');
      if (pick !== model) onChange(pick);
      return;
    }
    if (endpointProvider === 'local') {
      if (!endpointModels?.length) return;
      if (
        model &&
        isEndpointModel(model) &&
        endpointModels.includes(endpointModelId(model))
      ) {
        return;
      }
      if (model && (isLocalModel(model) || isCloudModel(model))) return;
      const remembered = getRememberedModel();
      const pick =
        remembered &&
        isEndpointModel(remembered) &&
        endpointModels.includes(endpointModelId(remembered))
          ? remembered
          : `${ENDPOINT_MODEL_PREFIX}${endpointModels[0]}`;
      if (pick !== model) onChange(pick);
    }
  }, [
    source,
    localMode,
    canUseLocal,
    localCatalog,
    hasKey,
    models,
    endpointProvider,
    endpointModels,
    model,
    onChange,
  ]);

  // No OpenRouter key and no WebGPU: if a local server is already answering,
  // select it automatically so the dialog is immediately usable.
  const autoEndpointRef = useRef(false);
  useEffect(() => {
    if (autoEndpointRef.current) return;
    if (localMode === 'checking') return;
    if (!endpointModels?.length) return;
    if (hasKey || canUseLocal) {
      autoEndpointRef.current = true;
      return;
    }
    if (model) {
      autoEndpointRef.current = true;
      return;
    }
    autoEndpointRef.current = true;
    setSource('endpoint');
    setEndpointProvider('local');
    const remembered = getRememberedModel();
    const pick =
      remembered &&
      isEndpointModel(remembered) &&
      endpointModels.includes(endpointModelId(remembered))
        ? remembered
        : `${ENDPOINT_MODEL_PREFIX}${endpointModels[0]}`;
    onChange(pick);
  }, [localMode, endpointModels, hasKey, canUseLocal, model, onChange]);

  const probeCloud = useCallback(
    async (provider: CloudProviderId, keyToUse: string) => {
      const info = CLOUD_PROVIDERS[provider];
      const trimmed = keyToUse.trim();
      cloudProbedRef.current[provider] = trimmed;
      setCloudStatus((prev) => ({
        ...prev,
        [provider]: { kind: 'checking', message: 'Checking API key and loading models…' },
      }));
      try {
        const ids = await listCloudModels(provider, trimmed);
        const first = ids[0];
        if (!first) {
          setCloudModels((prev) => ({ ...prev, [provider]: null }));
          setCloudStatus((prev) => ({
            ...prev,
            [provider]: {
              kind: 'error',
              message: `${info.label} answered, but no chat models were listed.`,
            },
          }));
          return;
        }
        setCloudKey(provider, trimmed);
        setCloudModels((prev) => ({ ...prev, [provider]: ids }));
        setCloudStatus((prev) => ({
          ...prev,
          [provider]: {
            kind: 'ok',
            message: `Connected — found ${ids.length} model${ids.length === 1 ? '' : 's'}.`,
          },
        }));
        if (
          sourceRef.current !== 'endpoint' ||
          endpointProviderRef.current !== provider
        ) {
          return;
        }
        const current = modelRef.current;
        if (current && cloudProviderOf(current) === provider) return;
        const remembered = getRememberedModel();
        const pick =
          remembered &&
          cloudProviderOf(remembered) === provider &&
          ids.includes(cloudModelId(remembered))
            ? remembered
            : cloudModelKey(provider, first);
        onChange(pick);
      } catch (err) {
        setCloudModels((prev) => ({ ...prev, [provider]: null }));
        setCloudStatus((prev) => ({
          ...prev,
          [provider]: {
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },
    [onChange],
  );

  // Auto-probe a saved cloud key the first time its provider is opened.
  useEffect(() => {
    if (source !== 'endpoint' || endpointProvider === 'local') return;
    const provider = endpointProvider;
    const saved = getCloudKey(provider);
    if (!saved) return;
    if (cloudModels[provider] !== null) return;
    if (cloudProbedRef.current[provider] === saved) return;
    void probeCloud(provider, saved);
  }, [source, endpointProvider, cloudModels, probeCloud]);

  // No WebGPU and no OpenRouter key yet, but a free Gemini/Groq key is saved:
  // switch to that provider automatically so a returning device just works.
  const savedCloudAutoRef = useRef(false);
  useEffect(() => {
    if (savedCloudAutoRef.current) return;
    if (localMode === 'checking') return;
    if (hasKey || canUseLocal) {
      savedCloudAutoRef.current = true;
      return;
    }
    if (endpointModels && endpointModels.length > 0) {
      savedCloudAutoRef.current = true;
      return;
    }
    const provider = CLOUD_PROVIDER_IDS.find((id) => Boolean(getCloudKey(id)));
    if (!provider) return;
    savedCloudAutoRef.current = true;
    setSource('endpoint');
    setEndpointProvider(provider);
    onChange('');
  }, [localMode, hasKey, canUseLocal, endpointModels, onChange]);

  /** Jump straight to a free cloud-key provider — plug-and-play alternative. */
  const pickCloudProvider = (provider: CloudProviderId) => {
    setSource('endpoint');
    setEndpointProvider(provider);
    const loaded = cloudModels[provider];
    const first = loaded?.[0];
    if (first) {
      const remembered = getRememberedModel();
      onChange(
        remembered &&
          cloudProviderOf(remembered) === provider &&
          loaded.includes(cloudModelId(remembered))
          ? remembered
          : cloudModelKey(provider, first),
      );
      return;
    }
    onChange('');
    // Re-probe a saved key that previously failed, once the source switches.
    if (getCloudKey(provider)) cloudProbedRef.current[provider] = null;
  };

  const chooseSource = (next: ModelSource) => {
    if (next === source) return;
    setSource(next);
    const remembered = getRememberedModel();
    if (next === 'device') {
      if (!canUseLocal) {
        onChange('');
        return;
      }
      const pick =
        remembered && localCatalog.some((m) => m.id === remembered)
          ? remembered
          : (localCatalog[0]?.id ?? '');
      onChange(pick);
      return;
    }
    if (next === 'openrouter') {
      if (!hasKey || !models?.length) {
        onChange('');
        return;
      }
      const pick =
        remembered && models.some((m) => m.id === remembered)
          ? remembered
          : (models.find(isFreeModel)?.id ?? models[0]?.id ?? '');
      onChange(pick);
      return;
    }
    // endpoint (keep whichever endpoint provider was being configured)
    if (endpointProvider === 'local') {
      if (!endpointModels?.length) {
        onChange('');
        return;
      }
      const pick =
        remembered &&
        isEndpointModel(remembered) &&
        endpointModels.includes(endpointModelId(remembered))
          ? remembered
          : `${ENDPOINT_MODEL_PREFIX}${endpointModels[0]}`;
      onChange(pick);
      return;
    }
    const list = cloudModels[endpointProvider];
    const first = list?.[0];
    if (!list?.length || !first) {
      onChange('');
      return;
    }
    const pick =
      remembered &&
      cloudProviderOf(remembered) === endpointProvider &&
      list.includes(cloudModelId(remembered))
        ? remembered
        : cloudModelKey(endpointProvider, first);
    onChange(pick);
  };

  const chooseEndpointProvider = (next: EndpointProvider) => {
    if (next === endpointProvider) return;
    setEndpointProvider(next);
    const remembered = getRememberedModel();
    if (next === 'local') {
      if (!endpointModels?.length) {
        onChange('');
        return;
      }
      const pick =
        remembered &&
        isEndpointModel(remembered) &&
        endpointModels.includes(endpointModelId(remembered))
          ? remembered
          : `${ENDPOINT_MODEL_PREFIX}${endpointModels[0]}`;
      onChange(pick);
      return;
    }
    const list = cloudModels[next];
    const first = list?.[0];
    if (!list?.length || !first) {
      onChange('');
      return;
    }
    const pick =
      remembered &&
      cloudProviderOf(remembered) === next &&
      list.includes(cloudModelId(remembered))
        ? remembered
        : cloudModelKey(next, first);
    onChange(pick);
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
      if (sourceRef.current !== 'endpoint' || endpointProviderRef.current !== 'local') {
        return;
      }
      const current = modelRef.current;
      if (current && isEndpointModel(current) && ids.includes(endpointModelId(current))) {
        return;
      }
      onChange(`${ENDPOINT_MODEL_PREFIX}${ids[0]}`);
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

  const budget = getBudget();
  const freeModels = useMemo(() => (models ?? []).filter(isFreeModel), [models]);
  const paidModels = useMemo(
    () => (models ?? []).filter((m) => !isFreeModel(m)),
    [models],
  );
  const selectedIsPaid = paidModels.some((m) => m.id === model);

  const connectControl = onConnectOpenRouter ? (
    <button type="button" className="btn-inline" onClick={onConnectOpenRouter}>
      Connect OpenRouter
    </button>
  ) : (
    <Link href="/" className="btn-inline inline-block">
      Connect OpenRouter
    </Link>
  );

  return (
    <div className="space-y-3">
      <fieldset
        aria-label="Where AI runs"
        className="grid grid-cols-3 gap-1 border border-hairline bg-surface-soft/60 p-1"
      >
        {SOURCE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={source === tab.id}
            onClick={() => chooseSource(tab.id)}
            className="whitespace-nowrap border border-transparent px-1.5 py-1.5 text-xs font-medium text-muted hover:bg-surface-soft sm:px-2 sm:text-sm aria-pressed:border-hairline aria-pressed:bg-canvas aria-pressed:text-ink"
          >
            {tab.label}
          </button>
        ))}
      </fieldset>

      {source === 'device' && (
        <div className="space-y-2">
          {localMode === 'checking' && (
            <p className="text-sm text-muted">
              Checking whether this browser can run an on-device model…
            </p>
          )}
          {localMode === 'none' && (
            <div className="space-y-2 text-sm text-muted">
              <p>
                This browser can&apos;t run WebGPU on-device models. A working cloud model
                is one click away: connect OpenRouter&apos;s free tier, paste a free
                Google Gemini or Groq key, or run Ollama / LM Studio locally.
              </p>
              <div className="flex flex-wrap gap-2">
                {connectControl}
                <button
                  type="button"
                  className="btn-inline"
                  onClick={() => pickCloudProvider('gemini')}
                >
                  Use a free Gemini or Groq key
                </button>
              </div>
            </div>
          )}
          {canUseLocal && (
            <>
              <label className="block">
                <span className="mb-1 block text-xs text-muted">On-device model</span>
                <select
                  aria-label="Model"
                  value={model}
                  onChange={(e) => onChange(e.target.value)}
                  className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
                >
                  <optgroup label="On this device — no key, nothing leaves the browser">
                    {localCatalog.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              <p className="text-sm text-muted">
                Loads into this browser on first use. The first run downloads the model
                once (size in its name) into the browser&apos;s temporary cache; later
                runs reuse it. No key, nothing to install, nothing leaves your device —
                keep this tab open while it loads.
              </p>
              {localMode === 'f32' && (
                <p className="text-sm text-muted">
                  This browser&apos;s WebGPU lacks 16-bit shader support, so the
                  compatibility model is selected instead. It still runs fully on-device,
                  just more slowly.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {source === 'openrouter' && (
        <div className="space-y-2">
          {hasKey ? (
            <>
              <label className="block">
                <span className="mb-1 block text-xs text-muted">OpenRouter model</span>
                <select
                  aria-label="Model"
                  value={model}
                  onChange={(e) => onChange(e.target.value)}
                  className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
                >
                  {models === null && !modelError && (
                    <option value="">Loading models…</option>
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
              </label>
              {modelError && (
                <p className="text-sm text-signature-coral">
                  OpenRouter model list unavailable: {modelError}
                </p>
              )}
              <p className="text-sm text-muted">
                {selectedIsPaid
                  ? `Paid model — draws on your OpenRouter credits. ${remaining(budget)} of ${budget.limit} free requests left today.`
                  : `${remaining(budget)} of ${budget.limit} free requests left today.`}{' '}
                Runs in the cloud through OpenRouter; referenced cell values are sent to
                OpenRouter.
              </p>
            </>
          ) : (
            <div className="space-y-2 text-sm text-muted">
              <p>
                {localMode === 'none' &&
                  "This browser can't run WebGPU on-device models. "}
                OpenRouter runs free cloud models with no download. Connect a free
                OpenRouter account — you&apos;ll come right back to this dialog with your
                prompt kept. Referenced cell values are sent to OpenRouter when you
                generate.
              </p>
              <div className="flex flex-wrap gap-2">
                {connectControl}
                <button
                  type="button"
                  className="btn-inline"
                  onClick={() => pickCloudProvider('gemini')}
                >
                  Use a free Gemini or Groq key
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {source === 'endpoint' && (
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs text-muted">Endpoint type</span>
            <select
              aria-label="Endpoint provider"
              value={endpointProvider}
              onChange={(e) => chooseEndpointProvider(e.target.value as EndpointProvider)}
              className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
            >
              <option value="local">Local server — llama.cpp, Ollama, LM Studio</option>
              {CLOUD_PROVIDER_IDS.map((id) => (
                <option key={id} value={id}>
                  {CLOUD_PROVIDERS[id].label} — free API key
                </option>
              ))}
            </select>
          </label>

          {endpointProvider === 'local' ? (
            <div className="space-y-2">
              <p className="text-sm text-muted">
                Use a model served on this machine. Only localhost / 127.0.0.1 is allowed
                — remote endpoints are blocked by the app&apos;s security policy.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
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
                  <span className="mb-1 block text-xs text-muted">
                    API key (optional)
                  </span>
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
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted">Presets:</span>
                {LOCAL_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="rounded-xs border border-hairline bg-surface-soft px-2 py-1 text-xs text-ink hover:bg-surface-strong"
                    onClick={() => setEndpointUrlValue(preset.url)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-inline"
                  disabled={endpointStatus.kind === 'checking'}
                  onClick={() => checkEndpoint(endpointUrl, endpointKey)}
                >
                  {endpointStatus.kind === 'checking'
                    ? 'Checking…'
                    : 'Save & check server'}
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
              {localProbeDone && !endpointModels?.length && (
                <p className="text-xs text-muted">
                  No local server answered on localhost:8080, :11434, or :1234 yet. Start
                  Ollama, LM Studio, or llama.cpp and open this dialog again — or pick a
                  free Google Gemini or Groq API key in Endpoint type above.
                </p>
              )}
              {endpointModels?.length ? (
                <label className="block">
                  <span className="mb-1 block text-xs text-muted">
                    Local server model
                  </span>
                  <select
                    aria-label="Model"
                    value={isEndpointModel(model) ? model : ''}
                    onChange={(e) => onChange(e.target.value)}
                    className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
                  >
                    {endpointModels.map((id) => (
                      <option key={id} value={`${ENDPOINT_MODEL_PREFIX}${id}`}>
                        {id} — local server
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <p className="text-xs text-muted">
                Ollama: <code className="text-ink">http://localhost:11434/v1</code> · LM
                Studio: <code className="text-ink">http://localhost:1234/v1</code> ·
                llama.cpp: <code className="text-ink">http://localhost:8080/v1</code> (
                <code className="text-ink">{ENDPOINT_HINT_COMMAND}</code> for 1-bit
                Bonsai, up to 27B). Nothing leaves your machine.
              </p>
            </div>
          ) : (
            <CloudForm
              provider={endpointProvider}
              keyValue={cloudKeys[endpointProvider]}
              onKeyChange={(next) =>
                setCloudKeys((prev) => ({ ...prev, [endpointProvider]: next }))
              }
              status={cloudStatus[endpointProvider]}
              models={cloudModels[endpointProvider]}
              model={model}
              onModelChange={onChange}
              onCheck={() => probeCloud(endpointProvider, cloudKeys[endpointProvider])}
            />
          )}
        </div>
      )}

      {!hasKey && canUseLocal && source === 'device' && (
        <div className="space-y-2 rounded-sm border border-hairline bg-surface-soft/40 p-3 text-sm text-muted">
          <p>
            No OpenRouter key connected — on-device models still work. You can also
            connect OpenRouter for free cloud models; you&apos;ll come right back to this
            dialog.
          </p>
          <div>{connectControl}</div>
        </div>
      )}
    </div>
  );
}

function CloudForm({
  provider,
  keyValue,
  onKeyChange,
  status,
  models,
  model,
  onModelChange,
  onCheck,
}: {
  provider: CloudProviderId;
  keyValue: string;
  onKeyChange: (value: string) => void;
  status: Status;
  models: string[] | null;
  model: string;
  onModelChange: (model: string) => void;
  onCheck: () => void;
}) {
  const info = CLOUD_PROVIDERS[provider];
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">
        {info.note} Nothing is stored on any server — the key stays in this browser.{' '}
        <a
          href={info.keyUrl}
          target="_blank"
          rel="noreferrer"
          className="text-link underline active:text-link-active"
        >
          {info.keyLinkLabel} ↗
        </a>
      </p>
      <label className="block">
        <span className="mb-1 block text-xs text-muted">{info.label} API key</span>
        <input
          type="password"
          aria-label={`${info.label} API key`}
          value={keyValue}
          onChange={(e) => onKeyChange(e.target.value)}
          placeholder={info.keyPlaceholder}
          spellCheck={false}
          autoComplete="off"
          className="w-full rounded-sm border border-hairline bg-canvas px-2 py-1.5 text-xs text-ink focus:border-info-border focus:outline-none"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-inline"
          disabled={status.kind === 'checking' || keyValue.trim() === ''}
          onClick={onCheck}
        >
          {status.kind === 'checking' ? 'Checking…' : 'Save key & load models'}
        </button>
        {status.message && (
          <span
            role={status.kind === 'error' ? 'alert' : 'status'}
            className={`text-xs ${
              status.kind === 'error' ? 'font-medium text-signature-coral' : 'text-muted'
            }`}
          >
            {status.message}
          </span>
        )}
      </div>
      {models?.length ? (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">{info.label} model</span>
          <select
            aria-label="Model"
            value={cloudProviderOf(model) === provider ? model : ''}
            onChange={(e) => onModelChange(e.target.value)}
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
          >
            {models.map((id) => (
              <option key={id} value={cloudModelKey(provider, id)}>
                {id}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <p className="text-xs text-muted">
        Referenced cell values (and any validated example cells) are sent to {info.label}{' '}
        using your key when you generate.
      </p>
    </div>
  );
}
