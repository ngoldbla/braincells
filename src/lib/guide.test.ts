import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUIDE_STEPS, GUIDE_STORAGE_KEY, hasSeenGuide, markGuideSeen } from './guide';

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

describe('guided walkthrough state', () => {
  it('explains both referenced and standalone generation, then the model step', () => {
    expect(GUIDE_STEPS.map((s) => s.id)).toEqual([
      'reads-rows',
      'references',
      'no-source',
      'model',
    ]);
    const text = GUIDE_STEPS.map((s) => `${s.title} ${s.body}`).join('\n');
    expect(text).toContain('{{column}}');
    expect(text).toContain('no reference');
    expect(text).toContain('On-device');
    expect(text).toContain('OpenRouter');
    expect(text).toContain('Ollama');
  });

  it('marks the guide as seen in localStorage, once', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(hasSeenGuide()).toBe(false);
    markGuideSeen();
    expect(storage.getItem(GUIDE_STORAGE_KEY)).toBe('seen');
    expect(hasSeenGuide()).toBe(true);
  });

  it('does not throw when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    });
    expect(hasSeenGuide()).toBe(false);
    expect(() => markGuideSeen()).not.toThrow();
  });
});
