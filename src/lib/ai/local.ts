/**
 * On-device generation via WebLLM (PRD R10): small instruction-tuned models
 * compiled to WebGPU. The model weights download once from Hugging Face's
 * CDN (and the runtime library from mlc-ai's GitHub), then are cached by the
 * browser — after that, generation needs no key and no network at all.
 *
 * Local model ids are namespaced with `local/` so they live in the same
 * column-config field as OpenRouter ids; the prefix is stripped before the
 * id is handed to WebLLM.
 */

export const LOCAL_MODEL_PREFIX = 'local/';

export function isLocalModel(model: string): boolean {
  return model.startsWith(LOCAL_MODEL_PREFIX);
}

export interface LocalModelInfo {
  /** Namespaced id as stored in column config (local/<webllm model id>). */
  id: string;
  /** Display name, including the one-time download size. */
  name: string;
}

/**
 * Curated WebLLM models that fit consumer GPUs, smallest first. Ids must
 * exist in @mlc-ai/web-llm's prebuiltAppConfig for the pinned version.
 */
export const LOCAL_MODELS: LocalModelInfo[] = [
  {
    id: 'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 0.5B — default & fastest (on this device, ~0.3 GB)',
  },
  {
    id: 'local/Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 1.5B — fuller writing (on this device, ~1.1 GB)',
  },
  {
    id: 'local/SmolLM2-1.7B-Instruct-q4f16_1-MLC',
    name: 'SmolLM2 1.7B — small alternative (on this device, ~1.0 GB)',
  },
];

/**
 * Compatibility models for WebGPU adapters without the optional shader-f16
 * feature (e.g. software/older GPUs). They use 32-bit shaders so they are
 * slower but still run on-device with no key.
 */
export const LOCAL_MODELS_F32: LocalModelInfo[] = [
  {
    id: 'local/Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    name: 'Qwen 2.5 0.5B compatibility (on this device, ~0.3 GB)',
  },
];

export interface LocalCompletionRequest {
  system: string;
  prompt: string;
  /** Response token cap; passed through to WebLLM so long answers aren't cut. */
  maxTokens?: number;
  /** 0 for deterministic transforms; higher for list enumeration retries. */
  temperature?: number;
  topP?: number;
  /** JSON schema enforced at decode time via WebLLM's XGrammar backend. */
  responseSchema?: Record<string, unknown>;
  /** Cancels a pending boot or an in-flight completion (user Stop/timeout). */
  signal?: AbortSignal;
}

export interface LocalEngine {
  complete(req: LocalCompletionRequest): Promise<string>;
  /** Stop an in-flight generation so the next request starts cleanly. */
  interrupt?(): void | Promise<void>;
}

type LocalEngineFactory = (
  /** WebLLM model id, already stripped of the local/ prefix. */
  modelId: string,
  onProgress: (activity: string) => void,
) => Promise<LocalEngine>;

declare global {
  /**
   * Override how local engines are built — the injection point the e2e
   * harness uses to test the on-device flow without WebGPU or gigabyte
   * downloads. Its presence also marks local models as available.
   */
  var BRAINCELLS_LOCAL_ENGINE_FACTORY: LocalEngineFactory | undefined;
}

/** True when this browser can run on-device models (WebGPU present). */
export function localModelsAvailable(): boolean {
  if (globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY) return true;
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

export type LocalModelMode =
  | 'full' // WebGPU + shader-f16: the fast q4f16 models
  | 'f32' // WebGPU without shader-f16: compatibility q4f32 models
  | 'none'; // no WebGPU adapter

/** Decide which on-device model family an adapter can actually run. */
export function localModeForAdapter(
  adapter: { features: { has(feature: string): boolean } } | null,
): LocalModelMode {
  if (!adapter) return 'none';
  return adapter.features.has('shader-f16') ? 'full' : 'f32';
}

interface GpuLike {
  requestAdapter(): Promise<{
    features: { has(feature: string): boolean };
  } | null>;
}

let modePromise: Promise<LocalModelMode> | null = null;

/**
 * Ask WebGPU what it supports before offering on-device models. Merely
 * having navigator.gpu isn't enough: q4f16 WebLLM shaders fail at compile
 * time on adapters without shader-f16, so those devices get the 32-bit
 * compatibility model instead.
 */
export function detectLocalModelMode(): Promise<LocalModelMode> {
  if (globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY) return Promise.resolve('full');
  const gpu =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as unknown as { gpu?: GpuLike }).gpu;
  if (!gpu) return Promise.resolve('none');
  if (!modePromise) {
    modePromise = gpu
      .requestAdapter()
      .then((adapter) => localModeForAdapter(adapter))
      .catch(() => 'none' as const);
  }
  return modePromise;
}

/** q4f32 counterparts for the curated q4f16 models. */
const F16_FALLBACK_MODELS: Record<string, string> = {
  'Qwen2.5-0.5B-Instruct-q4f16_1-MLC': 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
  'Qwen2.5-1.5B-Instruct-q4f16_1-MLC': 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC',
  'SmolLM2-1.7B-Instruct-q4f16_1-MLC': 'SmolLM2-1.7B-Instruct-q4f32_1-MLC',
};

/**
 * If a q4f16 model failed because this WebGPU implementation won't compile
 * f16 shaders, return its q4f32 counterpart (namespaced) so the run can
 * retry instead of dead-ending. Null for unrelated failures or models with
 * no compatibility counterpart.
 */
export function f16FallbackModel(model: string, err: unknown): string | null {
  const raw = err instanceof Error ? err.message : String(err);
  if (!/shader-f16|\bf16\b|Invalid ShaderModule/i.test(raw)) return null;
  const id = model.slice(LOCAL_MODEL_PREFIX.length);
  const fallback = F16_FALLBACK_MODELS[id];
  return fallback ? `${LOCAL_MODEL_PREFIX}${fallback}` : null;
}

/** Turn raw WebGPU/WebLLM failures into an actionable explanation. */
export function localErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/shader-f16|f16|Invalid ShaderModule|WebGPU|GPUDevice|requestAdapter/i.test(raw)) {
    return `This browser's WebGPU couldn't run the on-device model (${raw.slice(0, 220)}). Try the compatibility model, close other GPU-heavy tabs, or connect OpenRouter for the free cloud tier.`;
  }
  if (/out of memory|memory allocation|exceeds.*limit/i.test(raw)) {
    return `The on-device model ran out of GPU memory (${raw.slice(0, 160)}). Try a smaller model or close other GPU-heavy tabs.`;
  }
  if (
    /failed to fetch|fetch failed|networkerror|load failed|\bERR_[A-Z_]+|\b404\b/i.test(
      raw,
    )
  ) {
    return `Couldn't download the on-device model (${raw.slice(0, 160)}). Check your internet connection and try again — parts already downloaded stay cached. You can also connect OpenRouter or a local server instead.`;
  }
  return raw;
}

/**
 * Turn WebLLM's verbose progress report into a short, honest status line.
 * Its `progress` only updates once per model shard (so a slow connection can
 * sit at 0% for a minute); the accompanying `text` carries MB/shard details
 * that tell the user the download is actually moving.
 */
export function formatLocalProgress(report: { progress: number; text?: string }): string {
  const text = report.text ?? '';
  const fetchMatch = text.match(
    /(Fetching|Loading) (?:param cache|model from cache)\[(\d+)\/(\d+)\]: (\d+)MB (?:fetched|loaded)\. (\d+)% completed/,
  );
  if (fetchMatch) {
    const [, verb, shard, total, mb, pct] = fetchMatch;
    const label =
      verb === 'Fetching' ? 'downloading on-device model' : 'loading cached model';
    return `${label} — ${mb} MB (${pct}%, part ${shard}/${total})`;
  }
  if (/Start to fetch params/i.test(text)) return 'starting on-device model download';
  if (/GPU shader modules/i.test(text)) return 'compiling on-device model for this GPU';
  if (/Finish loading on WebGPU/i.test(text)) return 'on-device model ready';
  const pct = Math.max(
    0,
    Math.min(
      100,
      Math.round((Number.isFinite(report.progress) ? report.progress : 0) * 100),
    ),
  );
  return report.progress < 1
    ? `preparing on-device model — ${pct}%`
    : 'loading on-device model';
}

function makeAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

/** Settle with `promise`, unless `signal` aborts first. */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(makeAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function webllmEngine(
  modelId: string,
  onProgress: (activity: string) => void,
): Promise<LocalEngine> {
  // WebLLM is several MB of JS; load it only when a local model is used.
  onProgress('loading on-device model runtime');
  const webllm = await import('@mlc-ai/web-llm');
  const engine = await webllm.CreateMLCEngine(modelId, {
    initProgressCallback: (p) => {
      onProgress(formatLocalProgress(p));
    },
  });
  return {
    complete: async ({
      system,
      prompt,
      maxTokens,
      temperature,
      topP,
      responseSchema,
    }) => {
      const res = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
        temperature: temperature ?? 0,
        ...(topP !== undefined ? { top_p: topP } : {}),
        ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        ...(responseSchema
          ? {
              response_format: {
                type: 'json_object' as const,
                schema: JSON.stringify(responseSchema),
              },
            }
          : {}),
      });
      const text = res.choices[0]?.message?.content;
      if (typeof text !== 'string' || text === '') {
        throw new Error('On-device model returned no text');
      }
      return text;
    },
    interrupt: () => engine.interruptGenerate(),
  };
}

interface EngineEntry {
  promise: Promise<LocalEngine>;
  /** Progress callbacks of the run(s) currently waiting on this boot. */
  listeners: Set<(activity: string) => void>;
}

/**
 * One engine per model id, kept for the session: the first prepare pays the
 * download/compile cost, every later run reuses it (including a boot that is
 * still in progress after the user stopped waiting).
 */
const engines = new Map<string, EngineEntry>();

function engineEntry(
  model: string,
  onProgress?: (activity: string) => void,
): EngineEntry {
  const modelId = model.slice(LOCAL_MODEL_PREFIX.length);
  let entry = engines.get(modelId);
  if (!entry) {
    const listeners = new Set<(activity: string) => void>();
    if (onProgress) listeners.add(onProgress);
    const factory = globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY ?? webllmEngine;
    const promise = factory(modelId, (activity) => {
      for (const listener of [...listeners]) listener(activity);
    });
    entry = { promise, listeners };
    engines.set(modelId, entry);
    // A failed boot (out of GPU memory, download aborted) must not poison
    // every later attempt.
    promise.catch(() => {
      if (engines.get(modelId) === entry) engines.delete(modelId);
    });
  } else if (onProgress) {
    entry.listeners.add(onProgress);
  }
  return entry;
}

/** Download/compile the model up front so progress lands before generation. */
export async function prepareLocalEngine(
  model: string,
  onProgress: (activity: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw makeAbortError();
  const entry = engineEntry(model, onProgress);
  const registered: EngineEntry[] = [entry];
  try {
    await raceAbort(entry.promise, signal);
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) throw makeAbortError();
    const fallback = f16FallbackModel(model, err);
    if (!fallback) throw new Error(localErrorMessage(err));
    const fallbackEntry = engineEntry(fallback, onProgress);
    registered.push(fallbackEntry);
    try {
      await raceAbort(fallbackEntry.promise, signal);
      // Point the originally selected model id at the working fallback so
      // completeLocally (which resolves by model id) reuses the engine.
      const fallbackId = fallback.slice(LOCAL_MODEL_PREFIX.length);
      const working = engines.get(fallbackId);
      if (working) engines.set(model.slice(LOCAL_MODEL_PREFIX.length), working);
    } catch (fallbackErr) {
      if (signal?.aborted || isAbortError(fallbackErr)) throw makeAbortError();
      throw new Error(localErrorMessage(fallbackErr));
    }
  } finally {
    for (const e of registered) e.listeners.delete(onProgress);
  }
}

/** Run one completion on the device. */
export async function completeLocally(
  model: string,
  req: LocalCompletionRequest,
): Promise<string> {
  let engine: LocalEngine;
  try {
    engine = await raceAbort(engineEntry(model).promise, req.signal);
  } catch (err) {
    if (req.signal?.aborted || isAbortError(err)) throw makeAbortError();
    throw new Error(localErrorMessage(err));
  }
  if (req.signal?.aborted) throw makeAbortError();
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_, reject) => {
      if (!req.signal) return;
      onAbort = () => {
        reject(makeAbortError());
        void Promise.resolve(engine.interrupt?.()).catch(() => {});
      };
      req.signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([engine.complete(req), aborted]);
  } catch (err) {
    if (req.signal?.aborted || isAbortError(err)) throw makeAbortError();
    throw new Error(localErrorMessage(err));
  } finally {
    if (req.signal && onAbort) req.signal.removeEventListener('abort', onAbort);
  }
}
