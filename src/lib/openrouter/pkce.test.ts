import { describe, expect, it, vi } from 'vitest';
import {
  buildAuthUrl,
  computeCodeChallenge,
  exchangeCodeForKey,
  generateCodeVerifier,
  OPENROUTER_KEY_EXCHANGE_URL,
} from './pkce';

describe('generateCodeVerifier', () => {
  it('produces 43-char base64url strings', () => {
    const v = generateCodeVerifier();
    expect(v).toHaveLength(43);
    expect(v).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  it('produces unique values', () => {
    expect(generateCodeVerifier()).not.toBe(generateCodeVerifier());
  });
});

describe('computeCodeChallenge', () => {
  it('matches the RFC 7636 appendix B test vector', async () => {
    const challenge = await computeCodeChallenge(
      'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    );
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('buildAuthUrl', () => {
  it('includes callback, challenge, and S256 method', () => {
    const url = new URL(buildAuthUrl('https://example.com/cb/', 'abc123'));
    expect(url.origin).toBe('https://openrouter.ai');
    expect(url.pathname).toBe('/auth');
    expect(url.searchParams.get('callback_url')).toBe('https://example.com/cb/');
    expect(url.searchParams.get('code_challenge')).toBe('abc123');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });
});

describe('exchangeCodeForKey', () => {
  it('POSTs code and verifier, returns the key', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe(OPENROUTER_KEY_EXCHANGE_URL);
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        code: 'the-code',
        code_verifier: 'the-verifier',
        code_challenge_method: 'S256',
      });
      return new Response(JSON.stringify({ key: 'sk-or-v1-test' }), { status: 200 });
    });
    const key = await exchangeCodeForKey('the-code', 'the-verifier', fetchMock);
    expect(key).toBe('sk-or-v1-test');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('throws on HTTP errors', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 403 }));
    await expect(exchangeCodeForKey('c', 'v', fetchMock)).rejects.toThrow('403');
  });

  it('throws when the response has no key', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    await expect(exchangeCodeForKey('c', 'v', fetchMock)).rejects.toThrow('no key');
  });
});
