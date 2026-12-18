import { afterEach, describe, expect, it } from 'vitest';
import {
  completeLocally,
  f16FallbackModel,
  isLocalModel,
  LOCAL_MODELS,
  LOCAL_MODELS_F32,
  localErrorMessage,
  localModeForAdapter,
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

describe('LOCAL_MODELS_F32', () => {
  it('offers a namespaced compatibility model without requiring shader-f16', () => {
    expect(LOCAL_MODELS_F32.length).toBeGreaterThan(0);
    for (const m of LOCAL_MODELS_F32) {
      expect(isLocalModel(m.id)).toBe(true);
      expect(m.id).not.toContain('q4f16');
      expect(m.name).not.toBe('');
    }
  });
});

describe('localModeForAdapter', () => {
  it('reports none without an adapter', () => {
    expect(localModeForAdapter(null)).toBe('none');
  });

  it('uses the fast models when shader-f16 is available', () => {
    const adapter = { features: { has: (f: string) => f === 'shader-f16' } };
    expect(localModeForAdapter(adapter)).toBe('full');
  });

  it('falls back to the 32-bit compatibility model without shader-f16', () => {
    const adapter = { features: { has: () => false } };
    expect(localModeForAdapter(adapter)).toBe('f32');
  });
});

describe('f16FallbackModel', () => {
  it('maps a curated q4f16 model to its q4f32 counterpart on an f16 shader error', () => {
    expect(
      f16FallbackModel(
        'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
        new Error("extension 'f16' is not allowed in the current environment"),
      ),
    ).toBe('local/Qwen2.5-0.5B-Instruct-q4f32_1-MLC');
    expect(
      f16FallbackModel(
        'local/Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
        new Error('Invalid ShaderModule while compiling'),
      ),
    ).toBe('local/Qwen2.5-1.5B-Instruct-q4f32_1-MLC');
  });

  it('returns null for unrelated failures and unknown models', () => {
    expect(
      f16FallbackModel('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC', new Error('404')),
    ).toBeNull();
    expect(
      f16FallbackModel('local/custom-q4f16', new Error('shader-f16 missing')),
    ).toBeNull();
  });
});

describe('localErrorMessage', () => {
  it('explains a WebGPU shader failure in plain language', () => {
    const msg = localErrorMessage(new Error("extension 'f16' is not allowed"));
    expect(msg).toMatch(/WebGPU couldn't run the on-device model/);
    expect(msg).toMatch(/compatibility model|OpenRouter/);
  });

  it('explains GPU memory pressure', () => {
    expect(localErrorMessage(new Error('out of memory allocating buffer'))).toMatch(
      /ran out of GPU memory/,
    );
  });

  it('passes other errors through', () => {
    expect(localErrorMessage(new Error('model returned no text'))).toBe(
      'model returned no text',
    );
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

  it('retries a q4f16 failure with its q4f32 counterpart when f16 shaders are rejected', async () => {
    const booted: string[] = [];
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (modelId) => {
      booted.push(modelId);
      if (modelId.includes('q4f16')) throw new Error("extension 'f16' is not allowed");
      return { complete: async ({ prompt }) => `f32:${prompt}` };
    };
    await prepareLocalEngine('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC', () => {});
    expect(booted).toEqual([
      'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
      'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    ]);
    const out = await completeLocally('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC', {
      system: 's',
      prompt: 'hi',
    });
    expect(out).toBe('f32:hi');
  });
});
