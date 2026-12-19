import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenRouterRequestError, runCompletion } from '../openrouter/client';
import { CloudRequestError, completeViaCloud } from './cloudEndpoint';
import { completeViaEndpoint, EndpointRequestError } from './endpoint';
import { createProvider } from './provider';

vi.mock('../openrouter/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../openrouter/client')>();
  return { ...actual, runCompletion: vi.fn() };
});
vi.mock('./endpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./endpoint')>();
  return { ...actual, completeViaEndpoint: vi.fn() };
});
vi.mock('./cloudEndpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cloudEndpoint')>();
  return { ...actual, completeViaCloud: vi.fn() };
});

const runCompletionMock = vi.mocked(runCompletion);
const completeViaEndpointMock = vi.mocked(completeViaEndpoint);
const completeViaCloudMock = vi.mocked(completeViaCloud);

beforeEach(() => {
  runCompletionMock.mockReset();
  completeViaEndpointMock.mockReset();
  completeViaCloudMock.mockReset();
});

describe('createProvider', () => {
  it('refuses OpenRouter models without a key', () => {
    expect(() => createProvider('meta-llama/llama-3.3-70b:free', null)).toThrow(
      'Connect OpenRouter',
    );
  });

  it('builds a metered provider for OpenRouter models', () => {
    const p = createProvider('meta-llama/llama-3.3-70b:free', 'sk-or-v1-key');
    expect(p.kind).toBe('openrouter');
  });

  it('builds an unmetered on-device provider without needing a key', () => {
    const p = createProvider('local/Llama-3.2-1B-Instruct-q4f16_1-MLC', null);
    expect(p.kind).toBe('local');
  });

  it('passes the response schema through to OpenRouter', async () => {
    runCompletionMock.mockResolvedValue('ok');
    const p = createProvider('x/y:free', 'key');
    const schema = { type: 'object' };
    await p.complete({ system: 's', prompt: 'p', responseSchema: schema });
    expect(runCompletionMock).toHaveBeenCalledWith(
      'key',
      'x/y:free',
      expect.objectContaining({ responseSchema: schema }),
    );
  });

  it('retries a schema-rejecting 400 without the schema and remembers it', async () => {
    runCompletionMock.mockImplementation(async (_key, _model, opts) => {
      if (opts.responseSchema) throw new OpenRouterRequestError(400, 'no json_schema');
      return 'bare';
    });
    const p = createProvider('x/y:free', 'key');
    const schema = { type: 'object' };
    await expect(
      p.complete({ system: 's', prompt: 'p', responseSchema: schema }),
    ).resolves.toBe('bare');
    expect(runCompletionMock).toHaveBeenCalledTimes(2);
    // The rejection is memoized: later requests skip the schema outright.
    await p.complete({ system: 's', prompt: 'p', responseSchema: schema });
    expect(runCompletionMock).toHaveBeenCalledTimes(3);
    expect(runCompletionMock.mock.calls[2]?.[2]?.responseSchema).toBeUndefined();
  });

  it('does not strip the schema on 429s or provider 404s', async () => {
    runCompletionMock.mockRejectedValue(new OpenRouterRequestError(429, 'rate limited'));
    const p = createProvider('x/y:free', 'key');
    await expect(
      p.complete({ system: 's', prompt: 'p', responseSchema: { type: 'object' } }),
    ).rejects.toThrow('rate limited');
    expect(runCompletionMock).toHaveBeenCalledTimes(1);
  });

  it('retries an endpoint 4xx without the schema and remembers it', async () => {
    completeViaEndpointMock.mockImplementation(async (_model, req) => {
      if (req.responseSchema) throw new EndpointRequestError(400, 'unknown field');
      return 'bare';
    });
    const p = createProvider('endpoint/bonsai', null);
    const schema = { type: 'object' };
    await expect(
      p.complete({ system: 's', prompt: 'p', responseSchema: schema }),
    ).resolves.toBe('bare');
    expect(completeViaEndpointMock).toHaveBeenCalledTimes(2);
    await p.complete({ system: 's', prompt: 'p', responseSchema: schema });
    expect(completeViaEndpointMock).toHaveBeenCalledTimes(3);
    expect(completeViaEndpointMock.mock.calls[2]?.[1]?.responseSchema).toBeUndefined();
  });

  it('does not strip the schema on endpoint server errors', async () => {
    completeViaEndpointMock.mockRejectedValue(
      new EndpointRequestError(500, 'model not loaded'),
    );
    const p = createProvider('endpoint/bonsai', null);
    await expect(
      p.complete({ system: 's', prompt: 'p', responseSchema: { type: 'object' } }),
    ).rejects.toThrow('model not loaded');
    expect(completeViaEndpointMock).toHaveBeenCalledTimes(1);
  });

  it('routes cloud endpoints through their own provider without needing an OpenRouter key', async () => {
    completeViaCloudMock.mockResolvedValue('Paris');
    const p = createProvider('gemini/gemini-2.5-flash', null);
    expect(p.kind).toBe('endpoint');
    await p.prepare(() => {});
    await expect(p.complete({ system: 's', prompt: 'p' })).resolves.toBe('Paris');
    expect(completeViaCloudMock).toHaveBeenCalledWith(
      'gemini/gemini-2.5-flash',
      expect.objectContaining({ system: 's', prompt: 'p' }),
    );
  });

  it('retries a cloud schema 4xx without the schema but not auth/rate-limit errors', async () => {
    completeViaCloudMock.mockImplementation(async (_model, req) => {
      if (req.responseSchema) throw new CloudRequestError(400, 'no json_schema');
      return 'bare';
    });
    const p = createProvider('groq/llama-3.3-70b-versatile', null);
    const schema = { type: 'object' };
    await expect(
      p.complete({ system: 's', prompt: 'p', responseSchema: schema }),
    ).resolves.toBe('bare');
    await p.complete({ system: 's', prompt: 'p', responseSchema: schema });
    expect(completeViaCloudMock).toHaveBeenCalledTimes(3);
    expect(completeViaCloudMock.mock.calls[2]?.[1]?.responseSchema).toBeUndefined();

    completeViaCloudMock.mockReset();
    completeViaCloudMock.mockRejectedValue(new CloudRequestError(401, 'bad key'));
    const auth = createProvider('groq/llama-3.3-70b-versatile', null);
    await expect(
      auth.complete({ system: 's', prompt: 'p', responseSchema: schema }),
    ).rejects.toThrow('bad key');
    expect(completeViaCloudMock).toHaveBeenCalledTimes(1);

    completeViaCloudMock.mockReset();
    completeViaCloudMock.mockRejectedValue(
      new CloudRequestError(
        400,
        'Google Gemini request failed (400): Please pass a valid API key.',
      ),
    );
    const badGeminiKey = createProvider('gemini/gemini-2.5-flash', null);
    await expect(
      badGeminiKey.complete({ system: 's', prompt: 'p', responseSchema: schema }),
    ).rejects.toThrow('valid API key');
    // Gemini reports an invalid key as 400 — not a schema rejection.
    expect(completeViaCloudMock).toHaveBeenCalledTimes(1);
  });

  it('does not double a local-server auth or rate-limit error to retry the schema', async () => {
    for (const status of [401, 404, 429]) {
      completeViaEndpointMock.mockReset();
      completeViaEndpointMock.mockRejectedValue(
        new EndpointRequestError(status, `server said ${status}`),
      );
      const p = createProvider('endpoint/bonsai', null);
      await expect(
        p.complete({ system: 's', prompt: 'p', responseSchema: { type: 'object' } }),
      ).rejects.toThrow(`server said ${status}`);
      expect(completeViaEndpointMock).toHaveBeenCalledTimes(1);
    }
  });
});
