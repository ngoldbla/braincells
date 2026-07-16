import { describe, expect, it } from 'vitest';
import {
  FREE_TIER_DAILY_LIMIT,
  getBudget,
  limitForAccount,
  recordAttempt,
  remaining,
  setDailyLimit,
  UNLOCKED_DAILY_LIMIT,
} from './budget';

function fakeStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

const DAY1 = new Date('2026-07-03T10:00:00Z');
const DAY2 = new Date('2026-07-04T00:30:00Z');

describe('daily budget', () => {
  it('starts fresh at the free-tier limit', () => {
    const budget = getBudget(DAY1, fakeStorage());
    expect(budget).toEqual({
      date: '2026-07-03',
      used: 0,
      limit: FREE_TIER_DAILY_LIMIT,
    });
  });

  it('counts attempts and computes the remainder', async () => {
    const storage = fakeStorage();
    await recordAttempt(DAY1, storage);
    await recordAttempt(DAY1, storage);
    const budget = getBudget(DAY1, storage);
    expect(budget.used).toBe(2);
    expect(remaining(budget)).toBe(FREE_TIER_DAILY_LIMIT - 2);
  });

  it('resets the counter on a new UTC day but keeps the limit', async () => {
    const storage = fakeStorage();
    setDailyLimit(1000, DAY1, storage);
    await recordAttempt(DAY1, storage);
    const nextDay = getBudget(DAY2, storage);
    expect(nextDay.used).toBe(0);
    expect(nextDay.limit).toBe(1000);
  });

  it('survives corrupt storage', () => {
    const storage = fakeStorage();
    storage.setItem('braincells.openrouter.budget', '{not json');
    expect(getBudget(DAY1, storage).used).toBe(0);
  });

  it('works without any storage at all', () => {
    expect(remaining(getBudget(DAY1, null))).toBe(FREE_TIER_DAILY_LIMIT);
  });
});

describe('limitForAccount', () => {
  it('gives credited (non-free-tier) accounts the unlocked cap', () => {
    expect(limitForAccount(false)).toBe(UNLOCKED_DAILY_LIMIT);
  });

  it('keeps free-tier accounts at the free-tier cap', () => {
    expect(limitForAccount(true)).toBe(FREE_TIER_DAILY_LIMIT);
  });
});
