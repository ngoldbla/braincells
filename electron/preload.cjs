/**
 * Preload script. Intentionally near-empty: the web app is fully self-contained
 * and needs no native bridge. contextIsolation and sandbox are enabled, so no
 * Node APIs are exposed to the renderer. This file exists so that
 * webPreferences.preload is explicit and future IPC (e.g. "reveal export in
 * file manager") has a home.
 */
