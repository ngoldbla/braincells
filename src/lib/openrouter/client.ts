/**
 * Minimal OpenRouter API client for the Phase 0 walking skeleton:
 * list `:free` models and run one test completion, browser-direct.
 */

export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

export interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
}

export function isFreeModel(model: Pick<OpenRouterModel, 'id'>): boolean {
  return model.id.endsWith(':free');
}

/** Fetch the model catalog and keep only `:free` variants (PRD R9). */
export async function listFreeModels(
  fetchImpl: typeof fetch = fetch,
): Promise<OpenRouterModel[]> {
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/models`);
  if (!res.ok) throw new Error(`Model list failed (${res.status})`);
  const data = (await res.json()) as { data?: OpenRouterModel[] };
  return (data.data ?? []).filter(isFreeModel);
}

export interface CompletionResult {
  model: string;
  text: string;
}

/** Run one small hard-coded completion to prove the key works browser-direct. */
export async function runTestCompletion(
  apiKey: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CompletionResult> {
  const res = await fetchImpl(`${OPENROUTER_API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      // Identify the app per OpenRouter's attribution convention.
      'HTTP-Referer': 'https://github.com/ngoldbla/aisheets',
      'X-Title': 'Brain Cells',
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'user',
          content: 'Reply with exactly: Brain Cells is connected.',
        },
      ],
      max_tokens: 32,
    }),
  });
  if (!res.ok) {
    throw new Error(`Completion failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as {
    model?: string;
    choices?: { message?: { content?: string } }[];
  };
  const text = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!text) throw new Error('Completion response contained no text');
  return { model: data.model ?? model, text };
}
