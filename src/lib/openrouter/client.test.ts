import { describe, expect, it, vi } from 'vitest';
import {
  fetchKeyInfo,
  isFreeModel,
  listFreeModels,
  listModels,
  modelPriceLabel,
  OpenRouterProviderError,
  runCompletion,
  runTestCompletion,
  runTestCompletionOnFreeModels,
} from './client';

/** OpenRouter's exact 404 body when the account's allowed-providers list
 *  leaves no reachable provider for the selected model. */
function providerRestricted(available: string[], requested: string[]): Response {
  return new Response(
    JSON.stringify({
      error: {
        message: 'No allowed providers are available for the selected model.',
        code: 404,
        metadata: { available_providers: available, requested_providers: requested },
      },
    }),
    { status: 404 },
  );
}

function ok(model: string): Response {
  return new Response(
    JSON.stringify({
      model,
      choices: [{ message: { content: 'Brain Cells is connected.' } }],
    }),
    { status: 200 },
  );
}

describe('runCompletion', () => {
  it('sends a json_schema response_format only when a schema is given', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ok('x/y:free'));
    const schema = { type: 'object' };
    await runCompletion(
      'key',
      'x/y:free',
      { prompt: 'p', responseSchema: schema },
      fetchMock,
    );
    await runCompletion('key', 'x/y:free', { prompt: 'p' }, fetchMock);
    const withSchema = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(withSchema.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'cells', strict: true, schema },
    });
    const without = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(without.response_format).toBeUndefined();
  });
});

describe('isFreeModel', () => {
  it('accepts :free variants only', () => {
    expect(isFreeModel({ id: 'meta-llama/llama-3.3-70b-instruct:free' })).toBe(true);
    expect(isFreeModel({ id: 'openai/gpt-4o' })).toBe(false);
    expect(isFreeModel({ id: 'freemodel/free' })).toBe(false);
  });
});

describe('listFreeModels', () => {
  it('filters the catalog to :free variants', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'deepseek/deepseek-chat:free', name: 'DeepSeek (free)' },
              { id: 'openai/gpt-4o', name: 'GPT-4o' },
              { id: 'qwen/qwen-2.5-72b:free', name: 'Qwen (free)' },
            ],
          }),
          { status: 200 },
        ),
    );
    const models = await listFreeModels(fetchMock);
    expect(models.map((m) => m.id)).toEqual([
      'deepseek/deepseek-chat:free',
      'qwen/qwen-2.5-72b:free',
    ]);
  });
});

describe('listModels', () => {
  it('returns the whole catalog (free and paid), unlike listFreeModels', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'deepseek/deepseek-chat:free',
                name: 'DeepSeek (free)',
                pricing: { prompt: '0', completion: '0' },
              },
              {
                id: 'openai/gpt-4o-mini',
                name: 'GPT-4o mini',
                pricing: { prompt: '0.00000015', completion: '0.0000006' },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const models = await listModels(fetchMock);
    expect(models.map((m) => m.id)).toEqual([
      'deepseek/deepseek-chat:free',
      'openai/gpt-4o-mini',
    ]);
    expect(models[1]?.pricing?.prompt).toBe('0.00000015');
  });
});

describe('modelPriceLabel', () => {
  it('formats paid pricing as $/1M tokens', () => {
    expect(
      modelPriceLabel({
        id: 'openai/gpt-4o-mini',
        name: 'x',
        pricing: { prompt: '0.00000015', completion: '0.0000006' },
      }),
    ).toBe('$0.15 in / $0.60 out per 1M tokens');
  });

  it('returns null for free models (zero pricing)', () => {
    expect(
      modelPriceLabel({
        id: 'x:free',
        name: 'x',
        pricing: { prompt: '0', completion: '0' },
      }),
    ).toBeNull();
  });

  it('returns null when pricing is absent', () => {
    expect(modelPriceLabel({ id: 'x', name: 'x' })).toBeNull();
  });
});

describe('fetchKeyInfo', () => {
  it('reports a credited account as not free-tier and returns usage', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toContain('/auth/key');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk-or-v1-test');
      return new Response(
        JSON.stringify({
          data: { is_free_tier: false, limit: null, limit_remaining: null, usage: 12 },
        }),
        { status: 200 },
      );
    });
    const info = await fetchKeyInfo('sk-or-v1-test', fetchMock);
    expect(info.isFreeTier).toBe(false);
    expect(info.usage).toBe(12);
  });

  it('reports a free-tier account', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: { is_free_tier: true } }), { status: 200 }),
    );
    expect((await fetchKeyInfo('k', fetchMock)).isFreeTier).toBe(true);
  });

  it('throws on an unauthorized key', async () => {
    const fetchMock = vi.fn(async () => new Response('no auth', { status: 401 }));
    await expect(fetchKeyInfo('k', fetchMock)).rejects.toThrow('401');
  });
});

describe('runTestCompletion', () => {
  it('sends the bearer key and returns the completion text', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toContain('/chat/completions');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk-or-v1-test');
      return new Response(
        JSON.stringify({
          model: 'deepseek/deepseek-chat:free',
          choices: [{ message: { content: 'Brain Cells is connected.' } }],
        }),
        { status: 200 },
      );
    });
    const result = await runTestCompletion(
      'sk-or-v1-test',
      'deepseek/deepseek-chat:free',
      fetchMock,
    );
    expect(result.text).toBe('Brain Cells is connected.');
    expect(result.model).toBe('deepseek/deepseek-chat:free');
  });

  it('throws on rate limiting', async () => {
    const fetchMock = vi.fn(async () => new Response('slow down', { status: 429 }));
    await expect(runTestCompletion('k', 'm', fetchMock)).rejects.toThrow('429');
  });

  it('surfaces an actionable OpenRouterProviderError when the account allow-list excludes every provider for the model', async () => {
    const fetchMock = vi.fn(async () =>
      providerRestricted(['novita'], ['google-vertex', 'openai']),
    );
    const err = await runTestCompletion('k', 'tencent/hy3:free', fetchMock).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(OpenRouterProviderError);
    expect(err.status).toBe(404);
    expect(err.availableProviders).toEqual(['novita']);
    // The message names the model, the reachable provider, and where to fix it.
    expect(err.message).toContain('tencent/hy3:free');
    expect(err.message).toContain('novita');
    expect(err.message).toContain('openrouter.ai/settings/preferences');
  });
});

describe('runTestCompletionOnFreeModels', () => {
  const models = [
    { id: 'a:free', name: 'A' },
    { id: 'b:free', name: 'B' },
    { id: 'c:free', name: 'C' },
  ];

  it('skips provider-restricted models and completes on the first reachable one', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      // The account can't reach a: or b:'s providers, but can reach c:.
      if (body.model === 'c:free') return ok('c:free');
      return providerRestricted(['novita'], ['openai']);
    });
    const attempted: string[] = [];
    const result = await runTestCompletionOnFreeModels(
      'k',
      models,
      (m) => attempted.push(m.id),
      fetchMock,
    );
    expect(result.model).toBe('c:free');
    expect(attempted).toEqual(['a:free', 'b:free', 'c:free']);
  });

  it('stops immediately on a non-provider error (e.g. bad key) without trying more models', async () => {
    const fetchMock = vi.fn(async () => new Response('no auth', { status: 401 }));
    await expect(
      runTestCompletionOnFreeModels('k', models, () => {}, fetchMock),
    ).rejects.toThrow('401');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the provider error when every free model is restricted', async () => {
    const fetchMock = vi.fn(async () => providerRestricted(['novita'], ['openai']));
    const err = await runTestCompletionOnFreeModels(
      'k',
      models,
      () => {},
      fetchMock,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(OpenRouterProviderError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
