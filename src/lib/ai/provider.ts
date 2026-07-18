/**
 * Completion providers (PRD R10/R11): the generation scheduler is provider-
 * agnostic. OpenRouter models go over the network and are metered against
 * the free tier's daily request budget; `local/` models run fully on-device
 * via WebLLM — no key, no requests, no budget.
 */
import { runCompletion } from '../openrouter/client';
import { completeViaEndpoint, isEndpointModel } from './endpoint';
import { completeLocally, isLocalModel, prepareLocalEngine } from './local';

export interface CompletionRequest {
  system: string;
  prompt: string;
  /** Response token cap; scaled up for batched requests. */
  maxTokens?: number;
  /** Cancels the in-flight request (user Stop or per-request timeout). */
  signal?: AbortSignal;
}

export interface CompletionProvider {
  /** 'openrouter' requests are throttled and budget-metered; 'local'
   * (in-browser WebGPU) and 'endpoint' (local llama.cpp server) are not. */
  kind: 'openrouter' | 'local' | 'endpoint';
  /** One-time setup (e.g. the model weight download), reporting progress. */
  prepare(onProgress: (activity: string) => void): Promise<void>;
  complete(req: CompletionRequest): Promise<string>;
}

/** Build the provider for a column's configured model id. */
export function createProvider(model: string, apiKey: string | null): CompletionProvider {
  if (isLocalModel(model)) {
    return {
      kind: 'local',
      prepare: (onProgress) => prepareLocalEngine(model, onProgress),
      complete: (req) => completeLocally(model, req),
    };
  }
  if (isEndpointModel(model)) {
    return {
      kind: 'endpoint',
      prepare: async () => {},
      complete: (req) => completeViaEndpoint(model, req),
    };
  }
  if (!apiKey) throw new Error('Connect OpenRouter before generating.');
  return {
    kind: 'openrouter',
    prepare: async () => {},
    complete: (req) =>
      runCompletion(apiKey, model, {
        system: req.system,
        prompt: req.prompt,
        maxTokens: req.maxTokens,
        signal: req.signal,
      }),
  };
}
