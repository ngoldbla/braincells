import { describe, expect, it, vi } from 'vitest';
import { getRememberedModel, LAST_MODEL_KEY, rememberModel } from './modelPrefs';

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

describe('model preferences', () => {
  it('remembers the last model in localStorage', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(getRememberedModel()).toBeNull();
    rememberModel('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC');
    expect(storage.getItem(LAST_MODEL_KEY)).toBe(
      'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    );
    expect(getRememberedModel()).toBe('local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC');
    vi.unstubAllGlobals();
  });

  it('degrades gracefully when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    });
    expect(getRememberedModel()).toBeNull();
    expect(() => rememberModel('x')).not.toThrow();
    vi.unstubAllGlobals();
  });
});
