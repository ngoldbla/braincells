/**
 * Client-side accounting of OpenRouter's free-tier daily request budget
 * (PRD R11a/R11e). OpenRouter allows ~50 requests/day on the free tier
 * (1,000/day for accounts that have ever bought $10 of credits) and counts
 * failed attempts, so every attempt is recorded here. Purely advisory — the
 * authoritative limit lives with OpenRouter — but it lets the scheduler stop
 * before burning budget and lets the UI show what's left.
 */

export const FREE_TIER_DAILY_LIMIT = 50;
/** After a one-time $10 credit purchase, OpenRouter raises the cap. */
export const UNLOCKED_DAILY_LIMIT = 1000;

const STORAGE_KEY = 'braincells.openrouter.budget';

export interface DailyBudget {
  /** UTC day the counter applies to, YYYY-MM-DD. */
  date: string;
  /** Requests attempted today (including failures — OpenRouter counts them). */
  used: number;
  /** The user's daily cap; FREE_TIER_DAILY_LIMIT unless raised in settings. */
  limit: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function utcToday(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function getBudget(
  now: Date = new Date(),
  storage: StorageLike | null = defaultStorage(),
): DailyBudget {
  const fresh: DailyBudget = {
    date: utcToday(now),
    used: 0,
    limit: FREE_TIER_DAILY_LIMIT,
  };
  if (!storage) return fresh;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw) as Partial<DailyBudget>;
    const limit =
      typeof parsed.limit === 'number' && parsed.limit > 0 ? parsed.limit : fresh.limit;
    if (parsed.date !== fresh.date) return { ...fresh, limit };
    return {
      date: fresh.date,
      used: typeof parsed.used === 'number' && parsed.used >= 0 ? parsed.used : 0,
      limit,
    };
  } catch {
    return fresh;
  }
}

function save(budget: DailyBudget, storage: StorageLike | null): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(budget));
  } catch {
    // Advisory only; nothing to do without storage.
  }
}

/**
 * Record one request attempt against today's budget and return the new
 * state. The read-modify-write is serialized through the Web Locks API so
 * two tabs generating at once don't clobber each other's counts and blow
 * past OpenRouter's real daily cap.
 */
export async function recordAttempt(
  now: Date = new Date(),
  storage: StorageLike | null = defaultStorage(),
): Promise<DailyBudget> {
  const bump = () => {
    const budget = getBudget(now, storage);
    const next = { ...budget, used: budget.used + 1 };
    save(next, storage);
    return next;
  };
  const locks = (globalThis as { navigator?: Navigator }).navigator?.locks;
  if (!locks?.request) return bump();
  try {
    return await locks.request('braincells-budget', async () => bump());
  } catch {
    return bump();
  }
}

/**
 * The daily cap that matches an OpenRouter account's tier. Accounts that have
 * ever bought $10 of credits read as non-free-tier (`is_free_tier: false` on
 * `/auth/key`) and get the raised cap; everyone else stays at the free tier's.
 */
export function limitForAccount(isFreeTier: boolean): number {
  return isFreeTier ? FREE_TIER_DAILY_LIMIT : UNLOCKED_DAILY_LIMIT;
}

/** Set the daily cap (e.g. after the user's one-time $10 unlock). */
export function setDailyLimit(
  limit: number,
  now: Date = new Date(),
  storage: StorageLike | null = defaultStorage(),
): DailyBudget {
  const budget = getBudget(now, storage);
  const next = { ...budget, limit: Math.max(1, Math.floor(limit)) };
  save(next, storage);
  return next;
}

export function remaining(budget: DailyBudget): number {
  return Math.max(0, budget.limit - budget.used);
}
