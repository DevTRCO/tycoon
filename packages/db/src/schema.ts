import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const LEDGER_REASONS = ['signup', 'daily_bonus', 'refill', 'ante', 'payout', 'refund'] as const;
export type LedgerReason = (typeof LEDGER_REASONS)[number];

export const MATCH_STATUSES = ['started', 'settled', 'refunded'] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

/** Matches that reach the database; solo matches never do. */
export const MATCH_MODES = ['ranked', 'friends'] as const;
export type MatchMode = (typeof MATCH_MODES)[number];

export interface RatingChange {
  before: number;
  after: number;
}

export interface MatchPlayer {
  id: string;
  bot: boolean;
}

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    chips: bigint('chips', { mode: 'number' }).notNull().default(0),
    lastBonusAt: timestamp('last_bonus_at', { withTimezone: true, mode: 'date' }),
    matchesPlayed: integer('matches_played').notNull().default(0),
    matchesWon: integer('matches_won').notNull().default(0),
    rating: integer('rating').notNull().default(1000),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('users_chips_non_negative', sql`${t.chips} >= 0`),
    check('users_rating_non_negative', sql`${t.rating} >= 0`),
    index('users_leaderboard_idx').on(t.chips.desc(), t.matchesWon.desc()),
    index('users_rating_idx').on(t.rating.desc(), t.matchesWon.desc()),
  ],
);

/** Append-only. Invariant: users.chips == sum(ledger.delta) for that user. */
export const ledger = pgTable(
  'ledger',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    delta: bigint('delta', { mode: 'number' }).notNull(),
    reason: text('reason', { enum: LEDGER_REASONS }).notNull(),
    matchId: text('match_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'ledger_reason_valid',
      sql`${t.reason} in ('signup', 'daily_bonus', 'refill', 'ante', 'payout', 'refund')`,
    ),
    // Match bookings carry a match id, everything else must not.
    check(
      'ledger_match_id_presence',
      sql`(${t.reason} in ('ante', 'payout', 'refund')) = (${t.matchId} is not null)`,
    ),
    // A double submission of the same match booking cannot double-book.
    uniqueIndex('ledger_user_reason_match_uq')
      .on(t.userId, t.reason, t.matchId)
      .where(sql`match_id is not null`),
    // Exactly one signup grant per user.
    uniqueIndex('ledger_signup_uq')
      .on(t.userId)
      .where(sql`reason = 'signup'`),
    index('ledger_user_idx').on(t.userId, t.createdAt),
  ],
);

export const matches = pgTable(
  'matches',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id').notNull(),
    ante: integer('ante').notNull(),
    status: text('status', { enum: MATCH_STATUSES }).notNull().default('started'),
    players: jsonb('players').$type<MatchPlayer[]>().notNull(),
    standings: jsonb('standings').$type<string[]>(),
    mode: text('mode', { enum: MATCH_MODES }).notNull().default('ranked'),
    /** Rating change per human, written when a ranked match is settled. */
    rating: jsonb('rating').$type<Record<string, RatingChange>>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    check('matches_status_valid', sql`${t.status} in ('started', 'settled', 'refunded')`),
    check('matches_ante_positive', sql`${t.ante} > 0`),
    // Only open matches are ever searched by player (refill check).
    index('matches_started_players_idx')
      .using('gin', t.players)
      .where(sql`status = 'started'`),
  ],
);

export const schema = { users, ledger, matches };
export type Schema = typeof schema;
