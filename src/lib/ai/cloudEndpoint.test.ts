import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CloudRequestError,
  classifyCloudError,
  cloudModelId,
  cloudModelKey,
  cloudProviderOf,
  completeViaCloud,
  getCloudKey,
  isCloudModel,
  listCloudModels,
  normalizeCloudModelId,
  rankCloudModels,
  setCloudKey,
} from './cloudEndpoint';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cloud model namespaces', () => {
  it('namespaces and strips provider prefixes', () => {
    expect(isCloudModel('gemini/gemini-2.5-flash')).toBe(true);
    expect(cloudProviderOf('groq/llama-3.3-70b-versatile')).toBe('groq');
    expect(cloudModelId('gemini/gemini-2.5-flash')).toBe('gemini-2.5-flash');
    expect(cloudModelKey('groq', 'llama-3.3-70b-versatile')).toBe(
      'groq/llama-3.3-70b-versatile',
    );
    expect(isCloudModel('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC')).toBe(false);
    expect(isCloudModel('endpoint/mock-local')).toBe(false);
    expect(isCloudModel('mock/mock-model:free')).toBe(false);
    expect(cloudProviderOf('mock/mock-model:free')).toBeNull();
  });

  it('normalizes Gemini models/ prefixes', () => {
    expect(normalizeCloudModelId('gemini', 'models/gemini-2.5-flash')).toBe(
      'gemini-2.5-flash',
    );
    expect(normalizeCloudModelId('groq', 'llama-3.3-70b-versatile')).toBe(
      'llama-3.3-70b-versatile',
    );
  });

  it('stores each provider key separately and locally only', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    expect(getCloudKey('gemini')).toBeNull();
    setCloudKey('gemini', '  gem-key  ');
    setCloudKey('groq', 'groq-key');
    expect(getCloudKey('gemini')).toBe('gem-key');
    expect(getCloudKey('groq')).toBe('groq-key');
    setCloudKey('gemini', null);
    expect(getCloudKey('gemini')).toBeNull();
    expect(getCloudKey('groq')).toBe('groq-key');
  });
});

describe('rankCloudModels', () => {
  it('drops embed/audio/image models and normalizes Gemini ids', () => {
    const ids = rankCloudModels('gemini', [
      'models/text-embedding-004',
      'models/gemini-2.5-pro',
      'models/gemini-2.5-flash',
      'models/gemini-2.5-flash-image',
      'models/gemini-2.5-flash-preview-05-20',
      'models/gemini-2.5-flash',
      'models/veo-3',
    ]);
    expect(ids[0]).toBe('gemini-2.5-flash');
    expect(ids).not.toContain('text-embedding-004');
    expect(ids).not.toContain('gemini-2.5-flash-image');
    expect(ids).not.toContain('veo-3');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.indexOf('gemini-2.5-flash')).toBeLessThan(ids.indexOf('gemini-2.5-pro'));
    expect(ids.indexOf('gemini-2.5-flash')).toBeLessThan(
      ids.indexOf('gemini-2.5-flash-preview-05-20'),
    );
  });

  it('filters Groq non-chat models and prefers chat-instruct models', () => {
    const ids = rankCloudModels('groq', [
      'whisper-large-v3',
      'playai-tts',
      'llama-guard-4-12b',
      'some-preview-model',
      'llama-3.1-8b-instant',
      'llama-3.3-70b-versatile',
    ]);
    expect(ids).toEqual([
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'some-preview-model',
    ]);
  });
});

describe('listCloudModels', () => {
  it('probes the provider models endpoint with the bearer key', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'models/embedding-001' },
              { id: 'models/gemini-2.5-flash' },
              { id: 'models/gemini-2.5-pro' },
            ],
          }),
          { status: 200 },
        ),
    );
    const ids = await listCloudModels('gemini', 'gem-key', fetchMock);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/models',
    );
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: 'Bearer gem-key',
    });
    expect(ids).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro']);
  });

  it('explains an invalid key readably', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ error: { message: 'Please pass a valid API key' } }),
          { status: 400 },
        ),
    );
    await expect(listCloudModels('gemini', 'bad-key', fetchMock)).rejects.toThrow(
      /Check that your Google Gemini API key is valid/,
    );
  });

  it('rejects an empty key before making a request', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    await expect(listCloudModels('groq', '   ', fetchMock)).rejects.toThrow(
      /API key is missing/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('completeViaCloud', () => {
  it('sends an OpenAI-compatible completion with the namespaced model stripped', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'Tokyo' } }] }), {
          status: 200,
        }),
    );
    const text = await completeViaCloud(
      'groq/llama-3.3-70b-versatile',
      {
        system: 'sys',
        prompt: 'Name one city.',
        maxTokens: 64,
        responseSchema: { type: 'object' },
      },
      fetchMock,
      'groq-key',
    );
    expect(text).toBe('Tokyo');
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe('https://api.groq.com/openai/v1/chat/completions');
    const headers = call?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer groq-key');
    const body = JSON.parse(String(call?.[1]?.body));
    expect(body.model).toBe('llama-3.3-70b-versatile');
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Name one city.' },
    ]);
    expect(body.max_tokens).toBe(64);
    expect(body.response_format.json_schema.strict).toBe(true);
  });

  it('uses the stored provider key when none is passed', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    setCloudKey('gemini', 'stored-gem-key');
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
          status: 200,
        }),
    );
    await completeViaCloud(
      'gemini/gemini-2.5-flash',
      { system: 's', prompt: 'p' },
      fetchMock,
    );
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer stored-gem-key');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    );
  });

  it('explains rate-limit failures and rejects empty output', async () => {
    const rateLimited = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
          status: 429,
        }),
    );
    await expect(
      completeViaCloud('groq/x', { system: 's', prompt: 'p' }, rateLimited, 'k'),
    ).rejects.toThrow(/Free-tier rate limit reached/);

    const empty = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), {
          status: 200,
        }),
    );
    await expect(
      completeViaCloud('groq/x', { system: 's', prompt: 'p' }, empty, 'k'),
    ).rejects.toThrow(/returned no text/);
  });

  it('unwraps Gemini array-wrapped 503 errors and classifies them as transient', async () => {
    const highDemand = vi.fn<typeof fetch>(
      async () =>
        new Response(
          '[{\n  "error": {\n    "code": 503,\n    "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.",\n    "status": "UNAVAILABLE"\n  }\n}]',
          { status: 503, headers: { 'Content-Type': 'application/json; charset=UTF-8' } },
        ),
    );
    const err = await completeViaCloud(
      'gemini/gemini-flash-latest',
      { system: 's', prompt: 'p' },
      highDemand,
      'k',
    ).catch((e) => e);
    expect(err).toBeInstanceOf(CloudRequestError);
    expect(err.status).toBe(503);
    expect(err.reason).toBe('transient');
    expect(err.message).toContain(
      'Google Gemini request failed (503): This model is currently experiencing high demand',
    );
    expect(err.message).toContain('temporarily busy');
    expect(err.message).not.toContain('[{');
    expect(err.message).not.toContain('..');
  });

  it('unwraps Gemini array-wrapped 400 invalid-key errors and classifies them as auth', async () => {
    const badKey = vi.fn<typeof fetch>(
      async () =>
        new Response(
          '[{\n  "error": {\n    "code": 400,\n    "message": "Please pass a valid API key",\n    "status": "INVALID_ARGUMENT"\n  }\n}]',
          { status: 400 },
        ),
    );
    const err = await completeViaCloud(
      'gemini/gemini-2.5-flash',
      { system: 's', prompt: 'p' },
      badKey,
      'k',
    ).catch((e) => e);
    expect(err).toBeInstanceOf(CloudRequestError);
    expect(err.reason).toBe('auth');
    expect(err.message).toBe(
      'Google Gemini request failed (400): Please pass a valid API key. Check that your Google Gemini API key is valid.',
    );
    expect(err.message).not.toContain('[{\n');
  });
});

describe('classifyCloudError', () => {
  it('separates auth, rate limits, transient outages, and plain request errors', () => {
    expect(classifyCloudError(401, 'Invalid API Key')).toBe('auth');
    expect(classifyCloudError(400, 'Please pass a valid API key')).toBe('auth');
    expect(classifyCloudError(400, 'Missing or invalid Authorization header.')).toBe(
      'auth',
    );
    expect(classifyCloudError(429, 'rate limit')).toBe('rate-limit');
    expect(classifyCloudError(503, 'high demand')).toBe('transient');
    expect(classifyCloudError(500, 'boom')).toBe('transient');
    expect(classifyCloudError(400, 'response_format json_schema is not supported')).toBe(
      'request',
    );
  });
});
