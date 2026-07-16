'use client';

import { useEffect, useState } from 'react';
import { syncDailyLimitFromAccount } from '@/lib/openrouter/account';
import { listFreeModels, runTestCompletionOnFreeModels } from '@/lib/openrouter/client';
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

  // Whenever a key is connected (mount, manual paste, or OAuth return), mirror
  // the account's OpenRouter tier into the local daily budget: a credited
  // account gets the higher cap instead of being throttled at the free-tier
  // number. Best-effort — a failed lookup leaves the conservative cap.
  useEffect(() => {
    if (key) void syncDailyLimitFromAccount(key);
  }, [key]);

  const runTest = async () => {
    const apiKey = getStoredKey();
    if (!apiKey) return;
    try {
      setTest({ phase: 'running', step: 'Fetching free model list…' });
      const models = await listFreeModels();
      if (!models.length) throw new Error('No :free models in the catalog');
      // Walk the catalog until one model this account can actually reach
      // completes — a single provider-restricted model (e.g. one served only
      // by a provider your account's allow-list excludes) shouldn't fail the
      // whole test.
      const result = await runTestCompletionOnFreeModels(apiKey, models, (model) => {
        setTest({ phase: 'running', step: `Running a test completion on ${model.id}…` });
      });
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

  // Dark navy signature card: the page's brand-voltage moment. Buttons on
  // this surface stay white with ink text — the system never inverts to a
  // translucent on-dark style.
  return (
    <section className="rounded-lg bg-surface-dark p-8 text-on-primary sm:p-12">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="max-w-md">
          <h2 className="text-2xl leading-[1.35] font-normal tracking-[0.12px]">
            OpenRouter
          </h2>
          <p className="mt-2 text-sm text-white/70">
            {key
              ? 'Connected. Your API key is stored only in this browser.'
              : 'Connect once to unlock free AI models. No account with us, no pasting keys.'}
          </p>
        </div>
        {key ? (
          <span className="rounded-full bg-signature-mint px-4 py-1.5 text-sm font-medium text-signature-forest">
            Connected
          </span>
        ) : (
          <button
            className="shrink-0 rounded-lg bg-canvas px-6 py-3 text-base font-medium text-ink active:bg-surface-strong"
            onClick={() => startConnect()}
          >
            Connect OpenRouter
          </button>
        )}
      </div>

      {key && (
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <button
            className="rounded-lg bg-canvas px-4 py-2 text-sm font-medium text-ink active:bg-surface-strong disabled:text-border-strong"
            onClick={runTest}
            disabled={test.phase === 'running'}
          >
            Run test completion
          </button>
          <button
            className="rounded-lg border border-white/30 px-4 py-2 text-sm font-medium text-white active:bg-white/10"
            onClick={() => {
              clearKey();
              setKey(null);
              setTest({ phase: 'idle' });
            }}
          >
            Disconnect
          </button>
          <a
            className="text-sm text-white/70 underline active:text-white"
            href="https://openrouter.ai/settings/keys"
            target="_blank"
            rel="noreferrer"
          >
            Revoke on openrouter.ai
          </a>
        </div>
      )}

      {!key && (
        <div className="mt-6">
          <button
            className="text-sm text-white/70 underline active:text-white"
            onClick={() => setShowManual((s) => !s)}
          >
            Paste a key manually instead
          </button>
          {showManual && (
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!manualKey.trim()) return;
                storeKey(manualKey.trim());
                setKey(manualKey.trim());
                setManualKey('');
                // Validate the pasted key right away instead of letting a
                // typo surface later as a mysterious generation failure.
                runTest();
              }}
            >
              <input
                type="password"
                value={manualKey}
                onChange={(e) => setManualKey(e.target.value)}
                placeholder="sk-or-v1-…"
                className="w-72 rounded-sm border border-hairline bg-canvas px-4 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
              />
              <button className="rounded-lg bg-canvas px-4 py-2 text-sm font-medium text-ink active:bg-surface-strong">
                Save
              </button>
            </form>
          )}
        </div>
      )}

      {test.phase === 'running' && (
        <p className="mt-4 text-sm text-white/70">{test.step}</p>
      )}
      {test.phase === 'done' && (
        <div className="mt-4 rounded-md bg-signature-mint p-4 text-sm text-signature-forest">
          <p>
            ✓ Completion succeeded on <code>{test.model}</code> ({test.freeModels} free
            models available)
          </p>
          <p className="mt-1">“{test.text}”</p>
        </div>
      )}
      {test.phase === 'error' && (
        <p className="mt-4 rounded-md bg-signature-cream p-4 text-sm font-medium text-signature-coral">
          {test.message}
        </p>
      )}
    </section>
  );
}
