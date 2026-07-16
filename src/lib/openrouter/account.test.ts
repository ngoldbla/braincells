import { describe, expect, it, vi } from 'vitest';
import { FREE_TIER_DAILY_LIMIT, getBudget, UNLOCKED_DAILY_LIMIT } from '../ai/budget';
import { isPaidEligible, syncDailyLimitFromAccount } from './account';

function fakeStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

const DAY = new Date('2026-07-03T10:00:00Z');

describe('syncDailyLimitFromAccount', () => {
  it('raises the local cap when the account is credited (not free-tier)', async () => {
    const storage = fakeStorage();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: { is_free_tier: false } }), { status: 200 }),
    );
    await syncDailyLimitFromAccount('sk-or-v1-test', { fetchImpl, now: DAY, storage });
    expect(getBudget(DAY, storage).limit).toBe(UNLOCKED_DAILY_LIMIT);
    // A credited account can select paid models.
    expect(isPaidEligible(storage)).toBe(true);
  });

  it('keeps the free-tier cap for a free account', async () => {
    const storage = fakeStorage();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: { is_free_tier: true } }), { status: 200 }),
    );
    await syncDailyLimitFromAccount('k', { fetchImpl, now: DAY, storage });
    expect(getBudget(DAY, storage).limit).toBe(FREE_TIER_DAILY_LIMIT);
    expect(isPaidEligible(storage)).toBe(false);
  });

  it('is best-effort: a failed lookup returns null and leaves the cap untouched', async () => {
    const storage = fakeStorage();
    const fetchImpl = vi.fn(async () => new Response('boom', { status: 500 }));
    expect(
      await syncDailyLimitFromAccount('k', { fetchImpl, now: DAY, storage }),
    ).toBeNull();
    expect(getBudget(DAY, storage).limit).toBe(FREE_TIER_DAILY_LIMIT);
  });
});
