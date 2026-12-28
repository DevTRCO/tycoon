import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DAILY_BONUS,
  DAILY_BONUS_INTERVAL_MS,
  REFILL_AMOUNT,
  START_CHIPS,
  claimDailyBonus,
  ensureUser,
  getAccount,
  leaderboard,
  migrate,
  refillIfBroke,
  refundMatch,
  settleMatch,
  startMatch,
} from '../src/index';
import type { Db } from '../src/index';
import { ledger, matches, users } from '../src/schema';

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

/** Empties all data tables (keeps the schema) so one database can serve many tests. */
export async function resetData(db: Db): Promise<void> {
  await db.orm.execute(sql`truncate table ledger, matches, users restart identity cascade`);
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
    const four = (matchId: string, ante = 100) => ({
      matchId,
      tableId: 't1',
      ante,
      players: [
        { id: 'a', bot: false },
        { id: 'b', bot: false },
        { id: 'bot1', bot: true },
        { id: 'bot2', bot: true },
      ],
    });

    describe('accounts', () => {
      it('signs a user up exactly once with START_CHIPS', async () => {
        const first = await ensureUser(db, { id: 'a', name: 'Alice' }, T0);
        expect(first).toEqual({
          id: 'a',
          name: 'Alice',
          chips: START_CHIPS,
          matchesPlayed: 0,
          matchesWon: 0,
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
        await expect(refillIfBroke(db, 'nobody')).rejects.toThrow(/unknown user/);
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

    describe('refill', () => {
      it('tops a broke user up to REFILL_AMOUNT', async () => {
        await signup('a');
        await setChips('a', 40);
        const res = await refillIfBroke(db, 'a', T0);
        expect(res.granted).toBe(true);
        expect(res.account.chips).toBe(REFILL_AMOUNT);
        const rows = await ledgerRows('a');
        expect(rows.at(-1)).toMatchObject({ delta: REFILL_AMOUNT - 40, reason: 'refill' });
        // No longer broke: second call is a no-op.
        expect((await refillIfBroke(db, 'a', T0)).granted).toBe(false);
        expect(await chipsOf('a')).toBe(REFILL_AMOUNT);
        await expectInvariant();
      });

      it('does nothing at or above the threshold', async () => {
        await signup('a');
        await setChips('a', 100);
        const res = await refillIfBroke(db, 'a', T0);
        expect(res.granted).toBe(false);
        expect(res.account.chips).toBe(100);
      });

      it('grants once for concurrent calls', async () => {
        await signup('a');
        await setChips('a', 0);
        const results = await Promise.all(Array.from({ length: 5 }, () => refillIfBroke(db, 'a', T0)));
        expect(results.filter((r) => r.granted)).toHaveLength(1);
        expect(await chipsOf('a')).toBe(REFILL_AMOUNT);
        await expectInvariant();
      });

      it('does not refill while the user sits in a started match, but does afterwards', async () => {
        await signup('a', 'b');
        await setChips('a', 100);
        expect(await startMatch(db, four('m1'))).toEqual({ ok: true });
        expect(await chipsOf('a')).toBe(0);
        expect((await refillIfBroke(db, 'a', T0)).granted).toBe(false);
        expect(await chipsOf('a')).toBe(0);

        // a finishes last: still 0 chips, match over -> refill allowed.
        expect((await settleMatch(db, { matchId: 'm1', standings: ['b', 'bot1', 'bot2', 'a'] })).ok).toBe(true);
        const res = await refillIfBroke(db, 'a', T0);
        expect(res.granted).toBe(true);
        expect(res.account.chips).toBe(REFILL_AMOUNT);
        await expectInvariant();
      });
    });

    describe('startMatch', () => {
      it('debits the ante from every human and records the match', async () => {
        await signup('a', 'b');
        expect(await startMatch(db, four('m1', 1_000))).toEqual({ ok: true });
        expect(await chipsOf('a')).toBe(START_CHIPS - 1_000);
        expect(await chipsOf('b')).toBe(START_CHIPS - 1_000);
        expect((await ledgerRows('a')).at(-1)).toMatchObject({ delta: -1_000, reason: 'ante', matchId: 'm1' });
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m).toMatchObject({ tableId: 't1', ante: 1_000, status: 'started', standings: null });
        expect(m!.players).toEqual(four('m1').players);
        expect(await getAccount(db, 'bot1')).toBeNull();
        await expectInvariant();
      });

      it('debits nobody when someone is broke and lists them', async () => {
        await signup('a', 'b', 'c');
        await setChips('b', 999);
        const res = await startMatch(db, {
          matchId: 'm1',
          tableId: 't1',
          ante: 1_000,
          players: [
            { id: 'a', bot: false },
            { id: 'b', bot: false },
            { id: 'c', bot: false },
            { id: 'ghost', bot: false }, // no account at all
          ],
        });
        expect(res).toEqual({ ok: false, broke: ['b', 'ghost'] });
        expect(await chipsOf('a')).toBe(START_CHIPS);
        expect(await chipsOf('b')).toBe(999);
        expect(await chipsOf('c')).toBe(START_CHIPS);
        expect(await db.orm.select().from(matches)).toHaveLength(0);
        // The same match id can be started once everybody can pay.
        await setChips('b', 1_000);
        await ensureUser(db, { id: 'ghost', name: 'Ghost' }, T0);
        expect((await startMatch(db, { ...four('m1', 1_000), players: [
          { id: 'a', bot: false },
          { id: 'b', bot: false },
          { id: 'c', bot: false },
          { id: 'ghost', bot: false },
        ] })).ok).toBe(true);
        expect(await chipsOf('b')).toBe(0);
        await expectInvariant();
      });

      it('is idempotent by matchId, sequentially and concurrently', async () => {
        await signup('a', 'b');
        await setChips('a', 100); // exactly one ante: a repeat must not report "broke"
        const results = await Promise.all(Array.from({ length: 5 }, () => startMatch(db, four('m1'))));
        for (const r of results) expect(r).toEqual({ ok: true });
        expect(await startMatch(db, four('m1'))).toEqual({ ok: true });
        expect(await chipsOf('a')).toBe(0);
        expect(await chipsOf('b')).toBe(START_CHIPS - 100);
        expect((await ledgerRows('a')).filter((r) => r.reason === 'ante')).toHaveLength(1);
        await expectInvariant();
      });

      it('keeps balances consistent for concurrent different matches sharing players', async () => {
        await signup('a', 'b');
        await setChips('a', 300);
        const results = await Promise.all(
          Array.from({ length: 6 }, (_, i) => {
            const input = four(`m${i}`);
            // alternate the player order to provoke lock-order problems
            return startMatch(db, i % 2 ? { ...input, players: [...input.players].reverse() } : input);
          }),
        );
        expect(results.filter((r) => r.ok)).toHaveLength(3);
        for (const r of results) if (!r.ok) expect(r.broke).toEqual(['a']);
        expect(await chipsOf('a')).toBe(0);
        expect(await chipsOf('b')).toBe(START_CHIPS - 300);
        await expectInvariant();
      });

      it('throws on invalid input', async () => {
        await signup('a', 'b');
        const base = four('m1');
        await expect(startMatch(db, { ...base, ante: 50 })).rejects.toThrow(RangeError);
        await expect(startMatch(db, { ...base, ante: 150 })).rejects.toThrow(RangeError);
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
        expect(await chipsOf('a')).toBe(START_CHIPS);
      });
    });

    describe('settleMatch', () => {
      it('pays 55/30/15/0 with bots present and counts stats', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1', 1_000));
        // pot 4000 -> 2200 / 1200 / 600 / 0
        const res = await settleMatch(db, { matchId: 'm1', standings: ['a', 'bot1', 'b', 'bot2'] });
        expect(res).toEqual({ ok: true, net: { a: 1_200, b: -400 } });
        expect(await getAccount(db, 'a', T0)).toMatchObject({
          chips: START_CHIPS + 1_200,
          matchesPlayed: 1,
          matchesWon: 1,
        });
        expect(await getAccount(db, 'b', T0)).toMatchObject({
          chips: START_CHIPS - 400,
          matchesPlayed: 1,
          matchesWon: 0,
        });
        expect((await ledgerRows('a')).at(-1)).toMatchObject({ delta: 2_200, reason: 'payout', matchId: 'm1' });
        expect((await ledgerRows('b')).at(-1)).toMatchObject({ delta: 600, reason: 'payout', matchId: 'm1' });
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m).toMatchObject({ status: 'settled', standings: ['a', 'bot1', 'b', 'bot2'] });
        expect(m!.settledAt).toBeInstanceOf(Date);
        await expectInvariant();
      });

      it('does not count a win when a bot wins, and books the last place as 0', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1'));
        const res = await settleMatch(db, { matchId: 'm1', standings: ['bot1', 'a', 'bot2', 'b'] });
        expect(res).toEqual({ ok: true, net: { a: 20, b: -100 } });
        expect(await getAccount(db, 'a', T0)).toMatchObject({ chips: START_CHIPS + 20, matchesWon: 0 });
        expect(await getAccount(db, 'b', T0)).toMatchObject({ chips: START_CHIPS - 100, matchesPlayed: 1 });
        await expectInvariant();
      });

      it('is zero-sum among humans without bots (3 and 5 players)', async () => {
        await signup('a', 'b', 'c', 'd', 'e');
        const three = ['a', 'b', 'c'].map((id) => ({ id, bot: false }));
        await startMatch(db, { matchId: 'm3', tableId: 't', ante: 100, players: three });
        expect(await settleMatch(db, { matchId: 'm3', standings: ['c', 'a', 'b'] })).toEqual({
          ok: true,
          net: { c: 95, a: 5, b: -100 },
        });
        const five = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, bot: false }));
        await startMatch(db, { matchId: 'm5', tableId: 't', ante: 1_000, players: five });
        const res = await settleMatch(db, { matchId: 'm5', standings: ['e', 'd', 'c', 'b', 'a'] });
        expect(res).toEqual({ ok: true, net: { e: 1_500, d: 350, c: -250, b: -600, a: -1_000 } });
        const total = (await leaderboard(db, 10)).reduce((sum, u) => sum + u.chips, 0);
        expect(total).toBe(5 * START_CHIPS);
        await expectInvariant();
      });

      it('is idempotent, sequentially and concurrently', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1', 1_000));
        const input = { matchId: 'm1', standings: ['a', 'bot1', 'b', 'bot2'] };
        const results = await Promise.all(Array.from({ length: 5 }, () => settleMatch(db, input)));
        for (const r of results) expect(r).toEqual({ ok: true, net: { a: 1_200, b: -400 } });
        // A repeat with different standings still reports the first settlement.
        expect(await settleMatch(db, { matchId: 'm1', standings: ['b', 'a', 'bot1', 'bot2'] })).toEqual({
          ok: true,
          net: { a: 1_200, b: -400 },
        });
        expect(await getAccount(db, 'a', T0)).toMatchObject({
          chips: START_CHIPS + 1_200,
          matchesPlayed: 1,
          matchesWon: 1,
        });
        expect((await ledgerRows('a')).filter((r) => r.reason === 'payout')).toHaveLength(1);
        await expectInvariant();
      });

      it('rejects unknown matches and wrong standings without booking', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1'));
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
          expect(await settleMatch(db, { matchId: 'm1', standings })).toEqual({ ok: false, error: 'badStandings' });
        }
        expect(await chipsOf('a')).toBe(START_CHIPS - 100);
        const [m] = await db.orm.select().from(matches).where(eq(matches.id, 'm1'));
        expect(m!.status).toBe('started');
        // Still settleable with correct standings.
        expect((await settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] })).ok).toBe(true);
      });
    });

    describe('refundMatch', () => {
      it('returns the ante once and blocks later settlement', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1', 1_000));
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
        await startMatch(db, four('m1'));
        await settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] });
        const before = await chipsOf('a');
        expect(await refundMatch(db, 'm1')).toEqual({ ok: false });
        expect(await refundMatch(db, 'nope')).toEqual({ ok: false });
        expect(await chipsOf('a')).toBe(before);
        await expectInvariant();
      });

      it('settle and refund racing each other book exactly one of them', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1', 1_000));
        const [settled, refunded] = await Promise.all([
          settleMatch(db, { matchId: 'm1', standings: ['a', 'b', 'bot1', 'bot2'] }),
          refundMatch(db, 'm1'),
        ]);
        expect(settled.ok).not.toBe(refunded.ok);
        const rows = [...(await ledgerRows('a')), ...(await ledgerRows('b'))];
        expect(rows.filter((r) => r.reason === 'payout' || r.reason === 'refund')).toHaveLength(2);
        await expectInvariant();
      });
    });

    describe('invariants', () => {
      it('chips == sum(ledger) after a mixed sequence', async () => {
        await signup('a', 'b', 'c');
        await claimDailyBonus(db, 'a', T0);
        await claimDailyBonus(db, 'a', T0 + 5);
        const table = (matchId: string, ante: number) => ({
          matchId,
          tableId: 't',
          ante,
          players: [
            { id: 'a', bot: false },
            { id: 'b', bot: false },
            { id: 'c', bot: false },
            { id: 'bot', bot: true },
          ],
        });
        expect((await startMatch(db, table('m1', 10_000))).ok).toBe(true);
        await startMatch(db, table('m1', 10_000));
        await settleMatch(db, { matchId: 'm1', standings: ['bot', 'a', 'b', 'c'] });
        await settleMatch(db, { matchId: 'm1', standings: ['bot', 'a', 'b', 'c'] });
        // c lost everything
        expect(await chipsOf('c')).toBe(0);
        expect(await startMatch(db, table('m2', 100))).toEqual({ ok: false, broke: ['c'] });
        expect((await refillIfBroke(db, 'c', T0)).granted).toBe(true);
        expect((await refillIfBroke(db, 'c', T0)).granted).toBe(false);
        expect((await startMatch(db, table('m2', 1_000))).ok).toBe(true);
        await refundMatch(db, 'm2');
        await refundMatch(db, 'm2');
        expect((await startMatch(db, table('m3', 100))).ok).toBe(true);
        await settleMatch(db, { matchId: 'm3', standings: ['c', 'b', 'a', 'bot'] });
        await claimDailyBonus(db, 'b', T0 + DAILY_BONUS_INTERVAL_MS);
        await ensureUser(db, { id: 'a', name: 'Renamed' }, T0);

        expect(await chipsOf('a')).toBe(START_CHIPS + DAILY_BONUS + 2_000 - 40);
        expect(await chipsOf('b')).toBe(START_CHIPS + DAILY_BONUS - 4_000 + 20);
        expect(await chipsOf('c')).toBe(REFILL_AMOUNT + 120);
        await expectInvariant();
      });

      it('never lets chips go negative', async () => {
        await signup('a', 'b');
        await setChips('a', 50);
        expect(await startMatch(db, four('m1'))).toEqual({ ok: false, broke: ['a'] });
        expect(await chipsOf('a')).toBe(50);
        // The database itself refuses as well.
        await expect(db.orm.update(users).set({ chips: -1 }).where(eq(users.id, 'a'))).rejects.toThrow();
        await expect(
          db.orm.update(users).set({ chips: sql`${users.chips} - 51` }).where(eq(users.id, 'a')),
        ).rejects.toThrow();
        expect(await chipsOf('a')).toBe(50);
      });

      it('the unique ledger index refuses double bookings of a match', async () => {
        await signup('a', 'b');
        await startMatch(db, four('m1'));
        await expect(
          db.orm.insert(ledger).values({ userId: 'a', delta: -100, reason: 'ante', matchId: 'm1' }),
        ).rejects.toThrow();
        await expect(db.orm.insert(ledger).values({ userId: 'a', delta: 1, reason: 'signup' })).rejects.toThrow();
      });
    });

    describe('leaderboard', () => {
      it('orders by chips, then wins, then age, and honours the limit', async () => {
        await ensureUser(db, { id: 'old', name: 'Old' }, T0);
        await ensureUser(db, { id: 'new', name: 'New' }, T0 + 1000);
        await ensureUser(db, { id: 'rich', name: 'Rich' }, T0 + 2000);
        await ensureUser(db, { id: 'poor', name: 'Poor' }, T0 + 3000);
        await claimDailyBonus(db, 'rich', T0);
        await setChips('poor', 10);

        const board = await leaderboard(db);
        expect(board.map((u) => u.id)).toEqual(['rich', 'old', 'new', 'poor']);
        expect(board[0]).toEqual({
          id: 'rich',
          name: 'Rich',
          chips: START_CHIPS + DAILY_BONUS,
          matchesPlayed: 0,
          matchesWon: 0,
        });
        expect((await leaderboard(db, 2)).map((u) => u.id)).toEqual(['rich', 'old']);
        expect(await leaderboard(db, 0)).toHaveLength(1);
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
