import { describe, expect, it, vi } from 'vitest';
import { isFreeModel, listFreeModels, runTestCompletion } from './client';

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
});
