import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { payout, ratingDeltas } from '@tycoon/engine';
import type { Db, Tx } from './db';
import { applyMatchProgress } from './meta';
import { ledger, matches, users } from './schema';
import { MATCH_MODES } from './schema';
import type { MatchMode, MatchPlayer, RatingChange } from './schema';

export const START_CHIPS = 10_000;
export const DAILY_BONUS = 2_000;
export const DAILY_BONUS_INTERVAL_MS = 20 * 60 * 60 * 1000;
/** Below the smallest ante. */
export const REFILL_THRESHOLD = 100;
export const REFILL_AMOUNT = 1_000;
export const STAKES = [100, 1_000, 10_000] as const;
/** Must match the column default in the schema. */
export const START_RATING = 1000;

const MAX_NAME_LENGTH = 64;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 5;

export interface Account {
  id: string;
  name: string;
  chips: number;
  matchesPlayed: number;
  matchesWon: number;
  rating: number;
  /** Epoch ms at which the daily bonus becomes available; null = available now. */
  nextBonusAt: number | null;
}

export interface LeaderboardEntry {
  id: string;
  name: string;
  chips: number;
  matchesPlayed: number;
  matchesWon: number;
  rating: number;
}

export type StartMatchResult = { ok: true } | { ok: false; broke: string[] };
export type SettleMatchResult =
  | {
      ok: true;
      net: Record<string, number>;
      /** Rating before and after per human for ranked matches, null otherwise. */
      rating: Record<string, RatingChange> | null;
    }
  | { ok: false; error: 'unknownMatch' | 'refunded' | 'badStandings' };

// ---------------------------------------------------------------------------
// helpers

function assertId(value: unknown, what: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`@tycoon/db: ${what} must be a non-empty string`);
  }
}

function assertNow(now: number): void {
  if (!Number.isFinite(now)) throw new TypeError('@tycoon/db: now must be a finite epoch-ms number');
}

type UserRow = typeof users.$inferSelect;

function toAccount(row: UserRow, now: number): Account {
  const next = row.lastBonusAt ? row.lastBonusAt.getTime() + DAILY_BONUS_INTERVAL_MS : null;
  return {
    id: row.id,
    name: row.name,
    chips: row.chips,
    matchesPlayed: row.matchesPlayed,
    matchesWon: row.matchesWon,
    rating: row.rating,
    nextBonusAt: next !== null && next > now ? next : null,
  };
}

async function requireUser(tx: Tx, id: string): Promise<UserRow> {
  const [row] = await tx.select().from(users).where(eq(users.id, id));
  if (!row) throw new Error(`@tycoon/db: unknown user ${JSON.stringify(id)}`);
  return row;
}

function humanIds(players: MatchPlayer[]): string[] {
  // Sorted: rows are always locked/updated in the same order, so concurrent
  // match transactions sharing players cannot deadlock.
  return players
    .filter((p) => !p.bot)
    .map((p) => p.id)
    .sort();
}

// ---------------------------------------------------------------------------
// accounts

/**
 * Creates the user with START_CHIPS (+ 'signup' ledger row) if missing and updates
 * the name if it changed. Idempotent under concurrent calls. Names are trimmed and
 * cut to 64 characters.
 */
export async function ensureUser(
  db: Db,
  user: { id: string; name: string },
  now: number = Date.now(),
): Promise<Account> {
  assertId(user?.id, 'user.id');
  if (typeof user.name !== 'string') throw new TypeError('@tycoon/db: user.name must be a string');
  const name = user.name.trim().slice(0, MAX_NAME_LENGTH);
  if (name.length === 0) throw new TypeError('@tycoon/db: user.name must not be empty');
  assertNow(now);
  const at = new Date(now);

  return db.orm.transaction(async (tx) => {
    // A concurrent insert of the same id blocks here until the other transaction
    // commits and then does nothing, so the signup grant is booked exactly once.
    const inserted = await tx
      .insert(users)
      .values({ id: user.id, name, chips: START_CHIPS, createdAt: at })
      .onConflictDoNothing({ target: users.id })
      .returning();
    if (inserted[0]) {
      await tx.insert(ledger).values({ userId: user.id, delta: START_CHIPS, reason: 'signup', createdAt: at });
      return toAccount(inserted[0], now);
    }
    const existing = await requireUser(tx, user.id);
    if (existing.name === name) return toAccount(existing, now);
    const [renamed] = await tx.update(users).set({ name }).where(eq(users.id, user.id)).returning();
    return toAccount(renamed ?? existing, now);
  });
}

export async function getAccount(db: Db, id: string, now: number = Date.now()): Promise<Account | null> {
  assertId(id, 'id');
  assertNow(now);
  const [row] = await db.orm.select().from(users).where(eq(users.id, id));
  return row ? toAccount(row, now) : null;
}

/**
 * Grants DAILY_BONUS at most once per DAILY_BONUS_INTERVAL_MS. Atomic: the grant
 * is a single conditional UPDATE, so two concurrent calls grant once.
 * Throws if the user does not exist.
 */
export async function claimDailyBonus(
  db: Db,
  id: string,
  now: number = Date.now(),
): Promise<{ granted: boolean; account: Account }> {
  assertId(id, 'id');
  assertNow(now);
  const at = new Date(now);
  const due = new Date(now - DAILY_BONUS_INTERVAL_MS);

  return db.orm.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ chips: sql`${users.chips} + ${DAILY_BONUS}`, lastBonusAt: at })
      .where(and(eq(users.id, id), or(isNull(users.lastBonusAt), lte(users.lastBonusAt, due))))
      .returning();
    if (!updated) return { granted: false, account: toAccount(await requireUser(tx, id), now) };
    await tx.insert(ledger).values({ userId: id, delta: DAILY_BONUS, reason: 'daily_bonus', createdAt: at });
    return { granted: true, account: toAccount(updated, now) };
  });
}

/**
 * If chips < REFILL_THRESHOLD and the user is not in a 'started' match, tops the
 * balance up TO REFILL_AMOUNT ('refill' ledger row). Otherwise a no-op.
 * Throws if the user does not exist.
 */
export async function refillIfBroke(
  db: Db,
  id: string,
  now: number = Date.now(),
): Promise<{ granted: boolean; account: Account }> {
  assertId(id, 'id');
  assertNow(now);

  return db.orm.transaction(async (tx) => {
    // Lock the user row first: a concurrent startMatch/settle/refund touching this
    // user has either committed (and is visible to the statements below) or waits.
    const [row] = await tx.select().from(users).where(eq(users.id, id)).for('update');
    if (!row) throw new Error(`@tycoon/db: unknown user ${JSON.stringify(id)}`);
    if (row.chips >= REFILL_THRESHOLD) return { granted: false, account: toAccount(row, now) };

    const [open] = await tx
      .select({ id: matches.id })
      .from(matches)
      .where(
        and(
          eq(matches.status, 'started'),
          sql`${matches.players} @> ${JSON.stringify([{ id, bot: false }])}::jsonb`,
        ),
      )
      .limit(1);
    if (open) return { granted: false, account: toAccount(row, now) };

    const delta = REFILL_AMOUNT - row.chips;
    const [updated] = await tx.update(users).set({ chips: REFILL_AMOUNT }).where(eq(users.id, id)).returning();
    await tx.insert(ledger).values({ userId: id, delta, reason: 'refill', createdAt: new Date(now) });
    return { granted: true, account: toAccount(updated ?? row, now) };
  });
}

// ---------------------------------------------------------------------------
// matches

function assertStartInput(input: {
  matchId: string;
  tableId: string;
  ante: number;
  players: { id: string; bot: boolean }[];
  mode?: MatchMode;
}): MatchPlayer[] {
  if (!input || typeof input !== 'object') throw new TypeError('@tycoon/db: startMatch input missing');
  assertId(input.matchId, 'matchId');
  assertId(input.tableId, 'tableId');
  if (!(STAKES as readonly number[]).includes(input.ante)) {
    throw new RangeError(`@tycoon/db: ante must be one of ${STAKES.join(', ')}`);
  }
  if (input.mode !== undefined && !(MATCH_MODES as readonly unknown[]).includes(input.mode)) {
    throw new RangeError(`@tycoon/db: mode must be one of ${MATCH_MODES.join(', ')}`);
  }
  if (!Array.isArray(input.players) || input.players.length < MIN_PLAYERS || input.players.length > MAX_PLAYERS) {
    throw new RangeError(`@tycoon/db: a match needs ${MIN_PLAYERS}-${MAX_PLAYERS} players`);
  }
  const players = input.players.map((p) => {
    assertId(p?.id, 'player id');
    if (typeof p.bot !== 'boolean') throw new TypeError('@tycoon/db: player.bot must be a boolean');
    return { id: p.id, bot: p.bot };
  });
  if (new Set(players.map((p) => p.id)).size !== players.length) {
    throw new RangeError('@tycoon/db: player ids must be unique');
  }
  return players;
}

/**
 * Debits `ante` from every human atomically. If any human has fewer chips than the
 * ante (or no account), nobody is debited and the list of those ids is returned.
 * Idempotent by matchId: a repeat call returns ok without debiting again.
 * `mode` decides whether settling the match moves ratings; it defaults to 'ranked'.
 */
export async function startMatch(
  db: Db,
  input: {
    matchId: string;
    tableId: string;
    ante: number;
    players: { id: string; bot: boolean }[];
    mode?: MatchMode;
  },
): Promise<StartMatchResult> {
  const players = assertStartInput(input);
  const { matchId, tableId, ante } = input;
  const mode: MatchMode = input.mode ?? 'ranked';
  const humans = humanIds(players);

  return db.orm.transaction(async (tx): Promise<StartMatchResult> => {
    // 1. Lock all human accounts (sorted). Duplicate submissions of the same match
    //    share these rows, so they run strictly one after the other from here on.
    const locked =
      humans.length > 0
        ? await tx
            .select({ id: users.id, chips: users.chips })
            .from(users)
            .where(inArray(users.id, humans))
            .orderBy(asc(users.id))
            .for('update')
        : [];

    // 2. Already booked? Must be checked before the balances: after the first
    //    debit a player may legitimately hold less than the ante.
    const [existing] = await tx.select({ id: matches.id }).from(matches).where(eq(matches.id, matchId));
    if (existing) return { ok: true };

    // 3. Everybody must be able to pay; nothing has been written so far.
    const chipsById = new Map(locked.map((r) => [r.id, r.chips]));
    const broke = input.players
      .filter((p) => !p.bot && (chipsById.get(p.id) ?? -1) < ante)
      .map((p) => p.id);
    if (broke.length > 0) return { ok: false, broke };

    // 4. Book it. The conflict clause only matters for all-bot duplicates (no
    //    account locks to serialize on).
    const inserted = await tx
      .insert(matches)
      .values({ id: matchId, tableId, ante, status: 'started', players, mode })
      .onConflictDoNothing({ target: matches.id })
      .returning({ id: matches.id });
    if (!inserted[0]) return { ok: true };

    if (humans.length > 0) {
      await tx
        .update(users)
        .set({ chips: sql`${users.chips} - ${ante}` })
        .where(inArray(users.id, humans));
      await tx
        .insert(ledger)
        .values(humans.map((userId) => ({ userId, delta: -ante, reason: 'ante' as const, matchId })));
    }
    return { ok: true };
  });
}

function netForHumans(ante: number, players: MatchPlayer[], standings: string[]): Record<string, number> {
  const all = payout(ante, standings);
  const net: Record<string, number> = {};
  for (const p of players) if (!p.bot) net[p.id] = all[p.id] ?? 0;
  return net;
}

/**
 * Splits the pot (ante * players) by final standing (first = winner) using the
 * engine's payout table. Humans are credited net + ante (the ante was debited at
 * start); bots' shares are not booked. Idempotent by matchId: a repeat call
 * returns the result of the first settlement and books nothing.
 * Returns the NET result per human.
 *
 * Ranked matches also move the humans' ratings by `ratingDeltas` (never below 0) in
 * the same transaction; the before/after values are stored with the match, so a
 * repeat call reports them again without applying anything.
 *
 * The same transaction moves every human's goals and season points (see meta.ts), so those
 * count once per match as well. `stats` (per human, optional) feeds the goals that are about
 * what happened at the table; `now` decides which day, week and season the match belongs to.
 */
export async function settleMatch(
  db: Db,
  input: { matchId: string; standings: string[]; stats?: Record<string, unknown> | null },
  now: number = Date.now(),
): Promise<SettleMatchResult> {
  if (!input || typeof input !== 'object') throw new TypeError('@tycoon/db: settleMatch input missing');
  assertId(input.matchId, 'matchId');
  if (!Array.isArray(input.standings)) throw new TypeError('@tycoon/db: standings must be an array');
  assertNow(now);
  const { matchId, standings } = input;
  const stats = typeof input.stats === 'object' && input.stats !== null ? input.stats : {};

  return db.orm.transaction(async (tx): Promise<SettleMatchResult> => {
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update');
    if (!match) return { ok: false, error: 'unknownMatch' };
    if (match.status === 'refunded') return { ok: false, error: 'refunded' };
    if (match.status === 'settled') {
      return {
        ok: true,
        net: netForHumans(match.ante, match.players, match.standings ?? []),
        rating: match.mode === 'ranked' ? (match.rating ?? {}) : null,
      };
    }

    const expected = new Set(match.players.map((p) => p.id));
    const valid =
      standings.length === expected.size &&
      new Set(standings).size === standings.length &&
      standings.every((id) => typeof id === 'string' && expected.has(id));
    if (!valid) return { ok: false, error: 'badStandings' };

    const net = netForHumans(match.ante, match.players, standings);
    const winner = standings[0];
    const humans = humanIds(match.players);
    const deltas = match.mode === 'ranked' ? ratingDeltas(standings, humans) : null;
    // Lock the accounts (sorted) and read the ratings the changes start from.
    const before = new Map(
      humans.length > 0
        ? (
            await tx
              .select({ id: users.id, rating: users.rating })
              .from(users)
              .where(inArray(users.id, humans))
              .orderBy(asc(users.id))
              .for('update')
          ).map((r) => [r.id, r.rating] as const)
        : [],
    );
    const rating: Record<string, RatingChange> | null = deltas ? {} : null;
    for (const id of humans) {
      const credit = (net[id] ?? 0) + match.ante;
      const was = before.get(id);
      const after = was === undefined ? undefined : Math.max(0, was + (deltas?.[id] ?? 0));
      if (rating && was !== undefined && after !== undefined) rating[id] = { before: was, after };
      await tx
        .update(users)
        .set({
          chips: sql`${users.chips} + ${credit}`,
          matchesPlayed: sql`${users.matchesPlayed} + 1`,
          matchesWon: sql`${users.matchesWon} + ${id === winner ? 1 : 0}`,
          ...(rating && after !== undefined ? { rating: after } : {}),
        })
        .where(eq(users.id, id));
      // Humans without an account cannot exist in a started match; the check keeps the foreign keys safe anyway.
      if (was !== undefined) {
        await applyMatchProgress(tx, {
          userId: id,
          mode: match.mode,
          place: standings.indexOf(id) + 1,
          players: standings.length,
          stats: Object.hasOwn(stats, id) ? stats[id] : undefined,
          now,
        });
      }
    }
    if (humans.length > 0) {
      await tx.insert(ledger).values(
        humans.map((userId) => ({
          userId,
          delta: (net[userId] ?? 0) + match.ante,
          reason: 'payout' as const,
          matchId,
        })),
      );
    }
    await tx
      .update(matches)
      .set({ status: 'settled', standings, rating, settledAt: sql`now()` })
      .where(eq(matches.id, matchId));
    return { ok: true, net, rating };
  });
}

/**
 * Gives every human their ante back if the match is still 'started'. Idempotent:
 * `ok` is true if the match is refunded after the call (now or earlier), false if
 * it is unknown or already settled.
 */
export async function refundMatch(db: Db, matchId: string): Promise<{ ok: boolean }> {
  assertId(matchId, 'matchId');

  return db.orm.transaction(async (tx) => {
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update');
    if (!match) return { ok: false };
    if (match.status === 'refunded') return { ok: true };
    if (match.status !== 'started') return { ok: false };

    const humans = humanIds(match.players);
    for (const id of humans) {
      await tx
        .update(users)
        .set({ chips: sql`${users.chips} + ${match.ante}` })
        .where(eq(users.id, id));
    }
    if (humans.length > 0) {
      await tx
        .insert(ledger)
        .values(humans.map((userId) => ({ userId, delta: match.ante, reason: 'refund' as const, matchId })));
    }
    await tx
      .update(matches)
      .set({ status: 'refunded', settledAt: sql`now()` })
      .where(eq(matches.id, matchId));
    return { ok: true };
  });
}

/**
 * Safety net for matches that were debited but whose table never reported back
 * (table server reset, lost response). Refunds every match that has been
 * 'started' for longer than `olderThanMs`. Returns the number of refunds.
 */
export async function refundStaleMatches(
  db: Db,
  olderThanMs: number = 2 * 60 * 60 * 1000,
  now: number = Date.now(),
): Promise<number> {
  const cutoff = new Date(now - olderThanMs);
  const stale = await db.orm
    .select({ id: matches.id })
    .from(matches)
    .where(and(eq(matches.status, 'started'), lte(matches.createdAt, cutoff)))
    .limit(50);
  let refunded = 0;
  for (const { id } of stale) {
    if ((await refundMatch(db, id)).ok) refunded += 1;
  }
  return refunded;
}

/** Highest rating first; ties by wins, then by account age. `limit` is clamped to 1..100 (default 20). */
export async function leaderboard(db: Db, limit: number = 20): Promise<LeaderboardEntry[]> {
  if (!Number.isFinite(limit)) throw new TypeError('@tycoon/db: limit must be a number');
  const n = Math.min(100, Math.max(1, Math.floor(limit)));
  return db.orm
    .select({
      id: users.id,
      name: users.name,
      chips: users.chips,
      matchesPlayed: users.matchesPlayed,
      matchesWon: users.matchesWon,
      rating: users.rating,
    })
    .from(users)
    .orderBy(desc(users.rating), desc(users.matchesWon), asc(users.createdAt), asc(users.id))
    .limit(n);
}
