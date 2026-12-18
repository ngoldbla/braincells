/**
 * Local connection state for OpenRouter. The API key lives only in this
 * browser's localStorage (PRD R7/R8) — it is never sent to Brain Cells
 * infrastructure (there is none).
 */
import { buildAuthUrl, computeCodeChallenge, generateCodeVerifier } from './pkce';

const KEY_STORAGE = 'braincells.openrouter.key';
const VERIFIER_STORAGE = 'braincells.openrouter.verifier';
const RETURN_STORAGE = 'braincells.openrouter.returnTo';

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

/**
 * Only same-origin app paths may be used as an OAuth return destination,
 * so a stored value can never redirect the tab off the app.
 */
export function safeReturnTo(path: string | null | undefined): string | null {
  if (!path) return null;
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return null;
  }
  if (/[\r\n]/.test(path)) return null;
  return path;
}

/**
 * Where to send the tab after OAuth finishes (the sheet/dialog the user left).
 * One-shot: consumed on the callback so a later connect lands on home.
 */
export function takeStoredReturnTo(): string | null {
  try {
    const path = safeReturnTo(sessionStorage.getItem(RETURN_STORAGE));
    sessionStorage.removeItem(RETURN_STORAGE);
    return path;
  } catch {
    return null;
  }
}

/**
 * Start the PKCE flow: stash the verifier (and optional in-app return path)
 * and go to openrouter.ai.
 */
export async function startConnect(returnTo?: string): Promise<void> {
  const verifier = generateCodeVerifier();
  sessionStorage.setItem(VERIFIER_STORAGE, verifier);
  try {
    const safe = safeReturnTo(returnTo);
    if (safe) sessionStorage.setItem(RETURN_STORAGE, safe);
    else sessionStorage.removeItem(RETURN_STORAGE);
  } catch {
    // Return-to is a convenience; the callback falls back to home.
  }
  const challenge = await computeCodeChallenge(verifier);
  window.location.href = buildAuthUrl(callbackUrl(), challenge);
}

export function takeStoredVerifier(): string | null {
  const verifier = sessionStorage.getItem(VERIFIER_STORAGE);
  sessionStorage.removeItem(VERIFIER_STORAGE);
  return verifier;
}
