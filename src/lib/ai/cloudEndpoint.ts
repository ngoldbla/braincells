/**
 * Optional bring-your-own cloud endpoints for devices that can't run an
 * on-device model: free OpenAI-compatible APIs that allow direct browser
 * calls (CORS) and need only the user's own API key, stored locally.
 *
 * Model ids are namespaced (`gemini/<model>`, `groq/<model>`) so they share
 * the column-config model field with OpenRouter, local WebLLM, and local
 * server ids. Each provider host is explicitly listed in the CSP.
 *
 * Note: NVIDIA NIM (integrate.api.nvidia.com) does not send CORS headers, so
 * a backend-less static app cannot call it directly from the browser.
 */

export type CloudProviderId = 'gemini' | 'groq';

export interface CloudProviderInfo {
  id: CloudProviderId;
  /** Display name. */
  label: string;
  /** Namespace stored in column config and model ids. */
  prefix: string;
  /** OpenAI-compatible base URL (no trailing slash). */
  baseUrl: string;
  /** Where the user gets a free API key. */
  keyUrl: string;
  /** Link text for the key page. */
  keyLinkLabel: string;
  /** Example shape of the key (placeholder only). */
  keyPlaceholder: string;
  /** localStorage key for the user's own key. */
  keyStorageKey: string;
  /** Short free-tier note shown next to the key form. */
  note: string;
}

export const CLOUD_PROVIDERS: Record<CloudProviderId, CloudProviderInfo> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    prefix: 'gemini/',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyLinkLabel: 'Get a free key at Google AI Studio',
    keyPlaceholder: 'AIza...',
    keyStorageKey: 'braincells.ai.cloud.gemini.key',
    note: 'Free API key from Google AI Studio; free-tier limits apply.',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    prefix: 'groq/',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    keyLinkLabel: 'Get a free key at Groq Console',
    keyPlaceholder: 'gsk_...',
    keyStorageKey: 'braincells.ai.cloud.groq.key',
    note: 'Free tier from Groq Console; rate limits apply.',
  },
};

export const CLOUD_PROVIDER_IDS: CloudProviderId[] = ['gemini', 'groq'];

export function cloudProviderOf(model: string): CloudProviderId | null {
  for (const id of CLOUD_PROVIDER_IDS) {
    if (model.startsWith(CLOUD_PROVIDERS[id].prefix)) return id;
  }
  return null;
}

export function isCloudModel(model: string): boolean {
  return cloudProviderOf(model) !== null;
}

/** Strip the provider namespace for display and for the API request. */
export function cloudModelId(model: string): string {
  const provider = cloudProviderOf(model);
  if (!provider) return model;
  return model.slice(CLOUD_PROVIDERS[provider].prefix.length);
}

/** Namespaced model id stored in column config. */
export function cloudModelKey(provider: CloudProviderId, id: string): string {
  return `${CLOUD_PROVIDERS[provider].prefix}${normalizeCloudModelId(provider, id)}`;
}

export function getCloudKey(provider: CloudProviderId): string | null {
  try {
    return localStorage.getItem(CLOUD_PROVIDERS[provider].keyStorageKey) || null;
  } catch {
    return null;
  }
}

export function setCloudKey(provider: CloudProviderId, key: string | null): void {
  try {
    const trimmed = key?.trim() ?? '';
    if (trimmed === '') localStorage.removeItem(CLOUD_PROVIDERS[provider].keyStorageKey);
    else localStorage.setItem(CLOUD_PROVIDERS[provider].keyStorageKey, trimmed);
  } catch {
    // Storage-restricted tab: the key still works for this dialog session.
  }
}

export type CloudErrorReason = 'auth' | 'rate-limit' | 'transient' | 'request';

/**
 * Classify a provider failure so callers can react appropriately: auth errors
 * stop without retrying, rate limits/transient outages back off, and other
 * 4xx request errors are the only ones worth retrying without a JSON schema.
 */
export function classifyCloudError(status: number, detail: string): CloudErrorReason {
  if (
    status === 401 ||
    status === 403 ||
    (status === 400 && /api[ _-]?key|auth|credential|unauthor/i.test(detail))
  ) {
    return 'auth';
  }
  if (status === 429) return 'rate-limit';
  if (status === 408 || (status >= 500 && status < 600)) return 'transient';
  return 'request';
}

/** HTTP failure from a cloud provider, carrying the status for retry logic. */
export class CloudRequestError extends Error {
  readonly status: number;
  readonly reason: CloudErrorReason;
  constructor(status: number, message: string, reason?: CloudErrorReason) {
    super(message);
    this.name = 'CloudRequestError';
    this.status = status;
    this.reason = reason ?? classifyCloudError(status, message);
  }
}

/**
 * Provider-reported model ids sometimes carry a `models/` prefix (Gemini) and
 * include non-chat models (embeddings, TTS, speech recognition). Normalize
 * for display/requests and drop entries that cannot fill a text cell.
 */
const NON_CHAT_MODEL: Record<CloudProviderId, RegExp> = {
  gemini:
    /embed|aqa|imagen|image|veo|lyria|tts|audio|native-audio|live|robotics|computer-use|deep-research/i,
  groq: /whisper|tts|embed|guard|moderation|rerank|playai|saba|prompt-guard/i,
};

export function normalizeCloudModelId(provider: CloudProviderId, raw: string): string {
  const trimmed = raw.trim();
  if (provider === 'gemini') return trimmed.replace(/^models\//, '');
  return trimmed;
}

/**
 * Filter out non-chat models and rank the remaining ones so a sensible,
 * fast cheap chat model leads. Stable for ties (provider order wins).
 */
export function rankCloudModels(provider: CloudProviderId, ids: string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of ids) {
    const id = normalizeCloudModelId(provider, raw);
    if (!id || seen.has(id) || NON_CHAT_MODEL[provider].test(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  const score = (id: string): number => {
    if (provider === 'gemini') {
      let s = 0;
      if (/preview|experimental|\bexp\b/i.test(id)) s += 20;
      if (/flash-lite/i.test(id)) s += 2;
      else if (/flash/i.test(id)) s += 0;
      else if (/pro/i.test(id)) s += 4;
      else s += 6;
      if (/thinking/i.test(id)) s += 3;
      return s;
    }
    let s = 0;
    if (/versatile/i.test(id)) s -= 3;
    if (/instruct/i.test(id)) s -= 2;
    if (/instant/i.test(id)) s -= 1;
    if (/scout|maverick|70b|120b/i.test(id)) s += 1;
    if (/preview|experimental/i.test(id)) s += 10;
    return s;
  };
  return clean
    .map((id, index) => ({ id, index, score: score(id) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.id);
}

/**
 * Pull a readable message out of a provider error body. Gemini's OpenAI-
 * compatible POST errors arrive as a one-element array (`[{"error":{...}}]`)
 * while its GET /models errors are a plain object, so unwrap both shapes
 * before falling back to the whitespace-collapsed raw text.
 */
async function errorDetail(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as unknown;
    const root = Array.isArray(parsed) ? parsed[0] : parsed;
    if (root && typeof root === 'object') {
      const record = root as { error?: unknown; message?: unknown };
      let message: unknown;
      if (typeof record.error === 'string') {
        message = record.error;
      } else if (record.error && typeof record.error === 'object') {
        message = (record.error as { message?: unknown }).message;
      }
      if (message === undefined) message = record.message;
      if (typeof message === 'string' && message.trim()) {
        return message.trim().slice(0, 220);
      }
    }
  } catch {
    // Non-JSON error body; fall through to the raw text.
  }
  return raw.replace(/\s+/g, ' ').trim().slice(0, 220);
}

function explainFailure(
  info: CloudProviderInfo,
  status: number,
  detail: string,
): { message: string; reason: CloudErrorReason } {
  const reason = classifyCloudError(status, detail);
  const cleanDetail = detail.replace(/[.!?。]+$/, '');
  const base = `${info.label} request failed (${status})${cleanDetail ? `: ${cleanDetail}` : ''}`;
  if (reason === 'auth') {
    return {
      message: `${base}. Check that your ${info.label} API key is valid.`,
      reason,
    };
  }
  if (reason === 'rate-limit') {
    return {
      message: `${base}. Free-tier rate limit reached — wait a moment or try fewer rows per request.`,
      reason,
    };
  }
  if (reason === 'transient') {
    return {
      message: `${base}. The provider is temporarily busy — wait a moment, then click Generate again.`,
      reason,
    };
  }
  return { message: base, reason };
}

/** Ask the provider for its model catalog using the user's own key. */
export async function listCloudModels(
  provider: CloudProviderId,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  const info = CLOUD_PROVIDERS[provider];
  const key = apiKey.trim();
  if (!key) {
    throw new CloudRequestError(
      401,
      `${info.label} API key is missing — paste your free API key first.`,
      'auth',
    );
  }
  const res = await fetchFn(`${info.baseUrl}/models`, {
    headers: { Authorization: `Bearer ${key}` },
    signal:
      typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined,
  });
  if (!res.ok) {
    const detail = await errorDetail(res);
    const explained = explainFailure(info, res.status, detail);
    throw new CloudRequestError(res.status, explained.message, explained.reason);
  }
  const body = (await res.json().catch(() => null)) as {
    data?: { id?: unknown }[];
  } | null;
  const ids = (body?.data ?? [])
    .map((m) => (typeof m?.id === 'string' ? m.id : ''))
    .filter((id) => id !== '');
  return rankCloudModels(provider, ids);
}

export interface CloudCompletionRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /** JSON schema for structured outputs (retried bare if the model rejects it). */
  responseSchema?: Record<string, unknown>;
  signal?: AbortSignal;
}

/** One chat completion against a bring-your-own cloud endpoint. */
export async function completeViaCloud(
  model: string,
  req: CloudCompletionRequest,
  fetchFn: typeof fetch = fetch,
  apiKey: string | null = null,
): Promise<string> {
  const provider = cloudProviderOf(model);
  if (!provider) throw new CloudRequestError(400, `Not a cloud endpoint model: ${model}`);
  const info = CLOUD_PROVIDERS[provider];
  const key = (apiKey ?? getCloudKey(provider) ?? '').trim();
  if (!key) {
    throw new CloudRequestError(
      401,
      `${info.label} API key is missing — add your free key in the model settings.`,
      'auth',
    );
  }
  const res = await fetchFn(`${info.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    signal: req.signal,
    body: JSON.stringify({
      model: cloudModelId(model),
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.prompt },
      ],
      temperature: req.temperature ?? 0,
      ...(req.topP !== undefined ? { top_p: req.topP } : {}),
      ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
      ...(req.responseSchema
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'cells', strict: true, schema: req.responseSchema },
            },
          }
        : {}),
    }),
  });
  if (!res.ok) {
    const detail = await errorDetail(res);
    const explained = explainFailure(info, res.status, detail);
    throw new CloudRequestError(res.status, explained.message, explained.reason);
  }
  const body = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown } }[];
  } | null;
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text === '') {
    throw new CloudRequestError(
      200,
      `${info.label} returned no text. Check that the selected model is a chat/instruct model and try again.`,
    );
  }
  return text;
}
