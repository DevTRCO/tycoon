/**
 * Texas Hold'em bookings. A match is a sit and go with table chips, so nothing here moves account
 * chips: a finished match is recorded once, counted, and in ranked play it changes the Hold'em
 * rating. The Tycoon rating and counters are never touched.
 *
 * Lock order as everywhere in this package: the match row, then user rows (sorted), then the rest.
 */
import { asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { holdemRatingDeltas } from '@tycoon/holdem';
import { seasonId, seasonPointsForMatch } from '@tycoon/protocol';
import type { Db } from './db';
import { addSeasonPoints } from './meta';
import { HOLDEM_MATCH_MODES, holdemMatches, users } from './schema';
import type { HoldemMatchMode, MatchPlayer, RatingChange } from './schema';

const MIN_SEATS = 2;
const MAX_SEATS = 8;
const MAX_ID_LENGTH = 64;

export interface SettleHoldemInput {
  matchId: string;
  tableId: string;
  mode: HoldemMatchMode;
  /** All seats, winner first. */
  standings: string[];
  /** Which of them are computer players. */
  bots: string[];
  /** Hands played. */
  hands?: number;
}

export type SettleHoldemResult =
  | {
      ok: true;
      /** False for a repeat: nothing was booked this time. */
      counted: boolean;
      /** Hold'em rating before and after per human of a ranked match, null otherwise. */
      rating: Record<string, RatingChange> | null;
    }
  | { ok: false; error: 'badMatch' };

export interface HoldemLeaderboardEntry {
  id: string;
  name: string;
  holdemRating: number;
  holdemPlayed: number;
  holdemWon: number;
}

/**
 * Season points of a finished Hold'em match. The place is brought to the scale of a table of four,
 * so a full table of eight pays what a Tycoon match pays. Solo pays nothing.
 */
export function holdemSeasonPoints(mode: HoldemMatchMode, place: number, players: number): number {
  if (mode === 'solo' || players < MIN_SEATS || place < 1 || place > players) return 0;
  const scaled = 1 + Math.round(((place - 1) * 3) / (players - 1));
  return seasonPointsForMatch(mode, scaled, 4);
}

function cleanInput(input: SettleHoldemInput): { players: MatchPlayer[]; hands: number } | null {
  if (!input || typeof input !== 'object') return null;
  const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;
  if (!isId(input.matchId) || !isId(input.tableId)) return null;
  if (!(HOLDEM_MATCH_MODES as readonly unknown[]).includes(input.mode)) return null;
  const { standings, bots } = input;
  if (!Array.isArray(standings) || standings.length < MIN_SEATS || standings.length > MAX_SEATS) return null;
  if (!standings.every(isId) || new Set(standings).size !== standings.length) return null;
  if (!Array.isArray(bots) || new Set(bots).size !== bots.length || !bots.every((b) => standings.includes(b))) return null;
  const hands = typeof input.hands === 'number' && Number.isInteger(input.hands) && input.hands > 0 ? input.hands : 0;
  return { players: standings.map((id) => ({ id, bot: bots.includes(id) })), hands: Math.min(hands, 1_000_000) };
}

/**
 * Books a finished Hold'em match by final standing (first = winner). Idempotent by matchId: a
 * repeat answers with the stored rating changes and books nothing.
 *
 * ranked: every human's Hold'em rating moves by place (`holdemRatingDeltas`: scaled to the table
 * size, halved when only one human took part, never below 0), the Hold'em counters go up and the
 * season gets points. friends: counters and season points, no rating. solo: the match is recorded
 * and nothing else changes.
 */
export async function settleHoldemMatch(db: Db, input: SettleHoldemInput, now: number = Date.now()): Promise<SettleHoldemResult> {
  if (!Number.isFinite(now)) throw new TypeError('@tycoon/db: now must be a finite epoch-ms number');
  const clean = cleanInput(input);
  if (!clean) return { ok: false, error: 'badMatch' };
  const { matchId, tableId, mode, standings } = input;
  const { players, hands } = clean;
  // Sorted, so concurrent matches sharing players lock the accounts in one order.
  const humans = players
    .filter((p) => !p.bot)
    .map((p) => p.id)
    .sort();

  return db.orm.transaction(async (tx): Promise<SettleHoldemResult> => {
    // Two deliveries of one result: the second waits here for the first, then finds the row.
    const inserted = await tx
      .insert(holdemMatches)
      .values({ id: matchId, tableId, mode, players, standings, hands, createdAt: new Date(now) })
      .onConflictDoNothing({ target: holdemMatches.id })
      .returning({ id: holdemMatches.id });
    if (!inserted[0]) {
      const [stored] = await tx.select().from(holdemMatches).where(eq(holdemMatches.id, matchId));
      return { ok: true, counted: false, rating: stored?.mode === 'ranked' ? (stored.rating ?? {}) : null };
    }
    if (mode === 'solo') return { ok: true, counted: true, rating: null };

    const before = new Map(
      humans.length > 0
        ? (
            await tx
              .select({ id: users.id, rating: users.holdemRating })
              .from(users)
              .where(inArray(users.id, humans))
              .orderBy(asc(users.id))
              .for('update')
          ).map((r) => [r.id, r.rating] as const)
        : [],
    );
    const deltas = mode === 'ranked' ? holdemRatingDeltas(standings, humans) : null;
    const rating: Record<string, RatingChange> | null = deltas ? {} : null;
    const winner = standings[0];
    for (const id of humans) {
      const was = before.get(id);
      // Table servers only seat players with an account; anybody else is skipped rather than booked.
      if (was === undefined) continue;
      const after = Math.max(0, was + (deltas?.[id] ?? 0));
      if (rating) rating[id] = { before: was, after };
      await tx
        .update(users)
        .set({
          holdemPlayed: sql`${users.holdemPlayed} + 1`,
          holdemWon: sql`${users.holdemWon} + ${id === winner ? 1 : 0}`,
          ...(rating ? { holdemRating: after } : {}),
        })
        .where(eq(users.id, id));
      await addSeasonPoints(tx, id, seasonId(now), holdemSeasonPoints(mode, standings.indexOf(id) + 1, standings.length));
    }
    if (rating) await tx.update(holdemMatches).set({ rating }).where(eq(holdemMatches.id, matchId));
    return { ok: true, counted: true, rating };
  });
}

/** Highest Hold'em rating first; ties by wins, then by account age. `limit` is clamped to 1..100 (default 20). */
export async function holdemLeaderboard(db: Db, limit: number = 20): Promise<HoldemLeaderboardEntry[]> {
  if (!Number.isFinite(limit)) throw new TypeError('@tycoon/db: limit must be a number');
  const n = Math.min(100, Math.max(1, Math.floor(limit)));
  return db.orm
    .select({
      id: users.id,
      name: users.name,
      holdemRating: users.holdemRating,
      holdemPlayed: users.holdemPlayed,
      holdemWon: users.holdemWon,
    })
    .from(users)
    // Only players with a finished Hold'em match: everybody else sits on the start rating and would fill the board.
    .where(gt(users.holdemPlayed, 0))
    .orderBy(desc(users.holdemRating), desc(users.holdemWon), asc(users.createdAt), asc(users.id))
    .limit(n);
}
