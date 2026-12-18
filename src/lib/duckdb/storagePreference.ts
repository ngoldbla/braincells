/**
 * Which persistence backend to try first.
 *
 * DuckDB-WASM's OPFS backend is reliable in Chromium and Firefox, but not in
 * WebKit: Safari (and every iOS browser, which must use WebKit) either lacks
 * the OPFS entry points or opens the database without keeping its contents
 * across page loads. The IndexedDB snapshot fallback is slower (it rewrites
 * the database snapshot after writes) but survives reloads there, so WebKit
 * always uses it. Keeping the decision as a pure function makes the browser
 * matrix unit-testable.
 */
export interface StorageChoiceInput {
  /** navigator.userAgent */
  userAgent: string;
  /** Whether navigator.storage.getDirectory is a function. */
  hasOpfsDirectory: boolean;
  /** Test/debug hook: force the IndexedDB fallback. */
  forceFallback?: boolean;
}

/**
 * True for Safari and every iOS browser (all iOS browsers are WebKit, and
 * their UAs carry CriOS/FxiOS/EdgiOS instead of Chrome/Firefox/Edg).
 * Chromium-based browsers (including Opera and Android WebView) and
 * Firefox/Gecko return false.
 */
export function isWebKitUserAgent(userAgent: string): boolean {
  if (!/AppleWebKit\//.test(userAgent)) return false;
  if (/Chrome\/|Chromium\/|Android /.test(userAgent)) return false;
  return true;
}

/** True when the engine should use the IndexedDB snapshot backend. */
export function prefersIndexedDbStorage({
  userAgent,
  hasOpfsDirectory,
  forceFallback = false,
}: StorageChoiceInput): boolean {
  if (forceFallback) return true;
  if (!hasOpfsDirectory) return true;
  return isWebKitUserAgent(userAgent);
}
