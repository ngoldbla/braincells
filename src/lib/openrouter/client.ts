/**
 * Minimal OpenRouter API client for the Phase 0 walking skeleton:
 * list `:free` models and run one test completion, browser-direct.
 */

export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

export interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
}

export function isFreeModel(model: Pick<OpenRouterModel, 'id'>): boolean {
  return model.id.endsWith(':free');
}

/** Fetch the model catalog and keep only `:free` variants (PRD R9). */
export async function listFreeModels(
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterModel[]> {
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/models`);
  if (!res.ok) throw new Error(`Model list failed (${res.status})`);
  const data = (await res.json()) as { data?: OpenRouterModel[] };
  return (data.data ?? []).filter(isFreeModel);
}

export interface CompletionResult {
  model: string;
  text: string;
}

/** HTTP failure from OpenRouter, carrying the status for 429 backoff logic. */
export class OpenRouterRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'OpenRouterRequestError';
    this.status = status;
  }
}

/**
 * The 404 OpenRouter returns when your account's provider preferences leave no
 * reachable provider for the chosen model — e.g. an "Allowed Providers" list
 * (set at openrouter.ai/settings/preferences) that excludes the only provider
 * serving a given `:free` model. Per OpenRouter's docs, per-request provider
 * settings are *merged* with the account list and can't widen it, so this can
 * only be resolved on the account — hence the pointer in the message.
 */
export class OpenRouterProviderError extends OpenRouterRequestError {
  readonly availableProviders: string[];
  readonly requestedProviders: string[];
  constructor(model: string, available: string[], requested: string[]) {
    const servedBy = available.length ? available.join(', ') : 'a provider';
    super(
      404,
      `“${model}” is only served by ${servedBy} on OpenRouter, but your account’s ` +
        `allowed-providers list${
          requested.length ? ` (${requested.join(', ')})` : ''
        } excludes it. Edit or clear “Allowed Providers” at ` +
        `https://openrouter.ai/settings/preferences, or pick a different model.`,
    );
    this.name = 'OpenRouterProviderError';
    this.availableProviders = available;
    this.requestedProviders = requested;
  }
}

/**
 * Turn a failed `/chat/completions` response body into a typed error. A 404
 * whose body is OpenRouter's "no allowed providers" shape becomes an
 * actionable OpenRouterProviderError; everything else keeps the raw status +
 * body so 429 backoff and generic surfacing still work.
 */
function toCompletionError(
  status: number,
  bodyText: string,
  model: string,
): OpenRouterRequestError {
  if (status === 404) {
    try {
      const parsed = JSON.parse(bodyText) as {
        error?: {
          message?: string;
          metadata?: { available_providers?: string[]; requested_providers?: string[] };
        };
      };
      const meta = parsed.error?.metadata;
      if (meta && /no allowed providers/i.test(parsed.error?.message ?? '')) {
        return new OpenRouterProviderError(
          model,
          meta.available_providers ?? [],
          meta.requested_providers ?? [],
        );
      }
    } catch {
      // Not the JSON shape we expected — fall through to the generic error.
    }
  }
  return new OpenRouterRequestError(
    status,
    `Completion failed (${status}): ${bodyText.slice(0, 300)}`,
  );
}

const APP_HEADERS = {
  // Identify the app per OpenRouter's attribution convention.
  'HTTP-Referer': 'https://github.com/ngoldbla/aisheets',
  'X-Title': 'Brain Cells',
};

/** Run one chat completion and return the response text. */
export async function runCompletion(
  apiKey: string,
  model: string,
  opts: { system?: string; prompt: string; maxTokens?: number; signal?: AbortSignal },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const messages: { role: string; content: string }[] = [];
  if (opts.system) messages.push({ role: 'system', content: opts.system });
  messages.push({ role: 'user', content: opts.prompt });
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...APP_HEADERS,
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: opts.maxTokens ?? 2048,
    }),
    signal: opts.signal,
  });
  if (!res.ok) {
    throw toCompletionError(res.status, await res.text(), model);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text === '') {
    throw new Error('Completion response contained no text');
  }
  return text;
}

/** Run one small hard-coded completion to prove the key works browser-direct. */
export async function runTestCompletion(
  apiKey: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CompletionResult> {
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...APP_HEADERS,
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'user',
          content: 'Reply with exactly: Brain Cells is connected.',
        },
      ],
      max_tokens: 32,
    }),
  });
  if (!res.ok) {
    throw toCompletionError(res.status, await res.text(), model);
  }
  const data = (await res.json()) as {
    model?: string;
    choices?: { message?: { content?: string } }[];
  };
  const text = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!text) throw new Error('Completion response contained no text');
  return { model: data.model ?? model, text };
}

/**
 * Prove the key works by completing on the first free model this account can
 * actually reach. Models whose providers are all excluded by the account's
 * allow-list fail with a provider 404 and are skipped; any other failure — bad
 * key, rate limit, network — stops immediately and surfaces as-is. If every
 * model is provider-restricted, the (actionable) provider error is thrown so
 * the user is pointed at their account settings rather than an opaque 404.
 */
export async function runTestCompletionOnFreeModels(
  apiKey: string,
  models: OpenRouterModel[],
  onAttempt: (model: OpenRouterModel) => void = () => {},
  fetchImpl: typeof fetch = fetch,
): Promise<CompletionResult> {
  if (!models.length) throw new Error('No :free models in the catalog');
  let lastProviderError: OpenRouterProviderError | undefined;
  for (const model of models) {
    onAttempt(model);
    try {
      return await runTestCompletion(apiKey, model.id, fetchImpl);
    } catch (err) {
      if (err instanceof OpenRouterProviderError) {
        lastProviderError = err;
        continue; // This model's providers are all disallowed — try the next.
      }
      throw err; // Bad key, rate limit, network: not something another model fixes.
    }
  }
  throw (
    lastProviderError ??
    new Error('No reachable :free models — none of the catalog’s free models completed.')
  );
}
