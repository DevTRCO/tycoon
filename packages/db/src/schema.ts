import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const LEDGER_REASONS = [
  'signup',
  'daily_bonus',
  'refill',
  'ante',
  'payout',
  'refund',
  'goal',
  'season',
  'shop',
] as const;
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
    /** Texas Hold'em has its own rating and counters; nothing here touches the Tycoon ones. */
    holdemRating: integer('holdem_rating').notNull().default(1000),
    holdemPlayed: integer('holdem_played').notNull().default(0),
    holdemWon: integer('holdem_won').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('users_chips_non_negative', sql`${t.chips} >= 0`),
    check('users_rating_non_negative', sql`${t.rating} >= 0`),
    index('users_leaderboard_idx').on(t.chips.desc(), t.matchesWon.desc()),
    index('users_rating_idx').on(t.rating.desc(), t.matchesWon.desc()),
    check('users_holdem_rating_non_negative', sql`${t.holdemRating} >= 0`),
    index('users_holdem_rating_idx').on(t.holdemRating.desc(), t.holdemWon.desc()),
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
      sql`${t.reason} in ('signup', 'daily_bonus', 'refill', 'ante', 'payout', 'refund', 'goal', 'season', 'shop')`,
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
    /** Chips each human paid in at the start. 0 for every match since chips stopped being wagered. */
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
    check('matches_ante_not_negative', sql`${t.ante} >= 0`),
    // From when open matches were searched by player; kept so that no migration has to drop it.
    index('matches_started_players_idx')
      .using('gin', t.players)
      .where(sql`status = 'started'`),
  ],
);

/**
 * Progress on one goal in one period (`d:YYYY-MM-DD` or `w:YYYY-Www`). A new period simply
 * starts new rows; old ones stay as history.
 */
export const goalProgress = pgTable(
  'goal_progress',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    period: text('period').notNull(),
    goalId: text('goal_id').notNull(),
    progress: integer('progress').notNull().default(0),
    /** Set once, when the reward was paid. */
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.period, t.goalId] }),
    check('goal_progress_non_negative', sql`${t.progress} >= 0`),
  ],
);

/** Season points per user and season (`YYYY-MM`). A new season starts from no row. */
export const seasonProgress = pgTable(
  'season_progress',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    seasonId: text('season_id').notNull(),
    points: integer('points').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.seasonId] }),
    check('season_progress_non_negative', sql`${t.points} >= 0`),
  ],
);

/** One row per claimed step of the season track; the key makes a claim pay once. */
export const seasonClaims = pgTable(
  'season_claims',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    seasonId: text('season_id').notNull(),
    step: integer('step').notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.seasonId, t.step] })],
);

export const ITEM_SOURCES = ['shop', 'season'] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];

/** Cosmetics a user owns beyond the defaults everybody has. */
export const userItems = pgTable(
  'user_items',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    itemId: text('item_id').notNull(),
    source: text('source', { enum: ITEM_SOURCES }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemId] })],
);

/** The equipped item per kind; no row means the default of that kind. */
export const userEquipped = pgTable(
  'user_equipped',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').notNull(),
    itemId: text('item_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind] })],
);

/** Finished solo matches; the key makes the report of one count once. No chips, no rating. */
export const soloMatches = pgTable(
  'solo_matches',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    place: integer('place').notNull(),
    rounds: integer('rounds').notNull(),
    level: text('level').notNull(),
    /** Season points this match brought (0 once the daily allowance is used up). */
    points: integer('points').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [index('solo_matches_user_idx').on(t.userId, t.createdAt)],
);

export const HOLDEM_MATCH_MODES = ['ranked', 'friends', 'solo'] as const;
export type HoldemMatchMode = (typeof HOLDEM_MATCH_MODES)[number];

/**
 * Finished Texas Hold'em matches (sit and go with table chips). The key makes the report of one
 * count once. No account chips are ever involved.
 */
export const holdemMatches = pgTable(
  'holdem_matches',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id').notNull(),
    mode: text('mode', { enum: HOLDEM_MATCH_MODES }).notNull(),
    players: jsonb('players').$type<MatchPlayer[]>().notNull(),
    /** All seats, winner first. */
    standings: jsonb('standings').$type<string[]>().notNull(),
    /** Hold'em rating change per human of a ranked match. */
    rating: jsonb('rating').$type<Record<string, RatingChange>>(),
    hands: integer('hands').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('holdem_matches_mode_valid', sql`${t.mode} in ('ranked', 'friends', 'solo')`),
    index('holdem_matches_created_idx').on(t.createdAt),
  ],
);

export const schema = {
  users,
  ledger,
  matches,
  goalProgress,
  seasonProgress,
  seasonClaims,
  userItems,
  userEquipped,
  soloMatches,
  holdemMatches,
};
export type Schema = typeof schema;
