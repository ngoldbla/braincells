/**
 * Local connection state for OpenRouter. The API key lives only in this
 * browser's localStorage (PRD R7/R8) — it is never sent to Brain Cells
 * infrastructure (there is none).
 */
import { buildAuthUrl, computeCodeChallenge, generateCodeVerifier } from './pkce';

const KEY_STORAGE = 'braincells.openrouter.key';
const VERIFIER_STORAGE = 'braincells.openrouter.verifier';

export function getStoredKey(): string | null {
  try {
    return localStorage.getItem(KEY_STORAGE);
  } catch {
    return null;
  }
}

export function storeKey(key: string): void {
  try {
    localStorage.setItem(KEY_STORAGE, key);
  } catch (err) {
    // Storage-restricted contexts (some private-browsing modes, quota):
    // without this, a *successful* OAuth exchange ended in a raw exception.
    throw new Error(
      `This browser blocked saving the OpenRouter key (private browsing, or storage is full). The connection was made but cannot be remembered. (${
        err instanceof Error ? err.message : String(err)
      })`,
    );
  }
}

/** Disconnect = delete the key locally. Revocation happens on openrouter.ai. */
export function clearKey(): void {
  localStorage.removeItem(KEY_STORAGE);
}

export function callbackUrl(): string {
  return new URL('/connect/openrouter/callback/', window.location.origin).toString();
}

/** Start the PKCE flow: stash the verifier and go to openrouter.ai. */
export async function startConnect(): Promise<void> {
  const verifier = generateCodeVerifier();
  sessionStorage.setItem(VERIFIER_STORAGE, verifier);
  const challenge = await computeCodeChallenge(verifier);
  window.location.href = buildAuthUrl(callbackUrl(), challenge);
}

export function takeStoredVerifier(): string | null {
  const verifier = sessionStorage.getItem(VERIFIER_STORAGE);
  sessionStorage.removeItem(VERIFIER_STORAGE);
  return verifier;
}
