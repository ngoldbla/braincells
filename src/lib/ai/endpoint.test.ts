import { describe, expect, it, vi } from 'vitest';
import {
  completeViaEndpoint,
  DEFAULT_ENDPOINT_URL,
  ENDPOINT_MODEL_PREFIX,
  endpointModelId,
  isEndpointModel,
  listEndpointModels,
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

  it('throws when no server answers usefully', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 503 }));
    await expect(listEndpointModels(DEFAULT_ENDPOINT_URL, fetchMock)).rejects.toThrow(
      '503',
    );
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

  it('surfaces HTTP failures with the response detail', async () => {
    const fetchMock = vi.fn(
      async () => new Response('model not loaded', { status: 500 }),
    );
    await expect(
      completeViaEndpoint(
        'endpoint/x',
        { system: 's', prompt: 'p' },
        DEFAULT_ENDPOINT_URL,
        fetchMock,
      ),
    ).rejects.toThrow('model not loaded');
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
