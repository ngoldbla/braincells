import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearDialogDraft, saveDialogDraft, takeDialogDraft } from './dialogDraft';

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AI dialog draft across OAuth', () => {
  it('round-trips name and template once', () => {
    const storage = fakeStorage();
    vi.stubGlobal('sessionStorage', storage);
    saveDialogDraft({ name: 'sentiment', template: 'Classify {{review}}.' });
    expect(takeDialogDraft()).toEqual({
      name: 'sentiment',
      template: 'Classify {{review}}.',
    });
    expect(takeDialogDraft()).toBeNull();
    saveDialogDraft({ name: 'x', template: 'y' });
    clearDialogDraft();
    expect(takeDialogDraft()).toBeNull();
  });

  it('ignores malformed or unavailable storage', () => {
    const storage = fakeStorage();
    vi.stubGlobal('sessionStorage', storage);
    storage.setItem('braincells.ai.dialogDraft', '{not json');
    expect(takeDialogDraft()).toBeNull();
    storage.setItem('braincells.ai.dialogDraft', JSON.stringify({ name: 1 }));
    expect(takeDialogDraft()).toBeNull();
    vi.stubGlobal('sessionStorage', undefined);
    expect(takeDialogDraft()).toBeNull();
    expect(() => saveDialogDraft({ name: 'x', template: 'y' })).not.toThrow();
  });
});
