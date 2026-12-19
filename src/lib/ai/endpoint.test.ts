import { describe, expect, it, vi } from 'vitest';
import {
  completeViaEndpoint,
  DEFAULT_ENDPOINT_URL,
  detectLocalServer,
  ENDPOINT_MODEL_PREFIX,
  endpointHeaders,
  endpointModelId,
  isEndpointModel,
  LOCAL_SERVER_CANDIDATES,
  listEndpointModels,
  normalizeEndpointUrl,
} from './endpoint';

describe('isEndpointModel / endpointModelId', () => {
  it('recognizes namespaced ids and strips the prefix', () => {
    expect(isEndpointModel('endpoint/Ternary-Bonsai-4B')).toBe(true);
    expect(isEndpointModel('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC')).toBe(false);
    expect(isEndpointModel('deepseek/deepseek-chat:free')).toBe(false);
    expect(endpointModelId(`${ENDPOINT_MODEL_PREFIX}bonsai-8b`)).toBe('bonsai-8b');
    expect(endpointModelId('bare-id')).toBe('bare-id');
  });
});

describe('normalizeEndpointUrl', () => {
  it('accepts localhost/127.0.0.1 http URLs and strips trailing slashes', () => {
    expect(normalizeEndpointUrl(' http://localhost:11434/v1/ ')).toBe(
      'http://localhost:11434/v1',
    );
    expect(normalizeEndpointUrl('http://127.0.0.1:8080/v1///')).toBe(
      'http://127.0.0.1:8080/v1',
    );
  });

  it('rejects remote hosts and non-http schemes (the CSP blocks them)', () => {
    expect(() => normalizeEndpointUrl('http://api.example.com/v1')).toThrow(
      /localhost or 127\.0\.0\.1/,
    );
    expect(() => normalizeEndpointUrl('https://api.example.com/v1')).toThrow(
      /must start with http/,
    );
    expect(() => normalizeEndpointUrl('https://localhost:8080/v1')).toThrow(
      /must start with http/,
    );
    expect(() => normalizeEndpointUrl('not a url')).toThrow(/full URL/);
    expect(() => normalizeEndpointUrl('   ')).toThrow(/Enter a local server URL/);
  });
});

describe('endpointHeaders', () => {
  it('adds a bearer token only when a key is provided', () => {
    expect(endpointHeaders('secret')).toEqual({ Authorization: 'Bearer secret' });
    expect(endpointHeaders(null)).toEqual({});
  });
});

describe('listEndpointModels', () => {
  it('returns the ids the server reports', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ data: [{ id: 'Ternary-Bonsai-4B' }, { id: 'bonsai-8b' }] }),
          { status: 200 },
        ),
    );
    const ids = await listEndpointModels(DEFAULT_ENDPOINT_URL, fetchMock);
    expect(ids).toEqual(['Ternary-Bonsai-4B', 'bonsai-8b']);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${DEFAULT_ENDPOINT_URL}/models`);
  });

  it('sends an Authorization header when an API key is configured', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ data: [{ id: 'm' }] }), { status: 200 }),
    );
    await listEndpointModels('http://localhost:11434/v1', fetchMock, 'local-secret');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: 'Bearer local-secret',
    });
  });

  it('throws when no server answers usefully', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 503 }));
    await expect(listEndpointModels(DEFAULT_ENDPOINT_URL, fetchMock)).rejects.toThrow(
      '503',
    );
  });
});

describe('detectLocalServer', () => {
  it('finds a running Ollama server without configuration', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('http://localhost:11434/v1')) {
        return new Response(JSON.stringify({ data: [{ id: 'llama3.2' }] }), {
          status: 200,
        });
      }
      throw new TypeError('connection refused');
    });
    const found = await detectLocalServer(DEFAULT_ENDPOINT_URL, fetchMock, null);
    expect(found).toEqual({
      url: 'http://localhost:11434/v1',
      models: ['llama3.2'],
    });
    const probed = fetchMock.mock.calls.map((call) => String(call[0]));
    for (const candidate of LOCAL_SERVER_CANDIDATES) {
      expect(probed).toContain(`${candidate}/models`);
    }
  });

  it('prefers the saved server URL when several answer', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ data: [{ id: 'saved-model' }] }), { status: 200 }),
    );
    const found = await detectLocalServer('http://localhost:9999/v1', fetchMock, null);
    expect(found?.url).toBe('http://localhost:9999/v1');
    expect(found?.models).toEqual(['saved-model']);
  });

  it('only sends the saved bearer key to the saved URL, not the other ports', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('http://localhost:11434/v1')) {
        return new Response(JSON.stringify({ data: [{ id: 'llama3.2' }] }), {
          status: 200,
        });
      }
      throw new TypeError('connection refused');
    });
    await detectLocalServer('http://localhost:11434/v1', fetchMock, 'local-secret');
    const withAuth = fetchMock.mock.calls.filter((call) => {
      const headers = call[1]?.headers as Record<string, string> | undefined;
      return headers?.Authorization === 'Bearer local-secret';
    });
    expect(withAuth.length).toBe(1);
    expect(String(withAuth[0]?.[0])).toBe('http://localhost:11434/v1/models');
  });

  it('returns null when no local server responds', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('connection refused');
    });
    await expect(
      detectLocalServer(DEFAULT_ENDPOINT_URL, fetchMock, null),
    ).resolves.toBeNull();
  });
});

describe('completeViaEndpoint', () => {
  it('sends an OpenAI-style chat completion and returns the text', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'Paris' } }] }), {
          status: 200,
        }),
    );
    const text = await completeViaEndpoint(
      'endpoint/Ternary-Bonsai-4B',
      { system: 'sys', prompt: 'Capital of France?', maxTokens: 64 },
      DEFAULT_ENDPOINT_URL,
      fetchMock,
    );
    expect(text).toBe('Paris');
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe(`${DEFAULT_ENDPOINT_URL}/chat/completions`);
    const body = JSON.parse(String(call?.[1]?.body));
    // The endpoint/ namespace is ours, not the server's.
    expect(body.model).toBe('Ternary-Bonsai-4B');
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Capital of France?' },
    ]);
    expect(body.max_tokens).toBe(64);
  });

  it('sends the configured bearer token alongside the JSON content type', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
          status: 200,
        }),
    );
    await completeViaEndpoint(
      'endpoint/x',
      { system: 's', prompt: 'p' },
      'http://localhost:11434/v1',
      fetchMock,
      'local-secret',
    );
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBe('Bearer local-secret');
  });

  it('sends a json_schema response_format only when a schema is given', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
          status: 200,
        }),
    );
    const schema = { type: 'object' };
    await completeViaEndpoint(
      'endpoint/x',
      { system: 's', prompt: 'p', responseSchema: schema },
      DEFAULT_ENDPOINT_URL,
      fetchMock,
    );
    await completeViaEndpoint(
      'endpoint/x',
      { system: 's', prompt: 'p' },
      DEFAULT_ENDPOINT_URL,
      fetchMock,
    );
    const withSchema = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(withSchema.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'cells', strict: true, schema },
    });
    const without = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(without.response_format).toBeUndefined();
  });

  it('surfaces HTTP failures with the response detail and status', async () => {
    const fetchMock = vi.fn(
      async () => new Response('model not loaded', { status: 500 }),
    );
    const failure = completeViaEndpoint(
      'endpoint/x',
      { system: 's', prompt: 'p' },
      DEFAULT_ENDPOINT_URL,
      fetchMock,
    );
    await expect(failure).rejects.toThrow('model not loaded');
    await expect(failure).rejects.toMatchObject({ status: 500 });
  });

  it('rejects an empty completion', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), {
          status: 200,
        }),
    );
    await expect(
      completeViaEndpoint(
        'endpoint/x',
        { system: 's', prompt: 'p' },
        DEFAULT_ENDPOINT_URL,
        fetchMock,
      ),
    ).rejects.toThrow('no text');
  });
});
