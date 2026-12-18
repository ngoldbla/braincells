'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import {
  storeKey,
  takeStoredReturnTo,
  takeStoredVerifier,
} from '@/lib/openrouter/connection';
import { exchangeCodeForKey } from '@/lib/openrouter/pkce';

function CallbackHandler() {
  const params = useSearchParams();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    const code = params.get('code');
    if (!code) {
      setError('OpenRouter did not return an authorization code.');
      return;
    }
    const verifier = takeStoredVerifier();
    if (!verifier) {
      setError(
        'Connection state was lost (the flow must finish in the tab it started in). Please try again.',
      );
      return;
    }
    exchangeCodeForKey(code, verifier)
      .then((key) => {
        storeKey(key);
        // Return to the sheet/dialog the user left (e.g. the example's AI
        // column dialog); a normal connect from home still lands on home.
        router.replace(takeStoredReturnTo() ?? '/');
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [params, router]);

  return (
    <main className="mx-auto max-w-xl px-6 py-24 text-center">
      {error ? (
        <>
          <p className="font-medium text-signature-coral">
            Could not connect OpenRouter: {error}
          </p>
          <p className="mt-4 text-sm">
            <Link href="/" className="text-link underline active:text-link-active">
              Back to Brain Cells
            </Link>
          </p>
        </>
      ) : (
        <p className="text-muted">Connecting to OpenRouter…</p>
      )}
    </main>
  );
}

export default function OpenRouterCallbackPage() {
  return (
    <Suspense
      fallback={<p className="p-6 text-center text-muted">Connecting to OpenRouter…</p>}
    >
      <CallbackHandler />
    </Suspense>
  );
}
