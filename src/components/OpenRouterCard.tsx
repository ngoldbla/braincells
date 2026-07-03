'use client';

import { useEffect, useState } from 'react';
import { listFreeModels, runTestCompletion } from '@/lib/openrouter/client';
import {
  clearKey,
  getStoredKey,
  startConnect,
  storeKey,
} from '@/lib/openrouter/connection';

type TestState =
  | { phase: 'idle' }
  | { phase: 'running'; step: string }
  | { phase: 'done'; model: string; text: string; freeModels: number }
  | { phase: 'error'; message: string };

export function OpenRouterCard() {
  const [key, setKey] = useState<string | null>(null);
  const [manualKey, setManualKey] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [test, setTest] = useState<TestState>({ phase: 'idle' });

  useEffect(() => {
    setKey(getStoredKey());
  }, []);

  const runTest = async () => {
    const apiKey = getStoredKey();
    if (!apiKey) return;
    try {
      setTest({ phase: 'running', step: 'Fetching free model list…' });
      const models = await listFreeModels();
      if (!models.length) throw new Error('No :free models in the catalog');
      const model = models[0];
      if (!model) throw new Error('No :free models in the catalog');
      setTest({ phase: 'running', step: `Running a test completion on ${model.id}…` });
      const result = await runTestCompletion(apiKey, model.id);
      setTest({
        phase: 'done',
        model: result.model,
        text: result.text,
        freeModels: models.length,
      });
    } catch (err) {
      setTest({
        phase: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <section className="rounded-xl border border-stone-200 bg-white p-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-semibold text-stone-800">OpenRouter</h2>
          <p className="mt-0.5 text-sm text-stone-500">
            {key
              ? 'Connected. Your API key is stored only in this browser.'
              : 'Connect once to unlock free AI models. No account with us, no pasting keys.'}
          </p>
        </div>
        {key ? (
          <span className="rounded-full bg-emerald-100 px-3 py-1 text-sm font-medium text-emerald-800">
            Connected
          </span>
        ) : (
          <button
            className="shrink-0 rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700"
            onClick={() => startConnect()}
          >
            Connect OpenRouter
          </button>
        )}
      </div>

      {key && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-50"
            onClick={runTest}
            disabled={test.phase === 'running'}
          >
            Run test completion
          </button>
          <button
            className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50"
            onClick={() => {
              clearKey();
              setKey(null);
              setTest({ phase: 'idle' });
            }}
          >
            Disconnect
          </button>
          <a
            className="text-sm text-stone-500 underline"
            href="https://openrouter.ai/settings/keys"
            target="_blank"
            rel="noreferrer"
          >
            Revoke on openrouter.ai
          </a>
        </div>
      )}

      {!key && (
        <div className="mt-3">
          <button
            className="text-sm text-stone-500 underline"
            onClick={() => setShowManual((s) => !s)}
          >
            Paste a key manually instead
          </button>
          {showManual && (
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!manualKey.trim()) return;
                storeKey(manualKey.trim());
                setKey(manualKey.trim());
                setManualKey('');
              }}
            >
              <input
                type="password"
                value={manualKey}
                onChange={(e) => setManualKey(e.target.value)}
                placeholder="sk-or-v1-…"
                className="w-72 rounded-lg border border-stone-300 px-3 py-1.5 text-sm"
              />
              <button className="rounded-lg bg-stone-900 px-3 py-1.5 text-sm text-white">
                Save
              </button>
            </form>
          )}
        </div>
      )}

      {test.phase === 'running' && (
        <p className="mt-3 text-sm text-stone-500">{test.step}</p>
      )}
      {test.phase === 'done' && (
        <div className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
          <p>
            ✓ Completion succeeded on <code>{test.model}</code> ({test.freeModels} free
            models available)
          </p>
          <p className="mt-1 text-emerald-700">“{test.text}”</p>
        </div>
      )}
      {test.phase === 'error' && (
        <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {test.message}
        </p>
      )}
    </section>
  );
}
