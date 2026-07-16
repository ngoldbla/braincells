/**
 * Bridges an OpenRouter account's tier to the local request budget. Kept
 * separate from `budget.ts` (which stays dependency-free) and from `client.ts`
 * (which stays a thin API layer): connecting a key looks up the account and,
 * if it's credited, raises the local daily cap so a paying user isn't throttled
 * at the free tier's number. Best-effort — a failed lookup leaves the
 * conservative cap in place rather than blocking the connection.
 */
import { type DailyBudget, limitForAccount, setDailyLimit } from '../ai/budget';
import { fetchKeyInfo } from './client';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Whether this account may use paid models. Persisted from the last `/auth/key`
 * lookup so the AI-column dialog can offer paid models without a fresh network
 * round-trip. Only a credited account (is_free_tier: false) is eligible; a
 * free account has no credits, so paid requests would just error.
 */
const PAID_ELIGIBLE_KEY = 'braincells.openrouter.paidEligible';

function safeStorage(): StorageLike | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function isPaidEligible(storage: StorageLike | null = safeStorage()): boolean {
  try {
    return storage?.getItem(PAID_ELIGIBLE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistPaidEligible(eligible: boolean, storage: StorageLike | null): void {
  try {
    storage?.setItem(PAID_ELIGIBLE_KEY, String(eligible));
  } catch {
    // Advisory only; the dialog falls back to free-only if it can't read this.
  }
}

export async function syncDailyLimitFromAccount(
  apiKey: string,
  opts: { fetchImpl?: typeof fetch; now?: Date; storage?: StorageLike | null } = {},
): Promise<DailyBudget | null> {
  const storage = opts.storage !== undefined ? opts.storage : safeStorage();
  try {
    const info = await fetchKeyInfo(apiKey, opts.fetchImpl ?? fetch);
    persistPaidEligible(!info.isFreeTier, storage);
    return setDailyLimit(limitForAccount(info.isFreeTier), opts.now, storage);
  } catch {
    return null;
  }
}
