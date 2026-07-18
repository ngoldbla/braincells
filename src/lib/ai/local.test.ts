import { afterEach, describe, expect, it } from 'vitest';
import {
  completeLocally,
  isLocalModel,
  LOCAL_MODELS,
  localModelsAvailable,
  prepareLocalEngine,
} from './local';

afterEach(() => {
  globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = undefined;
});

describe('isLocalModel', () => {
  it('recognizes the local/ namespace', () => {
    expect(isLocalModel('local/Llama-3.2-1B-Instruct-q4f16_1-MLC')).toBe(true);
    expect(isLocalModel('meta-llama/llama-3.3-70b-instruct:free')).toBe(false);
    expect(isLocalModel('')).toBe(false);
  });
});

describe('LOCAL_MODELS', () => {
  it('every catalog entry is namespaced', () => {
    expect(LOCAL_MODELS.length).toBeGreaterThan(0);
    for (const m of LOCAL_MODELS) {
      expect(isLocalModel(m.id)).toBe(true);
      expect(m.name).not.toBe('');
    }
  });
});

describe('localModelsAvailable', () => {
  it('is false without WebGPU or an injected factory', () => {
    expect(localModelsAvailable()).toBe(false);
  });

  it('is true when an engine factory is injected', () => {
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async () => ({
      complete: async () => 'x',
    });
    expect(localModelsAvailable()).toBe(true);
  });
});

describe('engine factory override', () => {
  it('routes completions through the injected engine, built once', async () => {
    let created = 0;
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (modelId, onProgress) => {
      created++;
      onProgress('ready');
      return { complete: async ({ prompt }) => `stub:${modelId}:${prompt}` };
    };
    const activities: string[] = [];
    await prepareLocalEngine('local/test-model-a', (a) => activities.push(a));
    const out = await completeLocally('local/test-model-a', {
      system: 'sys',
      prompt: 'hello',
    });
    expect(out).toBe('stub:test-model-a:hello');
    expect(activities).toContain('ready');
    expect(created).toBe(1);
  });

  it('hands the response schema through to the engine', async () => {
    const seen: (Record<string, unknown> | undefined)[] = [];
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async () => ({
      complete: async ({ responseSchema }) => {
        seen.push(responseSchema);
        return 'x';
      },
    });
    const schema = { type: 'object' };
    await completeLocally('local/test-model-c', {
      system: 's',
      prompt: 'p',
      responseSchema: schema,
    });
    expect(seen).toEqual([schema]);
  });

  it('a failed boot is retried instead of cached', async () => {
    let attempts = 0;
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async () => {
      attempts++;
      if (attempts === 1) throw new Error('out of GPU memory');
      return { complete: async () => 'recovered' };
    };
    await expect(prepareLocalEngine('local/test-model-b', () => {})).rejects.toThrow(
      'out of GPU memory',
    );
    const out = await completeLocally('local/test-model-b', {
      system: 's',
      prompt: 'p',
    });
    expect(out).toBe('recovered');
    expect(attempts).toBe(2);
  });
});
