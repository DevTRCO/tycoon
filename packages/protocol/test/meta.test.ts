import { describe, expect, it } from 'vitest';
import {
  COSMETICS,
  COSMETIC_KINDS,
  DAILY_GOAL_SLOTS,
  DEFAULT_LOOK,
  GOALS,
  SEASON_STEPS,
  WEEKLY_GOAL_SLOTS,
  activeGoals,
  cleanLook,
  cleanStats,
  cleanStatsRecord,
  cosmetic,
  dayKey,
  goalIncrement,
  nextWeekAt,
  seasonEndsAt,
  seasonId,
  seasonPointsForMatch,
  signToken,
  verifyToken,
  weekKey,
  type MatchCall,
  type MatchStats,
} from '../src/index';

const DAY = 24 * 60 * 60 * 1000;
const full: MatchStats = { roundsWon: 500, revolutions: 500, eightStops: 500, wheels: 500, jokersPlayed: 500, cardsPlayed: 500, finishedFirstRounds: 500 };

describe('periods', () => {
  it('names days, ISO weeks and seasons in UTC', () => {
    expect(dayKey(Date.UTC(2026, 11, 29, 23, 59, 59))).toBe('2026-12-29');
    expect(dayKey(Date.UTC(2026, 11, 30))).toBe('2026-12-30');
    // Week years differ from calendar years around New Year.
    expect(weekKey(Date.UTC(2026, 0, 1))).toBe('2026-W01');
    expect(weekKey(Date.UTC(2024, 11, 30))).toBe('2025-W01');
    expect(weekKey(Date.UTC(2021, 0, 3))).toBe('2020-W53');
    expect(weekKey(Date.UTC(2027, 0, 3, 23))).toBe('2026-W53');
    expect(weekKey(Date.UTC(2027, 0, 4))).toBe('2027-W01');
    expect(nextWeekAt(Date.UTC(2026, 0, 1, 12))).toBe(Date.UTC(2026, 0, 5));
    expect(nextWeekAt(Date.UTC(2026, 0, 5))).toBe(Date.UTC(2026, 0, 12)); // a Monday
    expect(seasonId(Date.UTC(2026, 11, 31, 23, 59))).toBe('2026-12');
    expect(seasonEndsAt(Date.UTC(2026, 11, 31, 23, 59))).toBe(Date.UTC(2027, 0, 1));
  });
});

describe('goal catalogue', () => {
  it('has unique ids, short plain titles and rewards in range', () => {
    expect(new Set(GOALS.map((g) => g.id)).size).toBe(GOALS.length);
    for (const g of GOALS) {
      const words = g.title.split(' ').length;
      expect(words, g.title).toBeGreaterThanOrEqual(2);
      expect(words, g.title).toBeLessThanOrEqual(5);
      expect(g.title).not.toMatch(/[·•\-–—]/);
      expect(g.target).toBeGreaterThan(0);
      if (g.scope === 'daily') {
        expect(g.reward).toBeGreaterThanOrEqual(300);
        expect(g.reward).toBeLessThanOrEqual(800);
        expect(g.modes).toEqual(['ranked', 'friends', 'solo']);
      } else {
        expect(g.reward).toBeGreaterThanOrEqual(2000);
        expect(g.reward).toBeLessThanOrEqual(5000);
        expect(g.modes).toEqual(['ranked', 'friends']);
      }
    }
  });

  it('picks three daily and three weekly goals, the same all day and all week', () => {
    const t = Date.UTC(2026, 5, 10, 0, 0, 0); // a Wednesday
    const a = activeGoals(t);
    expect(activeGoals(t + DAY - 1)).toEqual(a);
    expect(a.daily).toHaveLength(3);
    expect(a.weekly).toHaveLength(3);
    a.daily.forEach((g, slot) => expect(DAILY_GOAL_SLOTS[slot]).toContain(g));
    a.weekly.forEach((g, slot) => expect(WEEKLY_GOAL_SLOTS[slot]).toContain(g));
    expect(a.dailyPeriod).toBe('d:2026-06-10');
    expect(a.weeklyPeriod).toBe('w:2026-W24');
    expect(a.dailyResetsAt).toBe(t + DAY);
    const tomorrow = activeGoals(t + DAY);
    expect(tomorrow.dailyPeriod).toBe('d:2026-06-11');
    expect(tomorrow.weekly).toEqual(a.weekly);
    expect(tomorrow.weeklyResetsAt).toBe(a.weeklyResetsAt);
  });

  it('gets around to every goal over a year', () => {
    const seen = new Set<string>();
    for (let d = 0; d < 365; d++) {
      const a = activeGoals(Date.UTC(2026, 0, 1) + d * DAY);
      for (const g of [...a.daily, ...a.weekly]) seen.add(g.id);
    }
    expect(seen.size).toBe(GOALS.length);
  });

  it('turns a match into goal progress', () => {
    const stats = { ...full, roundsWon: 2, cardsPlayed: 31, jokersPlayed: 1 };
    expect(goalIncrement('matches', 4, stats)).toBe(1);
    expect(goalIncrement('matchWins', 1, stats)).toBe(1);
    expect(goalIncrement('matchWins', 2, stats)).toBe(0);
    expect(goalIncrement('topTwo', 2, stats)).toBe(1);
    expect(goalIncrement('topTwo', 3, stats)).toBe(0);
    expect(goalIncrement('roundsWon', 3, stats)).toBe(2);
    expect(goalIncrement('cards', 3, stats)).toBe(31);
    expect(goalIncrement('jokers', 3, stats)).toBe(1);
  });
});

describe('season', () => {
  it('gives points by mode and place', () => {
    expect([1, 2, 3, 4].map((p) => seasonPointsForMatch('ranked', p, 4))).toEqual([25, 20, 15, 10]);
    expect([1, 2, 3, 4].map((p) => seasonPointsForMatch('friends', p, 4))).toEqual([12, 10, 7, 5]);
    expect([1, 4].map((p) => seasonPointsForMatch('solo', p, 4))).toEqual([2, 2]);
  });

  it('has ten rising steps whose items exist and cannot be bought', () => {
    expect(SEASON_STEPS.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    SEASON_STEPS.forEach((s, i) => i > 0 && expect(s.threshold).toBeGreaterThan(SEASON_STEPS[i - 1]!.threshold));
    const items = SEASON_STEPS.flatMap((s) => (s.reward.kind === 'item' ? [s.reward.id] : []));
    expect(items.sort()).toEqual(COSMETICS.filter((c) => c.seasonOnly).map((c) => c.id).sort());
  });
});

describe('cosmetics', () => {
  it('has one free default per kind and a price or the season for everything else', () => {
    for (const kind of COSMETIC_KINDS) {
      expect(COSMETICS.filter((c) => c.kind === kind && c.isDefault)).toHaveLength(1);
    }
    expect(new Set(COSMETICS.map((c) => c.id)).size).toBe(COSMETICS.length);
    for (const c of COSMETICS) {
      if (c.isDefault) expect(c.price).toBe(0);
      else if (c.seasonOnly) expect(c.price).toBeNull();
      else expect(c.price).toBeGreaterThan(0);
    }
    expect(cosmetic('avatar-5')?.price).toBe(8000);
    expect(cosmetic('nope')).toBeUndefined();
    expect(cosmetic(7)).toBeUndefined();
  });

  it('cleans looks against the catalogue', () => {
    expect(cleanLook({ avatar: 'avatar-3', cardBack: 'deck-back-2', table: 'table-3', extra: 1 })).toEqual({ avatar: 'avatar-3', cardBack: 'deck-back-2', table: 'table-3' });
    // Wrong kind, unknown id, wrong type: the default of the kind.
    expect(cleanLook({ avatar: 'table-2', cardBack: '<script>', table: 5 })).toEqual(DEFAULT_LOOK);
    expect(cleanLook({})).toEqual(DEFAULT_LOOK);
    expect(cleanLook(undefined)).toBeNull();
    expect(cleanLook('avatar-1')).toBeNull();
  });
});

describe('match stats', () => {
  it('keeps known counters as integers in 0..500 and drops the rest', () => {
    expect(cleanStats({ roundsWon: 3, wheels: 501, cardsPlayed: 12.5, jokersPlayed: -1, eightStops: '4', revolutions: NaN, hack: 9 })).toEqual({
      roundsWon: 3,
      revolutions: 0,
      eightStops: 0,
      wheels: 500,
      jokersPlayed: 0,
      cardsPlayed: 0,
      finishedFirstRounds: 0,
    });
    expect(cleanStats(null)).toEqual(cleanStats({}));
    expect(cleanStatsRecord({ a: { wheels: 1 }, x: full, '': full }, ['a', 'b'])).toEqual({ a: { ...cleanStats({}), wheels: 1 } });
    expect(cleanStatsRecord([full])).toEqual({});
    expect(Object.keys(cleanStatsRecord(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, full]))))).toHaveLength(8);
  });

  it('fit into a signed settle call even for four humans with maxed counters', async () => {
    const ids = Array.from({ length: 4 }, () => crypto.randomUUID());
    const call: MatchCall = { kind: 'settle', matchId: crypto.randomUUID(), standings: ids, stats: Object.fromEntries(ids.map((id) => [id, full])) };
    const secret = 'a-test-secret-of-some-length';
    const token = await signToken({ ...call, exp: Math.floor(Date.now() / 1000) + 30 }, secret, 'match');
    expect(token.length).toBeLessThan(2000);
    expect(await verifyToken<MatchCall>(token, secret, 'match')).toMatchObject({ kind: 'settle', stats: call.stats });
  });
});
