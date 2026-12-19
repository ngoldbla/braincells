/**
 * Minimal OpenRouter API client for the Phase 0 walking skeleton:
 * list `:free` models and run one test completion, browser-direct.
 */

export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

export interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
  created?: number;
  /** Dollars per token, as strings ("0" for free models). */
  pricing?: { prompt?: string; completion?: string };
  architecture?: {
    modality?: string;
    input_modalities?: string[];
    output_modalities?: string[];
  };
  /** Request parameters the model's providers accept (OpenRouter metadata). */
  supported_parameters?: string[];
}

export function isFreeModel(model: Pick<OpenRouterModel, 'id'>): boolean {
  return model.id.endsWith(':free');
}

/** Models whose output isn't text can't fill a spreadsheet cell. */
function hasTextOutput(model: OpenRouterModel): boolean {
  const arch = model.architecture;
  if (!arch) return true;
  if (Array.isArray(arch.output_modalities)) {
    return arch.output_modalities.includes('text');
  }
  if (typeof arch.modality === 'string') {
    const output = arch.modality.split('->')[1];
    return output ? output.split('+').includes('text') : true;
  }
  return true;
}

/**
 * OpenRouter hosts specialized tool-calling endpoints (for example
 * scaledown/toolcall-fast:free) that advertise only tool_choice/tools and
 * don't do ordinary chat completions. They can't autofill a column.
 */
export function isToolOnlyModel(model: OpenRouterModel): boolean {
  const params = model.supported_parameters;
  if (!Array.isArray(params) || params.length === 0) return false;
  return params.every((p) => p === 'tools' || p === 'tool_choice');
}

/** A model that can do ordinary text-in/text-out completion for a column. */
export function isGeneralChatModel(model: OpenRouterModel): boolean {
  return hasTextOutput(model) && !isToolOnlyModel(model);
}

/** Whether the model's providers advertise JSON-schema structured outputs. */
export function supportsStructuredOutputs(model: OpenRouterModel): boolean {
  const params = model.supported_parameters ?? [];
  return params.includes('structured_outputs') || params.includes('response_format');
}

/**
 * Pick the models worth showing for autofill, best default first: ordinary
 * text chat models only (drops tool-only and non-text endpoints), `~`-prefixed
 * alias entries last, structured-output support preferred, catalog order
 * otherwise. OpenRouter's catalog order is newest-first and can lead with a
 * specialized model that fails at plain chat, so never take it verbatim.
 */
export function rankFreeModels(models: OpenRouterModel[]): OpenRouterModel[] {
  return models
    .map((model, index) => ({ model, index }))
    .filter(({ model }) => isGeneralChatModel(model))
    .sort((a, b) => {
      const aHidden = a.model.id.startsWith('~') ? 1 : 0;
      const bHidden = b.model.id.startsWith('~') ? 1 : 0;
      if (aHidden !== bHidden) return aHidden - bHidden;
      const aStructured = supportsStructuredOutputs(a.model) ? 0 : 1;
      const bStructured = supportsStructuredOutputs(b.model) ? 0 : 1;
      if (aStructured !== bStructured) return aStructured - bStructured;
      return a.index - b.index;
    })
    .map(({ model }) => model);
}

/** Fetch the full model catalog (free and paid). */
export async function listModels(
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterModel[]> {
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/models`);
  if (!res.ok) throw new Error(`Model list failed (${res.status})`);
  const data = (await res.json()) as { data?: OpenRouterModel[] };
  return data.data ?? [];
}

/** Fetch the model catalog and keep only `:free` variants (PRD R9). */
export async function listFreeModels(
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterModel[]> {
  return (await listModels(fetchImpl)).filter(isFreeModel);
}

/**
 * Human-readable per-token price for a paid model, or null when the model is
 * free (zero pricing) or the catalog omitted pricing. OpenRouter quotes prices
 * in dollars *per token*; users think in millions of tokens, so scale up.
 */
export function modelPriceLabel(model: OpenRouterModel): string | null {
  const prompt = Number(model.pricing?.prompt ?? 0);
  const completion = Number(model.pricing?.completion ?? 0);
  if (!(prompt > 0) && !(completion > 0)) return null;
  const perMillion = (n: number) => `$${(n * 1_000_000).toFixed(2)}`;
  return `${perMillion(prompt)} in / ${perMillion(completion)} out per 1M tokens`;
}

export interface CompletionResult {
  model: string;
  text: string;
}

/** The account facts we read from `/auth/key` to size the local budget. */
export interface OpenRouterKeyInfo {
  /** False once the account has ever bought credits — raises the daily cap. */
  isFreeTier: boolean;
  /** Hard credit limit in dollars, or null for pay-as-you-go. */
  limit: number | null;
  limitRemaining: number | null;
  /** Dollars spent on this key so far. */
  usage: number;
}

/**
 * Look up the connected key's account status (PRD R11e). Credited accounts
 * report `is_free_tier: false` and are allowed OpenRouter's higher daily
 * request cap, which the app mirrors locally so it stops throttling them at
 * the free-tier number.
 */
export async function fetchKeyInfo(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterKeyInfo> {
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/auth/key`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`Key lookup failed (${res.status})`);
  const body = (await res.json()) as {
    data?: {
      is_free_tier?: boolean;
      limit?: number | null;
      limit_remaining?: number | null;
      usage?: number;
    };
  };
  const data = body.data ?? {};
  return {
    isFreeTier: data.is_free_tier !== false,
    limit: data.limit ?? null,
    limitRemaining: data.limit_remaining ?? null,
    usage: typeof data.usage === 'number' ? data.usage : 0,
  };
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
 * The 404 OpenRouter returns when the account's privacy / data-policy
 * settings exclude every endpoint for a free model ("No endpoints found
 * matching your data policy" / "0 endpoints ... guardrail restrictions and
 * data policy"). Settings are account-wide, but reachability can still vary
 * by model's provider, so a run stops with the fix while the connection test
 * tries the next free model.
 */
export class OpenRouterDataPolicyError extends OpenRouterRequestError {
  constructor(model: string, detail: string) {
    super(
      404,
      `OpenRouter blocked “${model}” under your account's data-policy settings${
        detail ? ` (${detail.slice(0, 180)})` : ''
      }. Free models usually require enabling “Free endpoints that may train on request data” and “Free endpoints that may publish prompts” at https://openrouter.ai/settings/privacy — then retry, pick a different free model, or use an on-device model (no key) instead.`,
    );
    this.name = 'OpenRouterDataPolicyError';
  }
}

/**
 * Turn a failed `/chat/completions` response body into a typed error. A 404
 * whose body is OpenRouter's "no allowed providers" shape becomes an
 * actionable OpenRouterProviderError; its data-policy/guardrail shape becomes
 * OpenRouterDataPolicyError; everything else keeps the raw status + body so
 * 429 backoff and generic surfacing still work.
 */
function toCompletionError(
  status: number,
  bodyText: string,
  model: string,
): OpenRouterRequestError {
  let parsedMessage = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?:
        | {
            message?: unknown;
            metadata?: { available_providers?: string[]; requested_providers?: string[] };
          }
        | string;
      message?: unknown;
    };
    if (typeof parsed.error === 'string') parsedMessage = parsed.error;
    else if (parsed.error && typeof parsed.error === 'object') {
      parsedMessage =
        typeof parsed.error.message === 'string' ? parsed.error.message : '';
    }
    if (!parsedMessage && typeof parsed.message === 'string')
      parsedMessage = parsed.message;
    if (status === 404 && parsed.error && typeof parsed.error === 'object') {
      const message = parsedMessage;
      const meta = parsed.error.metadata;
      if (meta && /no allowed providers/i.test(message)) {
        return new OpenRouterProviderError(
          model,
          meta.available_providers ?? [],
          meta.requested_providers ?? [],
        );
      }
      if (
        /no endpoints? .*(?:data policy|guardrail)|matching your .*?(?:data )?policy|guardrail restrictions and data policy/i.test(
          message,
        )
      ) {
        return new OpenRouterDataPolicyError(model, message);
      }
    }
  } catch {
    // Not JSON — fall through with the raw body below.
  }
  if (status === 401 || status === 403) {
    return new OpenRouterRequestError(
      status,
      `OpenRouter rejected your API key (${status})${parsedMessage ? `: ${parsedMessage}` : ''}. Reconnect OpenRouter or paste a valid key in the OpenRouter card.`,
    );
  }
  const detail = parsedMessage ? parsedMessage.slice(0, 300) : bodyText.slice(0, 300);
  if (status === 429) {
    return new OpenRouterRequestError(
      status,
      `Completion failed (429): ${detail} — rate limit reached; wait a moment and retry.`,
    );
  }
  return new OpenRouterRequestError(status, `Completion failed (${status}): ${detail}`);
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
  opts: {
    system?: string;
    prompt: string;
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    /** JSON schema for OpenRouter structured outputs (response_format). */
    responseSchema?: Record<string, unknown>;
    signal?: AbortSignal;
  },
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
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(opts.topP !== undefined ? { top_p: opts.topP } : {}),
      ...(opts.responseSchema
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'cells', strict: true, schema: opts.responseSchema },
            },
          }
        : {}),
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
      // Reasoning models can spend a small token cap entirely on hidden
      // reasoning and then return empty content; leave room for both.
      max_tokens: 512,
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
  let lastDataPolicyError: OpenRouterDataPolicyError | undefined;
  let lastRateLimitError: OpenRouterRequestError | undefined;
  let lastEmptyError: Error | undefined;
  for (const model of models) {
    onAttempt(model);
    try {
      return await runTestCompletion(apiKey, model.id, fetchImpl);
    } catch (err) {
      if (err instanceof OpenRouterProviderError) {
        lastProviderError = err;
        continue; // This model's providers are all disallowed — try the next.
      }
      if (err instanceof OpenRouterDataPolicyError) {
        // Data-policy reachability is per endpoint's requirements; a blocked
        // model doesn't prove another free model is blocked too.
        lastDataPolicyError = err;
        continue;
      }
      // A 429 here can be a specific upstream provider throttling one free
      // model ("Provider returned error") rather than the account's own rate
      // limit, so try the remaining free models before giving up.
      if (err instanceof OpenRouterRequestError && err.status === 429) {
        lastRateLimitError = err;
        continue;
      }
      // A specialized model that answered without text isn't proof the key
      // is broken — move on to the next free model.
      if (err instanceof Error && /contained no text/i.test(err.message)) {
        lastEmptyError = err;
        continue;
      }
      throw err; // Bad key, network: not something another model fixes.
    }
  }
  throw (
    lastProviderError ??
    lastDataPolicyError ??
    lastRateLimitError ??
    lastEmptyError ??
    new Error('No reachable :free models — none of the catalog’s free models completed.')
  );
}
