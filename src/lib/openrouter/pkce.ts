/**
 * OpenRouter OAuth PKCE helpers (PRD R8). Everything runs client-side:
 * we generate a verifier, send the user to openrouter.ai with its S256
 * challenge, and exchange the returned code for a user-controlled API key.
 */

export const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_KEY_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Random 32-byte code verifier, base64url-encoded (43 chars). */
export function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/** S256 code challenge for a verifier. */
export async function computeCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier),
  );
  return base64UrlEncode(new Uint8Array(digest));
}

/** Build the openrouter.ai authorization URL for a given callback. */
export function buildAuthUrl(callbackUrl: string, codeChallenge: string): string {
  const url = new URL(OPENROUTER_AUTH_URL);
  url.searchParams.set('callback_url', callbackUrl);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/**
 * Exchange the authorization code for an API key, browser-direct
 * (OpenRouter supports CORS for this endpoint). Returns the key.
 */
export async function exchangeCodeForKey(
  code: string,
  codeVerifier: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl(OPENROUTER_KEY_EXCHANGE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code,
      code_verifier: codeVerifier,
      code_challenge_method: 'S256',
    }),
  });
  if (!res.ok) {
    throw new Error(`Key exchange failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { key?: string };
  if (!data.key) throw new Error('Key exchange response contained no key');
  return data.key;
}
