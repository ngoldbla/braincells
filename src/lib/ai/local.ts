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
    name: 'Qwen 2.5 0.5B — on this device (~0.5 GB download)',
  },
  {
    id: 'local/Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 1.5B — on this device (~1.6 GB download)',
  },
  {
    id: 'local/SmolLM2-1.7B-Instruct-q4f16_1-MLC',
    name: 'SmolLM2 1.7B — on this device (~1.8 GB download)',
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
    name: 'Qwen 2.5 0.5B (compatibility) — on this device (~0.5 GB download)',
  },
];

export interface LocalCompletionRequest {
  system: string;
  prompt: string;
  /** JSON schema enforced at decode time via WebLLM's XGrammar backend. */
  responseSchema?: Record<string, unknown>;
}

export interface LocalEngine {
  complete(req: LocalCompletionRequest): Promise<string>;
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
  return raw;
}

async function webllmEngine(
  modelId: string,
  onProgress: (activity: string) => void,
): Promise<LocalEngine> {
  // WebLLM is several MB of JS; load it only when a local model is used.
  const webllm = await import('@mlc-ai/web-llm');
  const engine = await webllm.CreateMLCEngine(modelId, {
    initProgressCallback: (p) => {
      onProgress(
        p.progress < 1
          ? `preparing on-device model — ${Math.round(p.progress * 100)}%`
          : 'loading on-device model',
      );
    },
  });
  return {
    complete: async ({ system, prompt, responseSchema }) => {
      const res = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
        temperature: 0,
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
  };
}

/**
 * One engine per model id, kept for the session: the first prepare pays the
 * download/compile cost, every later run reuses it.
 */
const engines = new Map<string, Promise<LocalEngine>>();

function getEngine(
  model: string,
  onProgress: (activity: string) => void,
): Promise<LocalEngine> {
  const modelId = model.slice(LOCAL_MODEL_PREFIX.length);
  let engine = engines.get(modelId);
  if (!engine) {
    const factory = globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY ?? webllmEngine;
    engine = factory(modelId, onProgress);
    engines.set(modelId, engine);
    // A failed boot (out of GPU memory, download aborted) must not poison
    // every later attempt.
    engine.catch(() => engines.delete(modelId));
  }
  return engine;
}

/** Download/compile the model up front so progress lands before generation. */
export async function prepareLocalEngine(
  model: string,
  onProgress: (activity: string) => void,
): Promise<void> {
  try {
    await getEngine(model, onProgress);
  } catch (err) {
    const fallback = f16FallbackModel(model, err);
    if (!fallback) throw new Error(localErrorMessage(err));
    try {
      await getEngine(fallback, onProgress);
      // Point the originally selected model id at the working fallback so
      // completeLocally (which resolves by model id) reuses the engine.
      const fallbackId = fallback.slice(LOCAL_MODEL_PREFIX.length);
      const fallbackEngine = engines.get(fallbackId);
      if (fallbackEngine)
        engines.set(model.slice(LOCAL_MODEL_PREFIX.length), fallbackEngine);
    } catch (fallbackErr) {
      throw new Error(localErrorMessage(fallbackErr));
    }
  }
}

/** Run one completion on the device. */
export async function completeLocally(
  model: string,
  req: LocalCompletionRequest,
): Promise<string> {
  try {
    const engine = await getEngine(model, () => {});
    return await engine.complete(req);
  } catch (err) {
    throw new Error(localErrorMessage(err));
  }
}
