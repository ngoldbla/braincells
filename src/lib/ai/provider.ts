/**
 * Completion providers (PRD R10/R11): the generation scheduler is provider-
 * agnostic. OpenRouter models go over the network and are metered against
 * the free tier's daily request budget; `local/` models run fully on-device
 * via WebLLM — no key, no requests, no budget.
 */
import { OpenRouterRequestError, runCompletion } from '../openrouter/client';
import { CloudRequestError, completeViaCloud, isCloudModel } from './cloudEndpoint';
import { completeViaEndpoint, EndpointRequestError, isEndpointModel } from './endpoint';
import { completeLocally, isLocalModel, prepareLocalEngine } from './local';

export interface CompletionRequest {
  system: string;
  prompt: string;
  /** Response token cap; scaled up for batched requests. */
  maxTokens?: number;
  /** 0 for deterministic transforms; raised for list-enumeration retries. */
  temperature?: number;
  topP?: number;
  /**
   * JSON schema the response must satisfy. Providers with constrained
   * decoding (WebLLM/XGrammar, llama.cpp grammars, OpenRouter structured
   * outputs) enforce it at generation time; servers that reject the request
   * are retried once without it and remembered as schema-less.
   */
  responseSchema?: Record<string, unknown>;
  /** Cancels the in-flight request (user Stop or per-request timeout). */
  signal?: AbortSignal;
}

export interface CompletionProvider {
  /** 'openrouter' requests are throttled and budget-metered; 'local'
   * (in-browser WebGPU), 'endpoint' (local llama.cpp server), and
   * bring-your-own cloud endpoints are not. */
  kind: 'openrouter' | 'local' | 'endpoint';
  /** One-time setup (e.g. the model weight download), reporting progress.
   * `signal` aborts waiting on the boot (the download itself may continue and
   * be reused by the next run). */
  prepare(onProgress: (activity: string) => void, signal?: AbortSignal): Promise<void>;
  complete(req: CompletionRequest): Promise<string>;
}

/** Build the provider for a column's configured model id. */
export function createProvider(model: string, apiKey: string | null): CompletionProvider {
  if (isLocalModel(model)) {
    return {
      kind: 'local',
      prepare: (onProgress, signal) => prepareLocalEngine(model, onProgress, signal),
      complete: (req) => completeLocally(model, req),
    };
  }
  if (isEndpointModel(model)) {
    // Older llama.cpp builds predate response_format json_schema; remember a
    // rejection so every later request isn't doubled by the retry.
    let schemaRejected = false;
    return {
      kind: 'endpoint',
      prepare: async () => {},
      complete: async (req) => {
        const responseSchema = schemaRejected ? undefined : req.responseSchema;
        try {
          return await completeViaEndpoint(model, { ...req, responseSchema });
        } catch (err) {
          // Only a 400/422 signals a schema rejection; auth, missing-model,
          // timeout and rate-limit responses must surface as-is on the first
          // call instead of being doubled.
          if (
            responseSchema &&
            err instanceof EndpointRequestError &&
            (err.status === 400 || err.status === 422)
          ) {
            const text = await completeViaEndpoint(model, {
              ...req,
              responseSchema: undefined,
            });
            schemaRejected = true;
            return text;
          }
          throw err;
        }
      },
    };
  }
  // Bring-your-own cloud endpoints (Google Gemini, Groq): key lives in
  // localStorage; retry a 4xx schema rejection without the schema like the
  // local server path does.
  if (isCloudModel(model)) {
    let schemaRejected = false;
    return {
      kind: 'endpoint',
      prepare: async () => {},
      complete: async (req) => {
        const responseSchema = schemaRejected ? undefined : req.responseSchema;
        try {
          return await completeViaCloud(model, { ...req, responseSchema });
        } catch (err) {
          if (
            responseSchema &&
            err instanceof CloudRequestError &&
            err.reason === 'request'
          ) {
            const text = await completeViaCloud(model, {
              ...req,
              responseSchema: undefined,
            });
            schemaRejected = true;
            return text;
          }
          throw err;
        }
      },
    };
  }
  if (!apiKey) throw new Error('Connect OpenRouter before generating.');
  // Not every OpenRouter model supports structured outputs; a 400 with a
  // schema attached means "not this model" — retry bare, then stop sending
  // schemas so the fallback doesn't double every request against the budget.
  let schemaRejected = false;
  return {
    kind: 'openrouter',
    prepare: async () => {},
    complete: async (req) => {
      const responseSchema = schemaRejected ? undefined : req.responseSchema;
      const run = (schema: Record<string, unknown> | undefined) =>
        runCompletion(apiKey, model, {
          system: req.system,
          prompt: req.prompt,
          maxTokens: req.maxTokens,
          temperature: req.temperature,
          topP: req.topP,
          responseSchema: schema,
          signal: req.signal,
        });
      try {
        return await run(responseSchema);
      } catch (err) {
        // Only a 400 signals a schema rejection: 404 (provider allow-list)
        // and 429 (rate limit) must keep their typed fast-fail/backoff paths.
        if (
          responseSchema &&
          err instanceof OpenRouterRequestError &&
          err.status === 400
        ) {
          const text = await run(undefined);
          schemaRejected = true;
          return text;
        }
        throw err;
      }
    },
  };
}
