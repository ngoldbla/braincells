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
  await getEngine(model, onProgress);
}

/** Run one completion on the device. */
export async function completeLocally(
  model: string,
  req: LocalCompletionRequest,
): Promise<string> {
  const engine = await getEngine(model, () => {});
  return engine.complete(req);
}
