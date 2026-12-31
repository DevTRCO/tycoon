import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { ratingDeltas } from '@tycoon/engine';
import type { Db, Tx } from './db';
import { applyMatchProgress } from './meta';
import { ledger, matches, users } from './schema';
import { MATCH_MODES } from './schema';
import type { MatchMode, MatchPlayer, RatingChange } from './schema';

export const START_CHIPS = 10_000;
export const DAILY_BONUS = 2_000;
export const DAILY_BONUS_INTERVAL_MS = 20 * 60 * 60 * 1000;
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
  /** Texas Hold'em: its own rating and counters. */
  holdemRating: number;
  holdemPlayed: number;
  holdemWon: number;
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

export type StartMatchResult = { ok: true };
export type SettleMatchResult =
  | {
      ok: true;
      /** Rating before and after per human for ranked matches, null otherwise. */
      rating: Record<string, RatingChange> | null;
    }
  | { ok: false; error: 'unknownMatch' | 'refunded' | 'badStandings' | 'badMatch' };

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
    holdemRating: row.holdemRating,
    holdemPlayed: row.holdemPlayed,
    holdemWon: row.holdemWon,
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

// ---------------------------------------------------------------------------
// matches

interface MatchRecordInput {
  matchId: string;
  tableId: string;
  players: { id: string; bot: boolean }[];
  mode?: MatchMode;
}

function assertMatchRecord(input: MatchRecordInput): MatchPlayer[] {
  if (!input || typeof input !== 'object') throw new TypeError('@tycoon/db: match input missing');
  assertId(input.matchId, 'matchId');
  assertId(input.tableId, 'tableId');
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

function validStandings(standings: unknown[], players: MatchPlayer[]): standings is string[] {
  const expected = new Set(players.map((p) => p.id));
  return (
    standings.length === expected.size &&
    new Set(standings).size === standings.length &&
    standings.every((id) => typeof id === 'string' && expected.has(id))
  );
}

/**
 * Records a running match without touching anybody's chips. Only table servers from before chips
 * stopped being wagered announce their matches this way; current ones send everything with the result
 * (see `settleMatch`). Idempotent by matchId. `mode` defaults to 'ranked'.
 */
export async function startMatch(db: Db, input: MatchRecordInput): Promise<StartMatchResult> {
  const players = assertMatchRecord(input);
  await db.orm
    .insert(matches)
    .values({ id: input.matchId, tableId: input.tableId, ante: 0, status: 'started', players, mode: input.mode ?? 'ranked' })
    .onConflictDoNothing({ target: matches.id });
  return { ok: true };
}

/**
 * Books a finished match by final standing (first = winner): match counters for every human and,
 * in ranked matches, their ratings by `ratingDeltas` (never below 0). Chips do not move.
 * Idempotent by matchId: a repeat call reports the stored rating changes again and books nothing.
 *
 * With `tableId` and `players` the match is recorded here and now (`mode` defaults to 'ranked').
 * Without them it must already exist, announced by `startMatch`; otherwise the answer is 'unknownMatch'.
 *
 * A match that was started with an ante, before chips stopped being wagered, returns that ante to
 * every human ('refund' ledger row) and is booked like any other.
 *
 * The same transaction moves every human's goals and season points (see meta.ts), so those
 * count once per match as well. `stats` (per human, optional) feeds the goals that are about
 * what happened at the table; `now` decides which day, week and season the match belongs to.
 */
export async function settleMatch(
  db: Db,
  input: {
    matchId: string;
    standings: string[];
    stats?: Record<string, unknown> | null;
    tableId?: string;
    players?: { id: string; bot: boolean }[];
    mode?: MatchMode;
  },
  now: number = Date.now(),
): Promise<SettleMatchResult> {
  if (!input || typeof input !== 'object') throw new TypeError('@tycoon/db: settleMatch input missing');
  assertId(input.matchId, 'matchId');
  if (!Array.isArray(input.standings)) throw new TypeError('@tycoon/db: standings must be an array');
  assertNow(now);
  const { matchId, standings } = input;
  const stats = typeof input.stats === 'object' && input.stats !== null ? input.stats : {};

  // A result that brings its own match record must be complete; a broken one is refused, not retried.
  let record: { tableId: string; players: MatchPlayer[]; mode: MatchMode } | null = null;
  if (input.tableId !== undefined || input.players !== undefined) {
    try {
      const players = assertMatchRecord({ matchId, tableId: input.tableId!, players: input.players!, mode: input.mode });
      record = { tableId: input.tableId!, players, mode: input.mode ?? 'ranked' };
    } catch {
      return { ok: false, error: 'badMatch' };
    }
    if (!validStandings(standings, record.players)) return { ok: false, error: 'badStandings' };
  }

  return db.orm.transaction(async (tx): Promise<SettleMatchResult> => {
    if (record) {
      // Two deliveries of one result: the second waits here for the first, then finds it settled.
      await tx
        .insert(matches)
        .values({ id: matchId, ante: 0, status: 'started', ...record })
        .onConflictDoNothing({ target: matches.id });
    }
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update');
    if (!match) return { ok: false, error: 'unknownMatch' };
    if (match.status === 'refunded') return { ok: false, error: 'refunded' };
    if (match.status === 'settled') {
      return { ok: true, rating: match.mode === 'ranked' ? (match.rating ?? {}) : null };
    }
    if (!validStandings(standings, match.players)) return { ok: false, error: 'badStandings' };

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
      const was = before.get(id);
      // Table servers only seat players with an account; anybody else is skipped rather than booked.
      if (was === undefined) continue;
      const after = Math.max(0, was + (deltas?.[id] ?? 0));
      if (rating) rating[id] = { before: was, after };
      await tx
        .update(users)
        .set({
          chips: sql`${users.chips} + ${match.ante}`,
          matchesPlayed: sql`${users.matchesPlayed} + 1`,
          matchesWon: sql`${users.matchesWon} + ${id === winner ? 1 : 0}`,
          ...(rating ? { rating: after } : {}),
        })
        .where(eq(users.id, id));
      if (match.ante > 0) {
        await tx.insert(ledger).values({ userId: id, delta: match.ante, reason: 'refund', matchId });
      }
      await applyMatchProgress(tx, {
        userId: id,
        mode: match.mode,
        place: standings.indexOf(id) + 1,
        players: standings.length,
        stats: Object.hasOwn(stats, id) ? stats[id] : undefined,
        now,
      });
    }
    await tx
      .update(matches)
      .set({ status: 'settled', standings, rating, settledAt: sql`now()` })
      .where(eq(matches.id, matchId));
    return { ok: true, rating };
  });
}

/**
 * Closes a match that is still 'started' without a result. Idempotent: `ok` is true if the match
 * is refunded after the call (now or earlier), false if it is unknown or already settled.
 * Chips only move for a match that was started with an ante, before chips stopped being wagered:
 * every human gets that ante back.
 */
export async function refundMatch(db: Db, matchId: string): Promise<{ ok: boolean }> {
  assertId(matchId, 'matchId');

  return db.orm.transaction(async (tx) => {
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update');
    if (!match) return { ok: false };
    if (match.status === 'refunded') return { ok: true };
    if (match.status !== 'started') return { ok: false };

    const humans = humanIds(match.players);
    if (match.ante > 0 && humans.length > 0) {
      for (const id of humans) {
        await tx
          .update(users)
          .set({ chips: sql`${users.chips} + ${match.ante}` })
          .where(eq(users.id, id));
      }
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
 * Safety net for matches that were started with an ante, before chips stopped being wagered, and
 * whose table never reported back: gives the antes back for every such match that has been 'started'
 * for longer than `olderThanMs`. Matches without an ante hold nobody's chips and are left alone.
 * Returns the number of refunds.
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
    .where(and(eq(matches.status, 'started'), gt(matches.ante, 0), lte(matches.createdAt, cutoff)))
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
