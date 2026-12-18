/** The model most recently used to generate a column (shared by dialogs). */
export const LAST_MODEL_KEY = 'braincells.ai.lastModel';

export function getRememberedModel(): string | null {
  try {
    return localStorage.getItem(LAST_MODEL_KEY) || null;
  } catch {
    return null;
  }
}

export function rememberModel(model: string): void {
  try {
    localStorage.setItem(LAST_MODEL_KEY, model);
  } catch {
    // Storage-restricted tab: remembering the choice is best-effort.
  }
}
