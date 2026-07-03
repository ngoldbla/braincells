import { describe, expect, it } from 'vitest';
import { createProvider } from './provider';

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
});
