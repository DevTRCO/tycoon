import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DAILY_BONUS,
  DAILY_BONUS_INTERVAL_MS,
  START_CHIPS,
  START_RATING,
  buyItem,
  claimDailyBonus,
  claimGoal,
  claimSeasonStep,
  ensureUser,
  equipItem,
  getAccount,
  getInventory,
  getLook,
  getMeta,
  holdemLeaderboard,
  holdemSeasonPoints,
  leaderboard,
  migrate,
  recordSoloMatch,
  refundMatch,
  refundStaleMatches,
  settleHoldemMatch,
  settleMatch,
  startMatch,
} from '../src/index';
import type { Db } from '../src/index';
import { goalProgress, holdemMatches, ledger, matches, seasonProgress, userEquipped, userItems, users } from '../src/schema';
import {
  SEASON_DUPLICATE_CHIPS,
  SEASON_STEPS,
  SOLO_SEASON_MATCHES_PER_DAY,
  activeGoals,
  emptyStats,
} from '@tycoon/protocol';
import type { GoalDef, MatchStats } from '@tycoon/protocol';

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

/** Empties all data tables (keeps the schema) so one database can serve many tests. */
export async function resetData(db: Db): Promise<void> {
  await db.orm.execute(
    sql`truncate table holdem_matches, goal_progress, season_progress, season_claims, user_items, user_equipped, solo_matches, ledger, matches, users restart identity cascade`,
  );
}

/** Runs the whole behavioural suite against whatever database `open` provides (must be empty). */
export function defineSuite(label: string, open: () => Promise<Db>, release: (db: Db) => Promise<void>): void {
  describe(label, () => {
    let db: Db;
    beforeEach(async () => {
      db = await open();
    });
    afterEach(async () => {
      await release(db);
    });

    async function ledgerRows(userId: string) {
      return db.orm.select().from(ledger).where(eq(ledger.userId, userId)).orderBy(ledger.id);
    }

    /** users.chips == sum(ledger.delta) for every user, and nobody is negative. */
    async function expectInvariant() {
      const rows = await db.orm
        .select({
          id: users.id,
          chips: users.chips,
          booked: sql<string>`coalesce((select sum(l.delta) from ledger l where l.user_id = "users"."id"), 0)`,
        })
        .from(users);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(Number(row.booked), `ledger sum of ${row.id}`).toBe(row.chips);
        expect(row.chips).toBeGreaterThanOrEqual(0);
      }
    }

    async function signup(...ids: string[]) {
      for (const id of ids) await ensureUser(db, { id, name: id.toUpperCase() }, T0);
    }

    /** Sets a balance through a booked correction so the invariant keeps holding. */
    async function setChips(id: string, chips: number) {
      const current = (await getAccount(db, id))!.chips;
      await db.orm.update(users).set({ chips }).where(eq(users.id, id));
      await db.orm.insert(ledger).values({ userId: id, delta: chips - current, reason: 'refill' });
    }

    const chipsOf = async (id: string) => (await getAccount(db, id))!.chips;
    const four = (matchId: string, mode: 'ranked' | 'friends' = 'friends') => ({
      matchId,
      tableId: 't1',
      mode,
      players: [
        { id: 'a', bot: false },
        { id: 'b', bot: false },
        { id: 'bot1', bot: true },
        { id: 'bot2', bot: true },
      ],
    });

    /**
     * A running match as it was booked while chips were still wagered: the ante is debited from
     * a and b and the match is 'started'. Production still holds such rows.
     */
    async function stakedMatch(matchId: string, ante: number, startedAt: number, mode: 'ranked' | 'friends' = 'friends') {
      await db.orm.insert(matches).values({ ...four(matchId, mode), id: matchId, ante, status: 'started', createdAt: new Date(startedAt) });
      for (const userId of ['a', 'b']) {
        await db.orm.update(users).set({ chips: sql`${users.chips} - ${ante}` }).where(eq(users.id, userId));
        await db.orm.insert(ledger).values({ userId, delta: -ante, reason: 'ante', matchId });
      }
    }

    describe('accounts', () => {
      it('signs a user up exactly once with START_CHIPS', async () => {
        const first = await ensureUser(db, { id: 'a', name: 'Alice' }, T0);
        expect(first).toEqual({
          id: 'a',
          name: 'Alice',
          chips: START_CHIPS,
          matchesPlayed: 0,
          matchesWon: 0,
          rating: START_RATING,
          holdemRating: START_RATING,
          holdemPlayed: 0,
          holdemWon: 0,
          nextBonusAt: null,
        });
        const second = await ensureUser(db, { id: 'a', name: 'Alice' }, T0 + 1000);
        expect(second).toEqual(first);
        expect(await ledgerRows('a')).toMatchObject([{ delta: START_CHIPS, reason: 'signup', matchId: null }]);
      });

      it('signs up once under concurrent calls', async () => {
        const results = await Promise.all(
          Array.from({ length: 8 }, () => ensureUser(db, { id: 'a', name: 'Alice' }, T0)),
        );
        for (const r of results) expect(r.chips).toBe(START_CHIPS);
        expect(await ledgerRows('a')).toHaveLength(1);
        await expectInvariant();
      });

      it('updates the name without touching chips', async () => {
        await ensureUser(db, { id: 'a', name: 'Alice' }, T0);
        const renamed = await ensureUser(db, { id: 'a', name: '  Alicia  ' }, T0);
        expect(renamed.name).toBe('Alicia');
        expect(renamed.chips).toBe(START_CHIPS);
        expect((await getAccount(db, 'a'))!.name).toBe('Alicia');
        expect(await ledgerRows('a')).toHaveLength(1);
      });

      it('rejects invalid users and returns null for unknown accounts', async () => {
        await expect(ensureUser(db, { id: '', name: 'x' })).rejects.toThrow(TypeError);
        await expect(ensureUser(db, { id: 'a', name: '   ' })).rejects.toThrow(TypeError);
        expect(await getAccount(db, 'nobody')).toBeNull();
        await expect(claimDailyBonus(db, 'nobody')).rejects.toThrow(/unknown user/);
      });
    });

    describe('daily bonus', () => {
      it('grants once per interval', async () => {
        await signup('a');
        const first = await claimDailyBonus(db, 'a', T0);
        expect(first.granted).toBe(true);
        expect(first.account.chips).toBe(START_CHIPS + DAILY_BONUS);
        expect(first.account.nextBonusAt).toBe(T0 + DAILY_BONUS_INTERVAL_MS);

        const early = await claimDailyBonus(db, 'a', T0 + DAILY_BONUS_INTERVAL_MS - 1);
        expect(early.granted).toBe(false);
        expect(early.account.chips).toBe(START_CHIPS + DAILY_BONUS);
        expect(early.account.nextBonusAt).toBe(T0 + DAILY_BONUS_INTERVAL_MS);

        const due = T0 + DAILY_BONUS_INTERVAL_MS;
        expect((await getAccount(db, 'a', due))!.nextBonusAt).toBeNull();
        const later = await claimDailyBonus(db, 'a', due);
        expect(later.granted).toBe(true);
        expect(later.account.chips).toBe(START_CHIPS + 2 * DAILY_BONUS);
        expect(later.account.nextBonusAt).toBe(due + DAILY_BONUS_INTERVAL_MS);

        expect((await ledgerRows('a')).filter((r) => r.reason === 'daily_bonus')).toHaveLength(2);
        await expectInvariant();
      });

      it('grants once for concurrent claims', async () => {
        await signup('a');
        const results = await Promise.all(Array.from({ length: 6 }, () => claimDailyBonus(db, 'a', T0)));
        expect(results.filter((r) => r.granted)).toHaveLength(1);
        expect(await chipsOf('a')).toBe(START_CHIPS + DAILY_BONUS);
        await expectInvariant();
      });
    });

    describe('startMatch (older table servers)', () => {
      it('records the match and leaves every balance alone', async () => {
        await signup('a', 'b');
        await setChips('b', 0);
        // The ante such a table server still sends is ignored.
        expect(await startMatch(db, { ...four('m1'), ante: 1_000 } as ReturnType<typeof four>)).toEqual({ ok: true });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        expect(await chipsOf('b')).toBe(0);
        expect((await ledgerRows('a')).filter((r) => r.matchId)).toHaveLength(0);
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m).toMatchObject({ tableId: 't1', ante: 0, status: 'started', standings: null, mode: 'friends' });
        expect(m!.players).toEqual(four('m1').players);
        expect(await getAccount(db, 'bot1')).toBeNull();
        await expectInvariant();
      });

      it('is idempotent by matchId, sequentially and concurrently', async () => {
        await signup('a', 'b');
        const results = await Promise.all(Array.from({ length: 5 }, () => startMatch(db, four('m1'))));
        for (const r of results) expect(r).toEqual({ ok: true });
        expect(await startMatch(db, { ...four('m1'), tableId: 'other' })).toEqual({ ok: true });
        const rows = await db.orm.select().from(matches);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.tableId).toBe('t1');
      });

      it('throws on invalid input', async () => {
        await signup('a', 'b');
        const base = four('m1');
        await expect(startMatch(db, { ...base, matchId: '' })).rejects.toThrow(TypeError);
        await expect(startMatch(db, { ...base, tableId: '' })).rejects.toThrow(TypeError);
        await expect(startMatch(db, { ...base, players: base.players.slice(0, 2) })).rejects.toThrow(RangeError);
        await expect(
          startMatch(db, { ...base, players: [...base.players, { id: 'x', bot: true }, { id: 'y', bot: true }] }),
        ).rejects.toThrow(RangeError);
        await expect(
          startMatch(db, { ...base, players: [...base.players.slice(0, 3), { id: 'a', bot: true }] }),
        ).rejects.toThrow(RangeError);
        await expect(
          startMatch(db, { ...base, players: [...base.players.slice(0, 3), { id: '', bot: true }] }),
        ).rejects.toThrow(TypeError);
        expect(await db.orm.select().from(matches)).toHaveLength(0);
      });
    });

    describe('settleMatch', () => {
      it('records the match with its result and moves no chips', async () => {
        await signup('a', 'b');
        const res = await settleMatch(db, { ...four('m1'), standings: ['a', 'bot1', 'b', 'bot2'] });
        expect(res).toEqual({ ok: true, rating: null });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 1, matchesWon: 1 });
        expect(await getAccount(db, 'b', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 1, matchesWon: 0 });
        expect((await ledgerRows('a')).map((r) => r.reason)).toEqual(['signup']);
        expect((await ledgerRows('b')).map((r) => r.reason)).toEqual(['signup']);
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m).toMatchObject({ tableId: 't1', ante: 0, mode: 'friends', status: 'settled', standings: ['a', 'bot1', 'b', 'bot2'] });
        expect(m!.players).toEqual(four('m1').players);
        expect(m!.settledAt).toBeInstanceOf(Date);
        await expectInvariant();
      });

      it('a ranked match alone changes the rating and nothing about the chips', async () => {
        await signup('a', 'b');
        const res = await settleMatch(db, { ...four('m1', 'ranked'), standings: ['a', 'bot1', 'bot2', 'b'] });
        expect(res).toEqual({ ok: true, rating: { a: { before: 1000, after: 1030 }, b: { before: 1000, after: 970 } } });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, rating: 1030, matchesWon: 1 });
        expect(await getAccount(db, 'b', T0)).toMatchObject({ chips: START_CHIPS, rating: 970, matchesWon: 0 });
        expect((await db.orm.select().from(ledger)).map((r) => r.reason)).toEqual(['signup', 'signup']);
        await expectInvariant();
      });

      it('a friends match moves goals and the season and nothing else', async () => {
        await signup('a', 'b');
        const res = await settleMatch(db, { ...four('m1', 'friends'), standings: ['a', 'bot1', 'bot2', 'b'] }, T0);
        expect(res).toEqual({ ok: true, rating: null });
        for (const id of ['a', 'b']) {
          expect(await getAccount(db, id, T0)).toMatchObject({ chips: START_CHIPS, rating: START_RATING });
          expect((await ledgerRows(id)).map((r) => r.reason)).toEqual(['signup']);
          const meta = (await getMeta(db, id, T0))!;
          expect(meta.season.points).toBeGreaterThan(0);
          expect([...meta.goals.daily, ...meta.goals.weekly].some((g) => g.progress > 0)).toBe(true);
        }
      });

      it('also settles a match an older table server announced first (old call shape)', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1', 'ranked'));
        const res = await settleMatch(db, { matchId: 'm1', standings: ['bot1', 'a', 'bot2', 'b'] });
        expect(res).toMatchObject({ ok: true, rating: { a: { before: 1000 }, b: { before: 1000 } } });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 1, matchesWon: 0 });
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m).toMatchObject({ status: 'settled', ante: 0 });
        await expectInvariant();
      });

      it('gives the ante back when a match from before the change is settled, and rates it', async () => {
        await signup('a', 'b');
        await stakedMatch('old', 1_000, T0, 'ranked');
        expect(await chipsOf('a')).toBe(START_CHIPS - 1_000);
        // Whether the result comes in the old shape or the new one makes no difference.
        const res = await settleMatch(db, { ...four('old', 'friends'), tableId: 'elsewhere', standings: ['a', 'bot1', 'bot2', 'b'] });
        expect(res).toEqual({ ok: true, rating: { a: { before: 1000, after: 1030 }, b: { before: 1000, after: 970 } } });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        expect(await chipsOf('b')).toBe(START_CHIPS);
        expect((await ledgerRows('b')).at(-1)).toMatchObject({ delta: 1_000, reason: 'refund', matchId: 'old' });
        await settleMatch(db, { matchId: 'old', standings: ['a', 'bot1', 'bot2', 'b'] });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        await expectInvariant();
      });

      it('is idempotent, sequentially and concurrently', async () => {
        await signup('a', 'b');
        const input = { ...four('m1'), standings: ['a', 'bot1', 'b', 'bot2'] };
        const results = await Promise.all(Array.from({ length: 5 }, () => settleMatch(db, input)));
        for (const r of results) expect(r).toEqual({ ok: true, rating: null });
        // A repeat with different standings still reports the first settlement.
        expect(await settleMatch(db, { ...input, standings: ['b', 'a', 'bot1', 'bot2'] })).toEqual({ ok: true, rating: null });
        expect(await settleMatch(db, { matchId: 'm1', standings: ['b', 'a', 'bot1', 'bot2'] })).toEqual({ ok: true, rating: null });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 1, matchesWon: 1 });
        expect(await getAccount(db, 'b', T0)).toMatchObject({ matchesPlayed: 1, matchesWon: 0 });
        expect(await db.orm.select().from(matches)).toHaveLength(1);
        await expectInvariant();
      });

      it('rejects unknown matches and wrong standings without booking', async () => {
        await signup('a', 'b');
        expect(await settleMatch(db, { matchId: 'nope', standings: ['a', 'b', 'bot1', 'bot2'] })).toEqual({
          ok: false,
          error: 'unknownMatch',
        });
        const bad = [
          ['a', 'b', 'bot1'], // missing one
          ['a', 'b', 'bot1', 'bot2', 'x'], // one too many
          ['a', 'b', 'bot1', 'stranger'], // foreign id
          ['a', 'a', 'bot1', 'bot2'], // duplicate
          [],
        ];
        for (const standings of bad) {
          expect(await settleMatch(db, { ...four('m1'), standings })).toEqual({ ok: false, error: 'badStandings' });
        }
        // Nothing was recorded for a result that was refused.
        expect(await db.orm.select().from(matches)).toHaveLength(0);
        await startMatch(db, four('m2'));
        for (const standings of bad) {
          expect(await settleMatch(db, { matchId: 'm2', standings })).toEqual({ ok: false, error: 'badStandings' });
        }
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm2'));
        expect(m!.status).toBe('started');
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 0 });
        // Still settleable with correct standings.
        expect((await settleMatch(db, { matchId: 'm2', standings: ['a', 'b', 'bot1', 'bot2'] })).ok).toBe(true);
        expect((await settleMatch(db, { ...four('m1'), standings: ['a', 'b', 'bot1', 'bot2'] })).ok).toBe(true);
      });

      it('refuses a broken match record instead of throwing', async () => {
        await signup('a', 'b');
        const base = { ...four('m1'), standings: ['a', 'b', 'bot1', 'bot2'] };
        const broken = [
          { ...base, tableId: '' },
          { ...base, tableId: undefined },
          { ...base, players: undefined },
          { ...base, players: base.players.slice(0, 2) },
          { ...base, players: [...base.players.slice(0, 3), { id: 'a', bot: true }] },
          { ...base, players: 'everybody' as never },
          { ...base, mode: 'solo' as never },
        ];
        for (const input of broken) expect(await settleMatch(db, input)).toEqual({ ok: false, error: 'badMatch' });
        expect(await db.orm.select().from(matches)).toHaveLength(0);
        expect(await getAccount(db, 'a', T0)).toMatchObject({ matchesPlayed: 0 });
      });

      it('skips a seat without an account', async () => {
        await signup('a');
        const res = await settleMatch(db, { ...four('m1', 'ranked'), standings: ['b', 'a', 'bot1', 'bot2'] });
        expect(res).toMatchObject({ ok: true, rating: { a: { before: 1000 } } });
        expect(res.ok && res.rating && 'b' in res.rating).toBe(false);
        expect(await getAccount(db, 'b')).toBeNull();
        expect(await getAccount(db, 'a', T0)).toMatchObject({ matchesPlayed: 1 });
      });
    });

    describe('rating', () => {
      const ratingOf = async (id: string) => (await getAccount(db, id))!.rating;
      const humans = (ids: string[], bots: string[]) => [
        ...ids.map((id) => ({ id, bot: false })),
        ...bots.map((id) => ({ id, bot: true })),
      ];

      it('starts every account at START_RATING', async () => {
        await signup('a');
        expect(START_RATING).toBe(1000);
        expect(await getAccount(db, 'a', T0)).toMatchObject({ rating: START_RATING });
      });

      it('moves ratings by place in a ranked match and reports before/after', async () => {
        await signup('a', 'b', 'c', 'd');
        const res = await settleMatch(db, {
          matchId: 'r1',
          tableId: 't',
          mode: 'ranked',
          players: humans(['a', 'b', 'c', 'd'], []),
          standings: ['c', 'a', 'd', 'b'],
        });
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'r1'));
        expect(m!.mode).toBe('ranked');
        expect(res).toMatchObject({
          ok: true,
          rating: {
            c: { before: 1000, after: 1030 },
            a: { before: 1000, after: 1012 },
            d: { before: 1000, after: 988 },
            b: { before: 1000, after: 970 },
          },
        });
        expect([await ratingOf('a'), await ratingOf('b'), await ratingOf('c'), await ratingOf('d')]).toEqual([1012, 970, 1030, 988]);
        await expectInvariant();
      });

      it('counts half against bots only, and full with two humans at the table', async () => {
        await signup('a', 'b');
        const alone = { tableId: 't', mode: 'ranked' as const, players: humans(['a'], ['bot1', 'bot2', 'bot3']) };
        expect(await settleMatch(db, { ...alone, matchId: 'r1', standings: ['a', 'bot1', 'bot2', 'bot3'] })).toMatchObject({
          rating: { a: { before: 1000, after: 1015 } },
        });
        expect(await settleMatch(db, { ...alone, matchId: 'r2', standings: ['bot1', 'bot2', 'a', 'bot3'] })).toMatchObject({
          rating: { a: { before: 1015, after: 1009 } },
        });
        expect(await settleMatch(db, { ...four('r3', 'ranked'), standings: ['bot1', 'b', 'bot2', 'a'] })).toMatchObject({
          rating: { a: { before: 1009, after: 979 }, b: { before: 1000, after: 1012 } },
        });
      });

      it('defaults to ranked when no mode is given', async () => {
        await signup('a', 'b');
        const players = humans(['a'], ['bot1', 'bot2', 'bot3']);
        const res = await settleMatch(db, { matchId: 'r1', tableId: 't', players, standings: ['bot1', 'bot2', 'bot3', 'a'] });
        expect(res).toMatchObject({ rating: { a: { before: 1000, after: 985 } } });
        await startMatch(db, { matchId: 'r2', tableId: 't', players: humans(['b'], ['bot1', 'bot2', 'bot3']) });
        expect(await settleMatch(db, { matchId: 'r2', standings: ['bot1', 'bot2', 'bot3', 'b'] })).toMatchObject({
          rating: { b: { before: 1000, after: 985 } },
        });
      });

      it('leaves ratings alone in friends matches', async () => {
        await signup('a', 'b');
        const res = await settleMatch(db, { ...four('f1', 'friends'), standings: ['a', 'bot1', 'bot2', 'b'] });
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'f1'));
        expect(m!.mode).toBe('friends');
        expect(res).toMatchObject({ ok: true, rating: null });
        expect([await ratingOf('a'), await ratingOf('b')]).toEqual([1000, 1000]);
        expect(await getAccount(db, 'a', T0)).toMatchObject({ matchesPlayed: 1, matchesWon: 1 });
      });

      it('applies a settlement once, however often and however concurrently it is sent', async () => {
        await signup('a', 'b');
        const input = { ...four('r1', 'ranked'), standings: ['a', 'bot1', 'bot2', 'b'] };
        const expected = { a: { before: 1000, after: 1030 }, b: { before: 1000, after: 970 } };
        const results = await Promise.all(Array.from({ length: 5 }, () => settleMatch(db, input)));
        for (const r of results) expect(r).toEqual({ ok: true, rating: expected });
        // Different standings on a repeat change nothing and report the first result.
        expect(await settleMatch(db, { matchId: 'r1', standings: ['b', 'a', 'bot1', 'bot2'] })).toEqual({
          ok: true,
          rating: expected,
        });
        expect([await ratingOf('a'), await ratingOf('b')]).toEqual([1030, 970]);
        expect(await getAccount(db, 'a', T0)).toMatchObject({ matchesPlayed: 1 });
      });

      it('never drops below 0', async () => {
        await signup('a', 'b');
        await db.orm.update(users).set({ rating: 10 }).where(eq(users.id, 'b'));
        const res = await settleMatch(db, { ...four('r1', 'ranked'), standings: ['a', 'bot1', 'bot2', 'b'] });
        expect(res).toMatchObject({ rating: { b: { before: 10, after: 0 } } });
        expect(await ratingOf('b')).toBe(0);
      });

      it('does not move on refund, and rejects an unknown mode', async () => {
        await signup('a', 'b');
        await startMatch(db, four('r1', 'ranked'));
        await refundMatch(db, 'r1');
        expect(await settleMatch(db, { ...four('r1', 'ranked'), standings: ['a', 'bot1', 'bot2', 'b'] })).toEqual({ ok: false, error: 'refunded' });
        expect([await ratingOf('a'), await ratingOf('b')]).toEqual([1000, 1000]);
        await expect(startMatch(db, { ...four('r2'), mode: 'solo' as never })).rejects.toThrow(RangeError);
      });
    });

    describe('refundMatch', () => {
      it('closes a match without an ante and blocks later settlement, without moving chips', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1'));
        const results = await Promise.all([refundMatch(db, 'm1'), refundMatch(db, 'm1'), refundMatch(db, 'm1')]);
        for (const r of results) expect(r).toEqual({ ok: true });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 0 });
        expect((await ledgerRows('a')).map((r) => r.reason)).toEqual(['signup']);
        expect(await settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] })).toEqual({
          ok: false,
          error: 'refunded',
        });
        await expectInvariant();
      });

      it('returns the ante of a match from before the change once', async () => {
        await signup('a', 'b');
        await stakedMatch('m1', 1_000, T0);
        const results = await Promise.all([refundMatch(db, 'm1'), refundMatch(db, 'm1'), refundMatch(db, 'm1')]);
        for (const r of results) expect(r).toEqual({ ok: true });
        expect(await refundMatch(db, 'm1')).toEqual({ ok: true });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS, matchesPlayed: 0 });
        expect(await chipsOf('b')).toBe(START_CHIPS);
        expect((await ledgerRows('a')).filter((r) => r.reason === 'refund')).toHaveLength(1);
        expect(await settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] })).toEqual({
          ok: false,
          error: 'refunded',
        });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        await expectInvariant();
      });

      it('does not refund settled or unknown matches', async () => {
        await signup('a', 'b');
        await stakedMatch('m1', 100, T0);
        await settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] });
        expect(await refundMatch(db, 'm1')).toEqual({ ok: false });
        expect(await refundMatch(db, 'nope')).toEqual({ ok: false });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        await expectInvariant();
      });

      it('settle and refund racing each other give the ante back exactly once', async () => {
        await signup('a', 'b');
        await stakedMatch('m1', 1_000, T0);
        const [settled, refunded] = await Promise.all([
          settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] }),
          refundMatch(db, 'm1'),
        ]);
        expect(settled.ok).not.toBe(refunded.ok);
        const rows = [...(await ledgerRows('a')), ...(await ledgerRows('b'))];
        expect(rows.filter((r) => r.reason === 'refund')).toHaveLength(2);
        expect(await chipsOf('a')).toBe(START_CHIPS);
        await expectInvariant();
      });
    });

    describe('refundStaleMatches', () => {
      const HOUR = 60 * 60 * 1000;

      it('still refunds a match that was started with an ante before the change', async () => {
        await signup('a', 'b');
        await stakedMatch('old', 1_000, T0);
        await stakedMatch('recent', 100, T0 + 3 * HOUR);
        expect(await chipsOf('a')).toBe(START_CHIPS - 1_100);
        expect(await refundStaleMatches(db, 2 * HOUR, T0 + 4 * HOUR)).toBe(1);
        expect(await chipsOf('a')).toBe(START_CHIPS - 100);
        expect(await chipsOf('b')).toBe(START_CHIPS - 100);
        expect((await ledgerRows('a')).at(-1)).toMatchObject({ delta: 1_000, reason: 'refund', matchId: 'old' });
        const status = async (id: string) => (await db.orm.select().from(matches).where(eq(matches.id, id)))[0]!.status;
        expect([await status('old'), await status('recent')]).toEqual(['refunded', 'started']);
        expect(await refundStaleMatches(db, 2 * HOUR, T0 + 4 * HOUR)).toBe(0);
        await expectInvariant();
      });

      it('leaves matches without an ante alone', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1'));
        await db.orm.update(matches).set({ createdAt: new Date(T0) }).where(eq(matches.id, 'm1'));
        expect(await refundStaleMatches(db, 2 * HOUR, T0 + 4 * HOUR)).toBe(0);
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m!.status).toBe('started');
        expect((await settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] })).ok).toBe(true);
        expect(await chipsOf('a')).toBe(START_CHIPS);
      });
    });

    describe('invariants', () => {
      it('chips == sum(ledger) after a mixed sequence', async () => {
        await signup('a', 'b', 'c');
        await claimDailyBonus(db, 'a', T0);
        await claimDailyBonus(db, 'a', T0 + 5);
        const table = (matchId: string) => ({
          matchId,
          tableId: 't',
          players: [
            { id: 'a', bot: false },
            { id: 'b', bot: false },
            { id: 'c', bot: false },
            { id: 'bot', bot: true },
          ],
        });
        await settleMatch(db, { ...table('m1'), standings: ['bot', 'a', 'b', 'c'] });
        await settleMatch(db, { ...table('m1'), standings: ['bot', 'a', 'b', 'c'] });
        expect((await startMatch(db, table('m2'))).ok).toBe(true);
        await refundMatch(db, 'm2');
        await refundMatch(db, 'm2');
        await settleMatch(db, { ...table('m3'), mode: 'friends', standings: ['c', 'b', 'a', 'bot'] });
        await claimDailyBonus(db, 'b', T0 + DAILY_BONUS_INTERVAL_MS);
        await ensureUser(db, { id: 'a', name: 'Renamed' }, T0);

        expect(await chipsOf('a')).toBe(START_CHIPS + DAILY_BONUS);
        expect(await chipsOf('b')).toBe(START_CHIPS + DAILY_BONUS);
        expect(await chipsOf('c')).toBe(START_CHIPS);
        expect((await db.orm.select().from(ledger)).filter((r) => r.matchId)).toHaveLength(0);
        await expectInvariant();
      });

      it('never lets chips go negative', async () => {
        await signup('a', 'b');
        await setChips('a', 50);
        // The database itself refuses.
        await expect(db.orm.update(users).set({ chips: -1 }).where(eq(users.id, 'a'))).rejects.toThrow();
        await expect(
          db.orm.update(users).set({ chips: sql`${users.chips} - 51` }).where(eq(users.id, 'a')),
        ).rejects.toThrow();
        expect(await chipsOf('a')).toBe(50);
      });

      it('the unique ledger index refuses double bookings of a match', async () => {
        await signup('a', 'b');
        await stakedMatch('m1', 100, T0);
        await expect(
          db.orm.insert(ledger).values({ userId: 'a', delta: -100, reason: 'ante', matchId: 'm1' }),
        ).rejects.toThrow();
        await expect(db.orm.insert(ledger).values({ userId: 'a', delta: 1, reason: 'signup' })).rejects.toThrow();
      });
    });

    describe('leaderboard', () => {
      it('orders by rating, then wins, then age, and honours the limit', async () => {
        await ensureUser(db, { id: 'old', name: 'Old' }, T0);
        await ensureUser(db, { id: 'new', name: 'New' }, T0 + 1000);
        await ensureUser(db, { id: 'rich', name: 'Rich' }, T0 + 2000);
        await ensureUser(db, { id: 'star', name: 'Star' }, T0 + 3000);
        await ensureUser(db, { id: 'winner', name: 'Winner' }, T0 + 4000);
        // Chips no longer decide the order.
        await claimDailyBonus(db, 'rich', T0);
        await db.orm.update(users).set({ rating: 1200 }).where(eq(users.id, 'star'));
        await db.orm.update(users).set({ rating: 900 }).where(eq(users.id, 'old'));
        await db.orm.update(users).set({ matchesWon: 2 }).where(eq(users.id, 'winner'));

        const board = await leaderboard(db);
        expect(board.map((u) => u.id)).toEqual(['star', 'winner', 'new', 'rich', 'old']);
        expect(board[0]).toEqual({
          id: 'star',
          name: 'Star',
          chips: START_CHIPS,
          matchesPlayed: 0,
          matchesWon: 0,
          rating: 1200,
        });
        expect(board[3]).toMatchObject({ id: 'rich', chips: START_CHIPS + DAILY_BONUS, rating: 1000 });
        expect((await leaderboard(db, 2)).map((u) => u.id)).toEqual(['star', 'winner']);
        expect(await leaderboard(db, 0)).toHaveLength(1);
      });
    });

    // -----------------------------------------------------------------------
    // goals, season, cosmetics

    const DAY = 24 * 60 * 60 * 1000;
    /** Stats that move a goal with this metric by `n` (for the place based ones the place does it). */
    function statsFor(goal: GoalDef, n: number): MatchStats {
      const stats = emptyStats();
      const key = (
        {
          roundsWon: 'roundsWon',
          firstFinishes: 'finishedFirstRounds',
          revolutions: 'revolutions',
          eightStops: 'eightStops',
          wheels: 'wheels',
          jokers: 'jokersPlayed',
          cards: 'cardsPlayed',
        } as const
      )[goal.metric as 'roundsWon'];
      if (key) stats[key] = n;
      return stats;
    }
    const everything = (n: number): MatchStats => ({
      roundsWon: n,
      revolutions: n,
      eightStops: n,
      wheels: n,
      jokersPlayed: n,
      cardsPlayed: n,
      finishedFirstRounds: n,
    });
    /** One friends match of a and b against two bots, a first, settled at `now` with `stats` for a. */
    async function playMatch(id: string, now: number, stats: MatchStats | undefined, mode: 'ranked' | 'friends' = 'friends') {
      expect((await startMatch(db, four(id, mode))).ok).toBe(true);
      return settleMatch(db, { matchId: id, standings: ['a', 'bot1', 'bot2', 'b'], stats: stats ? { a: stats } : undefined }, now);
    }
    const meta = async (id: string, now: number) => (await getMeta(db, id, now))!;
    const goalIn = async (id: string, now: number, goalId: string) => {
      const m = await meta(id, now);
      return [...m.goals.daily, ...m.goals.weekly].find((g) => g.id === goalId)!;
    };
    const setPoints = (userId: string, seasonId: string, points: number) =>
      db.orm
        .insert(seasonProgress)
        .values({ userId, seasonId, points })
        .onConflictDoUpdate({ target: [seasonProgress.userId, seasonProgress.seasonId], set: { points } });

    describe('goals', () => {
      it('shows three daily and three weekly goals with no progress for a new player', async () => {
        await signup('a');
        const m = await meta('a', T0);
        const active = activeGoals(T0);
        expect(m.goals.daily.map((g) => g.id)).toEqual(active.daily.map((g) => g.id));
        expect(m.goals.weekly.map((g) => g.id)).toEqual(active.weekly.map((g) => g.id));
        expect(m.goals.daily).toHaveLength(3);
        expect(m.goals.weekly).toHaveLength(3);
        for (const g of [...m.goals.daily, ...m.goals.weekly]) {
          expect(g).toMatchObject({ progress: 0, claimed: false, done: false });
          expect(g.target).toBeGreaterThan(0);
        }
        expect(m.goals.dailyResetsAt).toBe(Date.UTC(2026, 0, 2));
        expect(m.goals.weeklyResetsAt).toBe(Date.UTC(2026, 0, 5)); // 2026-01-01 is a Thursday
        expect(m.chips).toBe(START_CHIPS);
        expect(await getMeta(db, 'nobody', T0)).toBeNull();
      });

      it('moves every active goal once per match, however often the match is settled', async () => {
        await signup('a', 'b');
        const active = activeGoals(T0);
        const all = [...active.daily, ...active.weekly];
        const first = await playMatch('m1', T0, everything(1));
        expect(first.ok).toBe(true);
        const after = await meta('a', T0);
        // a came first with one of everything: every goal moved by exactly one.
        for (const g of [...after.goals.daily, ...after.goals.weekly]) expect(g.progress, g.id).toBe(1);
        // b came last without stats: only the "play matches" kind of goal moved.
        const other = await meta('b', T0);
        for (const g of [...other.goals.daily, ...other.goals.weekly]) {
          const def = all.find((d) => d.id === g.id)!;
          expect(g.progress, g.id).toBe(def.metric === 'matches' ? 1 : 0);
        }

        expect(await settleMatch(db, { matchId: 'm1', standings: ['a', 'bot1', 'bot2', 'b'], stats: { a: everything(5) } }, T0)).toEqual(first);
        expect(await meta('a', T0)).toEqual(after);
        await expectInvariant();
      });

      it('caps progress at the target and ignores broken stats', async () => {
        await signup('a', 'b');
        const goal = activeGoals(T0).daily[2]!;
        await playMatch('m1', T0, statsFor(goal, 400));
        expect(await goalIn('a', T0, goal.id)).toMatchObject({ progress: goal.target, done: true, claimed: false });

        const junk = { wheels: -3, cardsPlayed: 1.5, jokersPlayed: 'many', eightStops: null, roundsWon: Infinity, extra: 9 };
        expect((await startMatch(db, four('m2'))).ok).toBe(true);
        const res = await settleMatch(db, { matchId: 'm2', standings: ['bot1', 'bot2', 'b', 'a'], stats: { b: junk, zzz: everything(9) } }, T0);
        expect(res.ok).toBe(true);
        const m = await meta('b', T0);
        for (const g of [...m.goals.daily, ...m.goals.weekly]) expect(g.progress).toBeLessThanOrEqual(2);
        expect(await db.orm.select().from(goalProgress).where(eq(goalProgress.userId, 'zzz'))).toHaveLength(0);
      });

      it('pays a finished goal once and gives season points for it', async () => {
        await signup('a', 'b');
        const goal = activeGoals(T0).daily[2]!;
        expect(await claimGoal(db, 'a', goal.id, T0)).toEqual({ ok: false, error: 'notDone' });
        await playMatch('m1', T0, statsFor(goal, goal.target));
        const chips = await chipsOf('a');
        const points = (await meta('a', T0)).season.points;

        expect(await claimGoal(db, 'a', goal.id, T0 + 1000)).toEqual({ ok: true, chips: goal.reward, points: 20 });
        expect(await chipsOf('a')).toBe(chips + goal.reward);
        expect(await goalIn('a', T0, goal.id)).toMatchObject({ done: true, claimed: true });
        expect((await meta('a', T0)).season.points).toBe(points + 20);

        expect(await claimGoal(db, 'a', goal.id, T0 + 2000)).toEqual({ ok: false, error: 'claimed' });
        const twice = await Promise.all([claimGoal(db, 'a', goal.id, T0), claimGoal(db, 'a', goal.id, T0)]);
        expect(twice.every((r) => !r.ok)).toBe(true);
        expect(await chipsOf('a')).toBe(chips + goal.reward);
        expect((await ledgerRows('a')).filter((r) => r.reason === 'goal')).toMatchObject([{ delta: goal.reward, matchId: null }]);
        expect((await meta('a', T0)).season.points).toBe(points + 20);

        expect(await claimGoal(db, 'a', 'no-such-goal', T0)).toEqual({ ok: false, error: 'notFound' });
        // b has not finished it.
        expect(await claimGoal(db, 'b', goal.id, T0)).toEqual({ ok: false, error: 'notDone' });
        await expect(claimGoal(db, 'nobody', goal.id, T0)).rejects.toThrow(/unknown user/);
        await expectInvariant();
      });

      it('pays concurrent claims of one goal once', async () => {
        await signup('a', 'b');
        const goal = activeGoals(T0).weekly[2]!;
        await playMatch('m1', T0, statsFor(goal, goal.target));
        const chips = await chipsOf('a');
        const results = await Promise.all(Array.from({ length: 6 }, () => claimGoal(db, 'a', goal.id, T0)));
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(await chipsOf('a')).toBe(chips + goal.reward);
        expect((await meta('a', T0)).season.points).toBe(12 + 80);
        await expectInvariant();
      });

      it('starts daily goals afresh every UTC day and weekly goals every Monday', async () => {
        await signup('a', 'b');
        const active = activeGoals(T0);
        await playMatch('m1', T0, everything(1));
        const lateToday = Date.UTC(2026, 0, 1, 23, 59, 59);
        const tomorrow = Date.UTC(2026, 0, 2, 0, 0, 1);
        const monday = Date.UTC(2026, 0, 5, 0, 0, 1);
        expect((await meta('a', lateToday)).goals.daily.every((g) => g.progress === 1)).toBe(true);

        const next = await meta('a', tomorrow);
        expect(next.goals.daily.every((g) => g.progress === 0 && !g.done && !g.claimed)).toBe(true);
        expect(next.goals.dailyResetsAt).toBe(Date.UTC(2026, 0, 3));
        // Still the same week: weekly goals and their progress stay.
        expect(next.goals.weekly.map((g) => [g.id, g.progress])).toEqual(active.weekly.map((g) => [g.id, 1]));
        expect(next.goals.weeklyResetsAt).toBe(Date.UTC(2026, 0, 5));

        const week = await meta('a', monday);
        expect(week.goals.weekly.every((g) => g.progress === 0)).toBe(true);
        expect(week.goals.weeklyResetsAt).toBe(Date.UTC(2026, 0, 12));

        // A match on the next day counts for that day only.
        await playMatch('m2', tomorrow, everything(1));
        expect((await meta('a', tomorrow)).goals.daily.every((g) => g.progress === 1)).toBe(true);
        expect((await meta('a', tomorrow)).goals.weekly.every((g) => g.progress === 2 || g.target === 1)).toBe(true);
        expect((await meta('a', lateToday)).goals.daily.every((g) => g.progress === 1)).toBe(true);

        // A goal finished yesterday can no longer be claimed today, not even if it is active again.
        const done = active.daily.find((g) => g.target === 1);
        if (done) {
          const result = await claimGoal(db, 'a', done.id, monday + 30 * DAY);
          expect(result.ok).toBe(false);
        }
        // Old rows are kept.
        const periods = new Set((await db.orm.select().from(goalProgress).where(eq(goalProgress.userId, 'a'))).map((r) => r.period));
        expect(periods).toEqual(new Set(['d:2026-01-01', 'd:2026-01-02', 'w:2026-W01']));
      });

      it('does not move goals or the season for a refunded match', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1'));
        await refundMatch(db, 'm1');
        expect(await settleMatch(db, { matchId: 'm1', standings: ['a', 'bot1', 'bot2', 'b'], stats: { a: everything(3) } }, T0)).toEqual({ ok: false, error: 'refunded' });
        const m = await meta('a', T0);
        expect([...m.goals.daily, ...m.goals.weekly].every((g) => g.progress === 0)).toBe(true);
        expect(m.season.points).toBe(0);
      });
    });

    describe('solo matches', () => {
      const solo = (matchId: string, stats: MatchStats = everything(1), place = 1) => ({ matchId, player: 'a', place, rounds: 3, level: 'hard', stats });

      it('count for daily goals and the season only, once per match id', async () => {
        await signup('a');
        const before = await getAccount(db, 'a', T0);
        expect(await recordSoloMatch(db, solo('s1'), T0)).toEqual({ ok: true, counted: true });
        const after = await meta('a', T0);
        expect(after.goals.daily.every((g) => g.progress === 1)).toBe(true);
        expect(after.goals.weekly.every((g) => g.progress === 0)).toBe(true);
        expect(after.season.points).toBe(2);

        expect(await recordSoloMatch(db, solo('s1', everything(9)), T0 + 5000)).toEqual({ ok: true, counted: false });
        expect(await meta('a', T0)).toEqual(after);
        // No chips, no rating, no match counters, no ledger row.
        expect(await getAccount(db, 'a', T0)).toEqual(before);
        expect(await ledgerRows('a')).toHaveLength(1);
        expect(await db.orm.select().from(matches)).toHaveLength(0);
        await expectInvariant();
      });

      it('stop giving season points after the daily allowance, until the next day', async () => {
        await signup('a');
        for (let i = 0; i < SOLO_SEASON_MATCHES_PER_DAY + 3; i++) {
          expect((await recordSoloMatch(db, solo(`s${i}`, emptyStats(), 4), T0 + i)).ok).toBe(true);
        }
        expect((await meta('a', T0)).season.points).toBe(2 * SOLO_SEASON_MATCHES_PER_DAY);
        await recordSoloMatch(db, solo('next-day', emptyStats(), 4), T0 + DAY);
        expect((await meta('a', T0 + DAY)).season.points).toBe(2 * SOLO_SEASON_MATCHES_PER_DAY + 2);
      });

      it('reject unknown players and malformed reports without booking anything', async () => {
        await signup('a');
        expect(await recordSoloMatch(db, { ...solo('s1'), player: 'nobody' }, T0)).toEqual({ ok: false, error: 'unknownUser' });
        for (const bad of [{ place: 0 }, { place: 5 }, { place: 1.5 }, { rounds: 9 }, { matchId: '' }, { matchId: 'x'.repeat(65) }, { level: 7 }]) {
          expect(await recordSoloMatch(db, { ...solo('s1'), ...bad } as never, T0)).toEqual({ ok: false, error: 'badInput' });
        }
        expect((await meta('a', T0)).season.points).toBe(0);
      });
    });

    describe('season', () => {
      it('gives points per match by mode and place', async () => {
        await signup('a', 'b');
        await playMatch('m1', T0, undefined, 'ranked'); // a first of four, b last
        expect((await meta('a', T0)).season).toMatchObject({ id: '2026-01', points: 25, endsAt: Date.UTC(2026, 1, 1) });
        expect((await meta('b', T0)).season.points).toBe(10);
        await playMatch('m2', T0, undefined, 'friends');
        expect((await meta('a', T0)).season.points).toBe(25 + 12);
        expect((await meta('b', T0)).season.points).toBe(10 + 5);
      });

      it('hands out each reached step once', async () => {
        await signup('a');
        const start = await meta('a', T0);
        expect(start.season.steps).toHaveLength(10);
        expect(start.season.steps.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        expect(start.season.steps.every((s) => !s.claimed && !s.reachable)).toBe(true);
        expect(await claimSeasonStep(db, 'a', 1, T0)).toEqual({ ok: false, error: 'notReached' });
        expect(await claimSeasonStep(db, 'a', 0, T0)).toEqual({ ok: false, error: 'notFound' });
        expect(await claimSeasonStep(db, 'a', 11, T0)).toEqual({ ok: false, error: 'notFound' });

        await setPoints('a', '2026-01', SEASON_STEPS[5]!.threshold);
        const reached = await meta('a', T0);
        expect(reached.season.steps.map((s) => s.reachable)).toEqual([true, true, true, true, true, true, false, false, false, false]);

        expect(await claimSeasonStep(db, 'a', 1, T0)).toEqual({ ok: true, reward: { kind: 'chips', amount: 500 }, chips: 500 });
        expect(await claimSeasonStep(db, 'a', 1, T0)).toEqual({ ok: false, error: 'claimed' });
        expect(await chipsOf('a')).toBe(START_CHIPS + 500);
        expect((await ledgerRows('a')).filter((r) => r.reason === 'season')).toMatchObject([{ delta: 500 }]);

        // Step 6 is an item: it lands in the inventory, no chips move.
        expect(await claimSeasonStep(db, 'a', 6, T0)).toEqual({ ok: true, reward: { kind: 'item', id: 'table-2' }, chips: 0 });
        expect((await getInventory(db, 'a')).owned).toContain('table-2');
        expect(await chipsOf('a')).toBe(START_CHIPS + 500);
        expect(await claimSeasonStep(db, 'a', 7, T0)).toEqual({ ok: false, error: 'notReached' });
        const steps = (await meta('a', T0)).season.steps;
        expect(steps.map((s) => s.claimed)).toEqual([true, false, false, false, false, true, false, false, false, false]);

        const many = await Promise.all(Array.from({ length: 5 }, () => claimSeasonStep(db, 'a', 2, T0)));
        expect(many.filter((r) => r.ok)).toHaveLength(1);
        expect(await chipsOf('a')).toBe(START_CHIPS + 500 + 1000);
        await expectInvariant();
      });

      it('pays chips at step 4, where a portrait used to be', async () => {
        await signup('a');
        await setPoints('a', '2026-01', SEASON_STEPS[3]!.threshold);
        expect(await claimSeasonStep(db, 'a', 4, T0)).toEqual({ ok: true, reward: { kind: 'chips', amount: 2000 }, chips: 2000 });
        expect(await claimSeasonStep(db, 'a', 4, T0)).toEqual({ ok: false, error: 'claimed' });
        expect(await chipsOf('a')).toBe(START_CHIPS + 2000);
        expect((await db.orm.select().from(userItems).where(eq(userItems.userId, 'a')))).toEqual([]);
        await expectInvariant();
      });

      it('starts a new season every month and keeps the old one', async () => {
        await signup('a');
        await setPoints('a', '2026-01', 700);
        expect((await claimSeasonStep(db, 'a', 6, T0)).ok).toBe(true);
        const february = Date.UTC(2026, 1, 1, 0, 0, 1);
        const next = await meta('a', february);
        expect(next.season).toMatchObject({ id: '2026-02', points: 0, endsAt: Date.UTC(2026, 2, 1) });
        expect(next.season.steps.every((s) => !s.claimed && !s.reachable)).toBe(true);
        expect(await claimSeasonStep(db, 'a', 1, february)).toEqual({ ok: false, error: 'notReached' });
        // The item earned last season stays; earning it again pays chips instead.
        expect(next.inventory.owned).toContain('table-2');
        await setPoints('a', '2026-02', 700);
        expect(await claimSeasonStep(db, 'a', 6, february)).toEqual({
          ok: true,
          reward: { kind: 'item', id: 'table-2' },
          chips: SEASON_DUPLICATE_CHIPS,
        });
        expect(await chipsOf('a')).toBe(START_CHIPS + SEASON_DUPLICATE_CHIPS);
        expect((await meta('a', T0)).season).toMatchObject({ id: '2026-01', points: 700 });
        await expectInvariant();
      });
    });

    describe('cosmetics', () => {
      it('everybody owns and wears the defaults', async () => {
        await signup('a');
        const defaults = { cardBack: 'deck-back-1', cardFace: 'deck-face-1', avatar: 'avatar-1', table: 'table-1' };
        const free = ['deck-back-1', 'deck-face-1', 'avatar-1', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6', 'avatar-default', 'table-1'];
        expect(await getInventory(db, 'a')).toEqual({ owned: free, equipped: defaults });
        expect(await getInventory(db, 'nobody')).toEqual({ owned: free, equipped: defaults });
        expect(await getLook(db, 'a')).toEqual({ avatar: 'avatar-1', cardBack: 'deck-back-1', table: 'table-1' });
        const m = await meta('a', T0);
        expect(m.inventory.equipped).toEqual(defaults);
        expect(m.shop).toHaveLength(16);
        // Characters: all free, all owned, one worn.
        const characters = m.shop.filter((i) => i.kind === 'avatar');
        expect(characters).toHaveLength(7);
        expect(characters.every((i) => i.owned && i.price === 0 && !i.seasonOnly)).toBe(true);
        expect(characters.filter((i) => i.equipped).map((i) => i.id)).toEqual(['avatar-1']);
        expect(m.shop.find((i) => i.id === 'deck-back-1')).toEqual({ id: 'deck-back-1', kind: 'cardBack', name: 'Eye', price: 0, seasonOnly: false, owned: true, equipped: true });
        expect(m.shop.find((i) => i.id === 'deck-face-2')).toEqual({ id: 'deck-face-2', kind: 'cardFace', name: 'Woodcut', price: null, seasonOnly: true, owned: false, equipped: false });
        expect(m.shop.filter((i) => i.owned).map((i) => i.id)).toEqual(m.inventory.owned);
      });

      it('buys an item for its price, once', async () => {
        await signup('a');
        expect(await buyItem(db, 'a', 'deck-back-2', T0)).toEqual({ ok: true, price: 6000, chips: START_CHIPS - 6000 });
        expect(await chipsOf('a')).toBe(START_CHIPS - 6000);
        expect((await getInventory(db, 'a')).owned).toContain('deck-back-2');
        expect((await ledgerRows('a')).filter((r) => r.reason === 'shop')).toMatchObject([{ delta: -6000, matchId: null }]);

        expect(await buyItem(db, 'a', 'deck-back-2', T0)).toEqual({ ok: false, error: 'owned' });
        expect(await buyItem(db, 'a', 'deck-back-1', T0)).toEqual({ ok: false, error: 'owned' }); // default
        // Characters are nothing to buy: everybody has them.
        for (const id of ['avatar-1', 'avatar-2', 'avatar-4', 'avatar-6', 'avatar-default']) {
          expect(await buyItem(db, 'a', id, T0)).toEqual({ ok: false, error: 'owned' });
        }
        expect(await buyItem(db, 'a', 'hat-9', T0)).toEqual({ ok: false, error: 'notFound' });
        expect(await buyItem(db, 'a', 'table-2', T0)).toEqual({ ok: false, error: 'seasonOnly' });
        expect(await buyItem(db, 'a', 'deck-back-3', T0)).toEqual({ ok: false, error: 'tooPoor' }); // 12000 > 4000
        await expect(buyItem(db, 'nobody', 'deck-back-2', T0)).rejects.toThrow(/unknown user/);
        expect(await chipsOf('a')).toBe(START_CHIPS - 6000);
        expect((await ledgerRows('a')).filter((r) => r.reason === 'shop')).toHaveLength(1);
        await expectInvariant();
      });

      it('debits concurrent purchases of one item once and never overdraws', async () => {
        await signup('a');
        const same = await Promise.all(Array.from({ length: 5 }, () => buyItem(db, 'a', 'deck-back-2', T0)));
        expect(same.filter((r) => r.ok)).toHaveLength(1);
        expect(await chipsOf('a')).toBe(START_CHIPS - 6000);
        // 4000 left: neither of the dearer items fits, and nothing is taken.
        const two = await Promise.all([buyItem(db, 'a', 'deck-back-3', T0), buyItem(db, 'a', 'table-3', T0)]);
        expect(two).toEqual([{ ok: false, error: 'tooPoor' }, { ok: false, error: 'tooPoor' }]);
        expect(await chipsOf('a')).toBe(START_CHIPS - 6000);
        await expectInvariant();
      });

      it('equips only what is owned', async () => {
        await signup('a');
        expect(await equipItem(db, 'a', 'deck-back-2')).toEqual({ ok: false, error: 'notOwned' });
        expect(await equipItem(db, 'a', 'table-2')).toEqual({ ok: false, error: 'notOwned' });
        expect(await equipItem(db, 'a', 'hat-9')).toEqual({ ok: false, error: 'notFound' });
        await buyItem(db, 'a', 'deck-back-2', T0);
        const worn = await equipItem(db, 'a', 'avatar-2');
        expect(worn).toEqual({ ok: true, equipped: { cardBack: 'deck-back-1', cardFace: 'deck-face-1', avatar: 'avatar-2', table: 'table-1' } });
        await equipItem(db, 'a', 'deck-back-2');
        expect(await getLook(db, 'a')).toEqual({ avatar: 'avatar-2', cardBack: 'deck-back-2', table: 'table-1' });
        const m = await meta('a', T0);
        expect(m.shop.filter((i) => i.equipped).map((i) => i.id)).toEqual(['deck-back-2', 'deck-face-1', 'avatar-2', 'table-1']);
        // Back to the default, which needs no purchase.
        expect((await equipItem(db, 'a', 'avatar-1')).ok).toBe(true);
        expect((await getLook(db, 'a')).avatar).toBe('avatar-1');
        await expect(equipItem(db, 'nobody', 'avatar-1')).rejects.toThrow(/unknown user/);
        expect(await chipsOf('a')).toBe(START_CHIPS - 6000);
      });

      it('lets anybody be any character without a purchase', async () => {
        await signup('a');
        for (const id of ['avatar-default', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6', 'avatar-1']) {
          const worn = await equipItem(db, 'a', id);
          expect(worn).toMatchObject({ ok: true, equipped: { avatar: id } });
          expect((await getLook(db, 'a')).avatar).toBe(id);
        }
        // The faces of the computer players are not in the catalogue.
        expect(await equipItem(db, 'a', 'bot-raban')).toEqual({ ok: false, error: 'notFound' });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        expect(await ledgerRows('a')).toHaveLength(1); // the signup grant
        expect(await db.orm.select().from(userItems).where(eq(userItems.userId, 'a'))).toEqual([]);
        await expectInvariant();
      });

      it('leaves portraits bought or earned before they became free as they are', async () => {
        await signup('a');
        // What the old shop and season track left behind: 4000 chips spent on a portrait, one from the season, one worn.
        const at = new Date(T0);
        await db.orm.update(users).set({ chips: START_CHIPS - 4000 }).where(eq(users.id, 'a'));
        await db.orm.insert(ledger).values({ userId: 'a', delta: -4000, reason: 'shop', createdAt: at });
        await db.orm.insert(userItems).values([
          { userId: 'a', itemId: 'avatar-2', source: 'shop', createdAt: at },
          { userId: 'a', itemId: 'avatar-4', source: 'season', createdAt: at },
        ]);
        await db.orm.insert(userEquipped).values({ userId: 'a', kind: 'avatar', itemId: 'avatar-2' });

        // Still worn, still owned once, and the chips stay spent.
        expect((await getLook(db, 'a')).avatar).toBe('avatar-2');
        const m = await meta('a', T0);
        expect(m.chips).toBe(START_CHIPS - 4000);
        expect(m.inventory.owned.filter((id) => id === 'avatar-2' || id === 'avatar-4')).toEqual(['avatar-2', 'avatar-4']);
        expect(m.shop.filter((i) => i.kind === 'avatar' && i.equipped).map((i) => i.id)).toEqual(['avatar-2']);
        expect(await buyItem(db, 'a', 'avatar-2', T0)).toEqual({ ok: false, error: 'owned' });
        expect((await equipItem(db, 'a', 'avatar-6')).ok).toBe(true);
        expect((await equipItem(db, 'a', 'avatar-4')).ok).toBe(true);
        expect((await getLook(db, 'a')).avatar).toBe('avatar-4');
        expect(await chipsOf('a')).toBe(START_CHIPS - 4000);
        expect(await db.orm.select({ itemId: userItems.itemId }).from(userItems).where(eq(userItems.userId, 'a'))).toHaveLength(2);
        await expectInvariant();
      });
    });

    describe("Texas Hold'em", () => {
      const bots = (n: number) => Array.from({ length: n }, (_, i) => `bot-${i + 1}`);
      const holdem = (matchId: string, standings: string[], mode: 'ranked' | 'friends' | 'solo' = 'ranked') => ({
        matchId,
        tableId: 'HT',
        mode,
        standings,
        bots: standings.filter((id) => id.startsWith('bot-')),
        hands: 30,
      });

      it('moves the Hold\'em rating by place in ranked, scaled to the table and never the Tycoon rating', async () => {
        for (const id of ['a', 'b', 'c']) await signup(id);
        // Three humans and three computer players: +30 +18 +6 -6 -18 -30 by place.
        const result = await settleHoldemMatch(db, holdem('h1', ['a', 'bot-1', 'b', 'bot-2', 'bot-3', 'c']), T0);
        expect(result).toEqual({
          ok: true,
          counted: true,
          rating: {
            a: { before: START_RATING, after: START_RATING + 30 },
            b: { before: START_RATING, after: START_RATING + 6 },
            c: { before: START_RATING, after: START_RATING - 30 },
          },
        });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ holdemRating: 1030, holdemPlayed: 1, holdemWon: 1, rating: START_RATING, matchesPlayed: 0, matchesWon: 0, chips: START_CHIPS });
        expect(await getAccount(db, 'c', T0)).toMatchObject({ holdemRating: 970, holdemPlayed: 1, holdemWon: 0, rating: START_RATING, matchesPlayed: 0 });
        expect(await db.orm.select().from(matches)).toHaveLength(0);
        expect(await ledgerRows('a')).toHaveLength(1);
        expect((await holdemLeaderboard(db)).map((u) => u.id)).toEqual(['a', 'b', 'c']);
        // Somebody who never played Hold'em is not on its board, whatever the start rating.
        await signup('z');
        expect((await holdemLeaderboard(db)).map((u) => u.id)).toEqual(['a', 'b', 'c']);
        // The Tycoon ranking does not move.
        expect((await leaderboard(db)).every((u) => u.rating === START_RATING)).toBe(true);
        await expectInvariant();
      });

      it('books a match once: a repeat answers with the stored rating changes', async () => {
        await signup('a');
        await signup('b');
        const first = await settleHoldemMatch(db, holdem('h1', ['a', 'b']), T0);
        expect(first).toMatchObject({ ok: true, counted: true, rating: { a: { after: 1030 }, b: { after: 970 } } });
        const again = await settleHoldemMatch(db, holdem('h1', ['b', 'a']), T0 + 1000);
        expect(again).toEqual({ ok: true, counted: false, rating: (first as { rating: unknown }).rating });
        const both = await Promise.all([settleHoldemMatch(db, holdem('h2', ['b', 'a']), T0), settleHoldemMatch(db, holdem('h2', ['b', 'a']), T0)]);
        expect(both.filter((r) => r.ok && r.counted)).toHaveLength(1);
        expect(await getAccount(db, 'a', T0)).toMatchObject({ holdemRating: 1000, holdemPlayed: 2, holdemWon: 1 });
        expect(await getAccount(db, 'b', T0)).toMatchObject({ holdemRating: 1000, holdemPlayed: 2, holdemWon: 1 });
        expect(await db.orm.select().from(holdemMatches)).toHaveLength(2);
      });

      it('halves the change for a single human among computer players and stops at 0', async () => {
        await signup('a');
        expect(await settleHoldemMatch(db, holdem('h1', ['a', ...bots(5)]), T0)).toMatchObject({ rating: { a: { before: 1000, after: 1015 } } });
        expect(await settleHoldemMatch(db, holdem('h2', [...bots(7), 'a']), T0)).toMatchObject({ rating: { a: { before: 1015, after: 1000 } } });
        // The middle of seven seats neither wins nor loses.
        expect(await settleHoldemMatch(db, holdem('h3', ['bot-1', 'bot-2', 'bot-3', 'a', 'bot-4', 'bot-5', 'bot-6']), T0)).toMatchObject({ rating: { a: { before: 1000, after: 1000 } } });
        await db.orm.update(users).set({ holdemRating: 4 }).where(eq(users.id, 'a'));
        expect(await settleHoldemMatch(db, holdem('h4', ['bot-1', 'a']), T0)).toMatchObject({ rating: { a: { before: 4, after: 0 } } });
        expect((await getAccount(db, 'a', T0))!.holdemPlayed).toBe(4);
      });

      it('counts friends matches without rating and records solo matches without anything else', async () => {
        await signup('a');
        await signup('b');
        const before = await getAccount(db, 'a', T0);
        expect(await settleHoldemMatch(db, holdem('s1', ['a', ...bots(3)], 'solo'), T0)).toEqual({ ok: true, counted: true, rating: null });
        expect(await getAccount(db, 'a', T0)).toEqual(before);
        expect((await meta('a', T0)).season.points).toBe(0);

        expect(await settleHoldemMatch(db, holdem('f1', ['b', 'bot-1', 'a'], 'friends'), T0)).toEqual({ ok: true, counted: true, rating: null });
        expect(await settleHoldemMatch(db, holdem('f1', ['b', 'bot-1', 'a'], 'friends'), T0)).toEqual({ ok: true, counted: false, rating: null });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ holdemRating: 1000, holdemPlayed: 1, holdemWon: 0 });
        expect(await getAccount(db, 'b', T0)).toMatchObject({ holdemRating: 1000, holdemPlayed: 1, holdemWon: 1 });
        // Season points as at a table of four, friends at half: first 12, last 5. Goals are Tycoon's and stay.
        expect((await meta('b', T0)).season.points).toBe(12);
        const a = await meta('a', T0);
        expect(a.season.points).toBe(5);
        expect([...a.goals.daily, ...a.goals.weekly].every((g) => g.progress === 0)).toBe(true);
        expect(await db.orm.select({ id: holdemMatches.id, mode: holdemMatches.mode }).from(holdemMatches).orderBy(holdemMatches.id)).toEqual([
          { id: 'f1', mode: 'friends' },
          { id: 's1', mode: 'solo' },
        ]);
      });

      it('gives ranked season points on the scale of a table of four', async () => {
        expect([1, 2, 3, 4, 5, 6, 7, 8].map((place) => holdemSeasonPoints('ranked', place, 8))).toEqual([25, 25, 20, 20, 15, 15, 10, 10]);
        expect([1, 2].map((place) => holdemSeasonPoints('ranked', place, 2))).toEqual([25, 10]);
        expect(holdemSeasonPoints('solo', 1, 6)).toBe(0);
        expect(holdemSeasonPoints('ranked', 9, 8)).toBe(0);
        await signup('a');
        await settleHoldemMatch(db, holdem('h1', ['a', ...bots(5)]), T0);
        expect((await meta('a', T0)).season.points).toBe(25);
      });

      it('refuses malformed matches and skips players without an account', async () => {
        await signup('a');
        const bad = [
          holdem('x', ['a']),
          holdem('x', ['a', 'a']),
          holdem('x', ['a', ...bots(8)]),
          { ...holdem('x', ['a', 'bot-1']), bots: ['bot-9'] },
          { ...holdem('x', ['a', 'bot-1']), mode: 'cash' as never },
          { ...holdem('x', ['a', 'bot-1']), matchId: '' },
        ];
        for (const input of bad) expect(await settleHoldemMatch(db, input, T0)).toEqual({ ok: false, error: 'badMatch' });
        expect(await db.orm.select().from(holdemMatches)).toHaveLength(0);
        // A stranger in the standings is not booked; with one known human the change is still that of two humans.
        expect(await settleHoldemMatch(db, holdem('h1', ['a', 'ghost']), T0)).toEqual({ ok: true, counted: true, rating: { a: { before: 1000, after: 1030 } } });
      });
    });

    describe('migrate', () => {
      it('can be called repeatedly and concurrently', async () => {
        await signup('a');
        await migrate(db);
        await Promise.all([migrate(db), migrate(db), migrate(db)]);
        expect(await chipsOf('a')).toBe(START_CHIPS);
      });
    });
  });
}
