/**
 * Local OpenAI-compatible servers (llama.cpp's llama-server, LM Studio,
 * Ollama): free inference on models the browser runtime can't execute —
 * notably the 1-bit/ternary Bonsai family (https://github.com/PrismML-Eng/
 * Bonsai-demo), whose GGUF builds fit a 27B model into laptop memory but
 * only run through llama.cpp, not WebGPU.
 *
 * The dialog probes the server's /models endpoint; whatever the server has
 * loaded shows up as selectable models. Ids are namespaced `endpoint/<id>`
 * so they share the column-config model field with OpenRouter and local ids.
 */

export const ENDPOINT_MODEL_PREFIX = 'endpoint/';

/** Where llama-server listens by default. */
export const DEFAULT_ENDPOINT_URL = 'http://localhost:8080/v1';

const ENDPOINT_URL_KEY = 'braincells.ai.endpointUrl';
const ENDPOINT_KEY_KEY = 'braincells.ai.endpointKey';

/** The command that serves the recommended Bonsai model, shown as a hint.
 * The :Q1_0 tag selects the 1-bit quant, which stock llama.cpp supports
 * (the ternary Q2_0 g128 files need PrismML's fork); without a tag,
 * llama.cpp falls back to the repo's full-precision F16 — a far larger
 * download. */
export const ENDPOINT_HINT_COMMAND = 'llama-server -hf prism-ml/Bonsai-4B-gguf:Q1_0';

export function isEndpointModel(model: string): boolean {
  return model.startsWith(ENDPOINT_MODEL_PREFIX);
}

/** Strip the endpoint/ namespace for display and for the server request. */
export function endpointModelId(model: string): string {
  return isEndpointModel(model) ? model.slice(ENDPOINT_MODEL_PREFIX.length) : model;
}

export function getEndpointUrl(): string {
  try {
    return localStorage.getItem(ENDPOINT_URL_KEY) || DEFAULT_ENDPOINT_URL;
  } catch {
    return DEFAULT_ENDPOINT_URL;
  }
}

/**
 * Validate and normalize a server URL. The app's CSP only permits
 * http://localhost and http://127.0.0.1, so reject anything else up front
 * instead of letting fetch fail with an opaque CSP/network error.
 */
export function normalizeEndpointUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Enter a local server URL.');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Enter a full URL, e.g. http://localhost:8080/v1');
  }
  if (url.protocol !== 'http:') {
    throw new Error('Local server URL must start with http://');
  }
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error(
      'Only local servers on localhost or 127.0.0.1 are allowed — remote endpoints are blocked by this app.',
    );
  }
  return trimmed;
}

export function setEndpointUrl(url: string): void {
  try {
    const normalized = normalizeEndpointUrl(url);
    if (normalized === DEFAULT_ENDPOINT_URL) {
      localStorage.removeItem(ENDPOINT_URL_KEY);
    } else {
      localStorage.setItem(ENDPOINT_URL_KEY, normalized);
    }
  } catch {}
}

/** Optional bearer token for local servers that require one (e.g. llama.cpp --api-key). */
export function getEndpointKey(): string | null {
  try {
    return localStorage.getItem(ENDPOINT_KEY_KEY) || null;
  } catch {
    return null;
  }
}

export function setEndpointKey(key: string | null): void {
  try {
    const trimmed = key?.trim() ?? '';
    if (trimmed === '') localStorage.removeItem(ENDPOINT_KEY_KEY);
    else localStorage.setItem(ENDPOINT_KEY_KEY, trimmed);
  } catch {}
}

/** Local servers auto-detected when no saved server is running. */
export const LOCAL_SERVER_CANDIDATES = [
  DEFAULT_ENDPOINT_URL,
  'http://localhost:11434/v1',
  'http://localhost:1234/v1',
] as const;

export interface DetectedLocalServer {
  url: string;
  models: string[];
}

/**
 * Look for a local OpenAI-compatible server on the common ports — llama.cpp,
 * Ollama, LM Studio — so a running server is plug-and-play. The saved URL is
 * tried first; the saved bearer key is only sent to that saved URL, never to
 * the other ports. Resolves to the first responder with at least one model,
 * or null when nothing is running.
 */
export async function detectLocalServer(
  savedUrl: string = getEndpointUrl(),
  fetchFn: typeof fetch = fetch,
  apiKey: string | null = getEndpointKey(),
): Promise<DetectedLocalServer | null> {
  const candidates = [...new Set<string>([savedUrl, ...LOCAL_SERVER_CANDIDATES])];
  const attempts = await Promise.all(
    candidates.map(async (url): Promise<DetectedLocalServer | null> => {
      try {
        const models = await listEndpointModels(
          url,
          fetchFn,
          url === savedUrl ? apiKey : null,
        );
        return models.length > 0 ? { url, models } : null;
      } catch {
        return null;
      }
    }),
  );
  return attempts.find((found): found is DetectedLocalServer => found !== null) ?? null;
}

/** Extra headers for local-server requests (Authorization only when set). */
export function endpointHeaders(
  apiKey: string | null = getEndpointKey(),
): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/**
 * Ask the server what it has loaded. A quick timeout keeps the dialog
 * snappy when no server is running (the common case).
 */
export async function listEndpointModels(
  baseUrl: string = getEndpointUrl(),
  fetchFn: typeof fetch = fetch,
  apiKey: string | null = getEndpointKey(),
): Promise<string[]> {
  const res = await fetchFn(`${baseUrl}/models`, {
    headers: endpointHeaders(apiKey),
    signal:
      typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(2_000) : undefined,
  });
  if (!res.ok) throw new Error(`Local server answered ${res.status}`);
  const body = (await res.json()) as { data?: { id?: unknown }[] };
  return (body.data ?? [])
    .map((m) => (typeof m.id === 'string' ? m.id : ''))
    .filter((id) => id !== '');
}

export interface EndpointCompletionRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /** JSON schema for grammar-constrained decoding (llama.cpp json_schema). */
  responseSchema?: Record<string, unknown>;
  signal?: AbortSignal;
}

/** HTTP failure from the local server, carrying the status so the provider
 * can tell a schema rejection (4xx) from a server-side failure. */
export class EndpointRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'EndpointRequestError';
    this.status = status;
  }
}

/** One chat completion against the local server. */
export async function completeViaEndpoint(
  model: string,
  req: EndpointCompletionRequest,
  baseUrl: string = getEndpointUrl(),
  fetchFn: typeof fetch = fetch,
  apiKey: string | null = getEndpointKey(),
): Promise<string> {
  const res = await fetchFn(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...endpointHeaders(apiKey) },
    signal: req.signal,
    body: JSON.stringify({
      model: endpointModelId(model),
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
    const detail = await res.text().catch(() => '');
    throw new EndpointRequestError(
      res.status,
      `Local server request failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`,
    );
  }
  const body = (await res.json()) as {
    choices?: { message?: { content?: unknown } }[];
  };
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text === '') {
    throw new EndpointRequestError(
      200,
      'The local server returned no text. Check that the model is a chat/instruct model and still loaded.',
    );
  }
  return text;
}
