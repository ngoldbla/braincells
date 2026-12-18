/**
 * Keep an in-progress AI column dialog's prompt across the OpenRouter OAuth
 * round-trip: leaving the sheet for the connect flow tears down the dialog,
 * so the prompt is stashed in sessionStorage for the return visit.
 */
export interface AIDialogDraft {
  name: string;
  template: string;
}

const DRAFT_KEY = 'braincells.ai.dialogDraft';

/** Best-effort save; the dialog still reopens if storage is unavailable. */
export function saveDialogDraft(draft: AIDialogDraft): void {
  try {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ name: draft.name, template: draft.template }),
    );
  } catch {
    // Return-to works; only the typed prompt is lost in storage-restricted tabs.
  }
}

/** Discard a saved draft (e.g. the dialog was empty when the user connected). */
export function clearDialogDraft(): void {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

/** One-shot read of a saved draft; malformed or absent values return null. */
export function takeDialogDraft(): AIDialogDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    sessionStorage.removeItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { name, template } = parsed as { name?: unknown; template?: unknown };
    if (typeof name !== 'string' || typeof template !== 'string') return null;
    return { name, template };
  } catch {
    return null;
  }
}
