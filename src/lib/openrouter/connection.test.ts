import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearKey, getStoredKey, storeKey, takeStoredVerifier } from './connection';

function fakeStorage(overrides: Partial<Storage> = {}): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    length: 0,
    ...overrides,
  } as Storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenRouter key storage', () => {
  it('round-trips and clears the key', () => {
    vi.stubGlobal('localStorage', fakeStorage());
    expect(getStoredKey()).toBeNull();
    storeKey('sk-or-abc');
    expect(getStoredKey()).toBe('sk-or-abc');
    clearKey();
    expect(getStoredKey()).toBeNull();
  });

  it('returns null instead of throwing when storage is unavailable', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(getStoredKey()).toBeNull();
  });

  it('explains a blocked write instead of leaking a raw exception', () => {
    vi.stubGlobal(
      'localStorage',
      fakeStorage({
        setItem: () => {
          throw new DOMException('quota', 'QuotaExceededError');
        },
      }),
    );
    expect(() => storeKey('sk-or-abc')).toThrowError(/private browsing|storage/i);
  });
});

describe('PKCE verifier hand-off', () => {
  it('is one-shot: the verifier is consumed on first read', () => {
    const storage = fakeStorage();
    storage.setItem('braincells.openrouter.verifier', 'v123');
    vi.stubGlobal('sessionStorage', storage);
    expect(takeStoredVerifier()).toBe('v123');
    expect(takeStoredVerifier()).toBeNull();
  });
});
