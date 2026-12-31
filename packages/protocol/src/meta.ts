/**
 * Goals, season track and cosmetics: the static catalogues and the pure rules around them.
 * Everything here is shared by the web app (which books progress and chips), the table
 * server (which validates looks) and the screens (which show names and prices).
 */
import type { PlayerId } from '@tycoon/engine';
import type { Mode } from './messages';

// ---------------------------------------------------------------------------
// match stats

/** What a human did during one match, counted by the table server from engine events. */
export interface MatchStats {
  /** Rounds in which the player came first. */
  roundsWon: number;
  /** Four of a kind played while the revolution rule is on. */
  revolutions: number;
  /** Sets of 8s played while the 8 stop rule is on. */
  eightStops: number;
  wheels: number;
  jokersPlayed: number;
  cardsPlayed: number;
  /** Times the player emptied the hand before everybody else. */
  finishedFirstRounds: number;
}

export const MATCH_STAT_KEYS = [
  'roundsWon',
  'revolutions',
  'eightStops',
  'wheels',
  'jokersPlayed',
  'cardsPlayed',
  'finishedFirstRounds',
] as const satisfies readonly (keyof MatchStats)[];

/** No single counter of one match goes above this. */
export const MATCH_STAT_MAX = 500;

export function emptyStats(): MatchStats {
  return { roundsWon: 0, revolutions: 0, eightStops: 0, wheels: 0, jokersPlayed: 0, cardsPlayed: 0, finishedFirstRounds: 0 };
}

/**
 * Stats as they may be booked: only the known counters, each an integer 0..MATCH_STAT_MAX.
 * Anything else (missing, fractional, negative, not a number) counts as 0, larger values are capped,
 * unknown keys are dropped. Never throws: a broken stats block must not keep a match from settling.
 */
export function cleanStats(value: unknown): MatchStats {
  const stats = emptyStats();
  if (typeof value !== 'object' || value === null) return stats;
  for (const key of MATCH_STAT_KEYS) {
    const n = (value as Record<string, unknown>)[key];
    if (typeof n === 'number' && Number.isInteger(n) && n > 0) stats[key] = Math.min(MATCH_STAT_MAX, n);
  }
  return stats;
}

/** Cleans a whole `stats` record of a settle call; at most `limit` players, keys must be in `allowed` if given. */
export function cleanStatsRecord(
  value: unknown,
  allowed?: readonly PlayerId[],
  limit = 8,
): Record<PlayerId, MatchStats> {
  const out: Record<PlayerId, MatchStats> = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  let taken = 0;
  for (const [id, stats] of Object.entries(value as Record<string, unknown>)) {
    if (taken >= limit) break;
    if (!id || id.length > 64 || (allowed && !allowed.includes(id))) continue;
    out[id] = cleanStats(stats);
    taken += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// time: days, ISO weeks and calendar months, all in UTC

const DAY_MS = 24 * 60 * 60 * 1000;
const pad = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of the UTC day. */
export function dayKey(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Epoch ms of the next UTC midnight. */
export function nextDayAt(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}

/** Epoch ms of the Monday 00:00 UTC that starts the ISO week of `now`. */
function weekStart(now: number): number {
  const midnight = Math.floor(now / DAY_MS) * DAY_MS;
  const sinceMonday = (new Date(midnight).getUTCDay() + 6) % 7;
  return midnight - sinceMonday * DAY_MS;
}

/** ISO 8601 week, `YYYY-Www` (the year is the ISO week year, which can differ from the calendar year). */
export function weekKey(now: number): string {
  const thursday = weekStart(now) + 3 * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const jan4 = Date.UTC(year, 0, 4);
  const firstThursday = weekStart(jan4) + 3 * DAY_MS;
  const week = 1 + Math.round((thursday - firstThursday) / (7 * DAY_MS));
  return `${year}-W${pad(week)}`;
}

/** Epoch ms of the next Monday 00:00 UTC. */
export function nextWeekAt(now: number): number {
  return weekStart(now) + 7 * DAY_MS;
}

/** Calendar month in UTC, `YYYY-MM`. */
export function seasonId(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** Epoch ms at which the season of `now` ends (first of the next month, 00:00 UTC). */
export function seasonEndsAt(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

// ---------------------------------------------------------------------------
// goals

export type GoalScope = 'daily' | 'weekly';

/** What one finished match adds to a goal. */
export type GoalMetric =
  | 'matches'
  | 'matchWins'
  | 'topTwo'
  | 'roundsWon'
  | 'firstFinishes'
  | 'revolutions'
  | 'eightStops'
  | 'wheels'
  | 'jokers'
  | 'cards';

export interface GoalDef {
  id: string;
  title: string;
  scope: GoalScope;
  metric: GoalMetric;
  target: number;
  /** Chips paid when the finished goal is claimed. */
  reward: number;
  /** Matches of these modes count. */
  modes: readonly Mode[];
}

const EVERY_MODE: readonly Mode[] = ['ranked', 'friends', 'solo'];
const FOR_CHIPS: readonly Mode[] = ['ranked', 'friends'];

const daily = (id: string, title: string, metric: GoalMetric, target: number, reward: number): GoalDef => ({
  id,
  title,
  scope: 'daily',
  metric,
  target,
  reward,
  modes: EVERY_MODE,
});
const weekly = (id: string, title: string, metric: GoalMetric, target: number, reward: number): GoalDef => ({
  id,
  title,
  scope: 'weekly',
  metric,
  target,
  reward,
  modes: FOR_CHIPS,
});

/**
 * One goal per slot is active at a time. The slots keep a day or week varied:
 * the first is about showing up, the second about doing well, the third about a special play.
 */
export const DAILY_GOAL_SLOTS: readonly (readonly GoalDef[])[] = [
  [
    daily('d-play-3', 'Play 3 matches', 'matches', 3, 400),
    daily('d-play-2', 'Play 2 matches', 'matches', 2, 300),
    daily('d-cards-40', 'Play 40 cards', 'cards', 40, 300),
    daily('d-cards-60', 'Play 60 cards', 'cards', 60, 400),
  ],
  [
    daily('d-round-1', 'Win a round', 'roundsWon', 1, 400),
    daily('d-round-2', 'Win 2 rounds', 'roundsWon', 2, 600),
    daily('d-top-1', 'Finish in the top two', 'topTwo', 1, 500),
    daily('d-win-1', 'Win a match', 'matchWins', 1, 800),
  ],
  [
    daily('d-eight-1', 'Play an 8 stop', 'eightStops', 1, 300),
    daily('d-eight-3', 'Play 3 8 stops', 'eightStops', 3, 500),
    daily('d-wheel-1', 'Play a Wheel', 'wheels', 1, 500),
    daily('d-joker-2', 'Play 2 Jokers', 'jokers', 2, 400),
  ],
];

export const WEEKLY_GOAL_SLOTS: readonly (readonly GoalDef[])[] = [
  [
    weekly('w-play-15', 'Play 15 matches', 'matches', 15, 3000),
    weekly('w-play-10', 'Play 10 matches', 'matches', 10, 2000),
    weekly('w-cards-400', 'Play 400 cards', 'cards', 400, 2500),
  ],
  [
    weekly('w-win-5', 'Win 5 matches', 'matchWins', 5, 5000),
    weekly('w-top-8', 'Top two in 8 matches', 'topTwo', 8, 4000),
    weekly('w-first-10', 'Finish first in 10 rounds', 'firstFinishes', 10, 3500),
  ],
  [
    weekly('w-revolution-1', 'Start a revolution', 'revolutions', 1, 2500),
    weekly('w-eight-12', 'Play 12 8 stops', 'eightStops', 12, 2000),
    weekly('w-wheel-5', 'Play 5 Wheels', 'wheels', 5, 3000),
    weekly('w-joker-10', 'Play 10 Jokers', 'jokers', 10, 2500),
  ],
];

/** Every goal that can ever be active, by id. */
export const GOALS: readonly GoalDef[] = [...DAILY_GOAL_SLOTS.flat(), ...WEEKLY_GOAL_SLOTS.flat()];

/** FNV-1a; only spreads the picks, nothing secret depends on it. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const pick = (slots: readonly (readonly GoalDef[])[], key: string): GoalDef[] =>
  slots.map((pool, slot) => pool[hash(`${key}:${slot}`) % pool.length]!);

export interface ActiveGoals {
  /** Period keys the progress is stored under: `d:YYYY-MM-DD` and `w:YYYY-Www`. */
  dailyPeriod: string;
  weeklyPeriod: string;
  daily: GoalDef[];
  weekly: GoalDef[];
  dailyResetsAt: number;
  weeklyResetsAt: number;
}

/** The three daily and three weekly goals of the moment; the same for every player. */
export function activeGoals(now: number): ActiveGoals {
  const day = dayKey(now);
  const week = weekKey(now);
  return {
    dailyPeriod: `d:${day}`,
    weeklyPeriod: `w:${week}`,
    daily: pick(DAILY_GOAL_SLOTS, day),
    weekly: pick(WEEKLY_GOAL_SLOTS, week),
    dailyResetsAt: nextDayAt(now),
    weeklyResetsAt: nextWeekAt(now),
  };
}

/** How far one finished match moves a goal with this metric. `place` is 1-based. */
export function goalIncrement(metric: GoalMetric, place: number, stats: MatchStats): number {
  switch (metric) {
    case 'matches':
      return 1;
    case 'matchWins':
      return place === 1 ? 1 : 0;
    case 'topTwo':
      return place <= 2 ? 1 : 0;
    case 'roundsWon':
      return stats.roundsWon;
    case 'firstFinishes':
      return stats.finishedFirstRounds;
    case 'revolutions':
      return stats.revolutions;
    case 'eightStops':
      return stats.eightStops;
    case 'wheels':
      return stats.wheels;
    case 'jokers':
      return stats.jokersPlayed;
    case 'cards':
      return stats.cardsPlayed;
  }
}

// ---------------------------------------------------------------------------
// season

/** Season points for a claimed goal. */
export const SEASON_POINTS_GOAL: Record<GoalScope, number> = { daily: 20, weekly: 80 };
export const SEASON_POINTS_SOLO = 2;
/** Solo matches beyond this many per UTC day still count for goals but bring no season points. */
export const SOLO_SEASON_MATCHES_PER_DAY = 10;

/** Season points for one finished match. `place` is 1-based among `players` seats (bots included). */
export function seasonPointsForMatch(mode: Mode, place: number, players: number): number {
  if (mode === 'solo') return SEASON_POINTS_SOLO;
  const ranked = 10 + 5 * Math.max(0, players - place);
  return mode === 'ranked' ? ranked : Math.floor(ranked / 2);
}

export type SeasonReward = { kind: 'chips'; amount: number } | { kind: 'item'; id: string };

export interface SeasonStepDef {
  /** 1-based position on the track. */
  index: number;
  /** Season points needed. */
  threshold: number;
  reward: SeasonReward;
}

const chips = (amount: number): SeasonReward => ({ kind: 'chips', amount });
const item = (id: string): SeasonReward => ({ kind: 'item', id });

/** The same track every season. */
export const SEASON_STEPS: readonly SeasonStepDef[] = [
  { index: 1, threshold: 50, reward: chips(500) },
  { index: 2, threshold: 120, reward: chips(1000) },
  { index: 3, threshold: 220, reward: chips(1500) },
  { index: 4, threshold: 350, reward: chips(2000) },
  { index: 5, threshold: 500, reward: chips(2500) },
  { index: 6, threshold: 700, reward: item('table-2') },
  { index: 7, threshold: 950, reward: chips(4000) },
  { index: 8, threshold: 1250, reward: item('deck-face-2') },
  { index: 9, threshold: 1600, reward: chips(6000) },
  { index: 10, threshold: 2000, reward: item('deck-back-4') },
];

/** Paid instead when a season item is already owned (earned in an earlier season). */
export const SEASON_DUPLICATE_CHIPS = 2000;

// ---------------------------------------------------------------------------
// cosmetics

export type CosmeticKind = 'cardBack' | 'cardFace' | 'avatar' | 'table';
export const COSMETIC_KINDS = ['cardBack', 'cardFace', 'avatar', 'table'] as const satisfies readonly CosmeticKind[];

export interface CosmeticDef {
  /** Also the name of the art slot the picture lives in. */
  id: string;
  kind: CosmeticKind;
  name: string;
  /** Chips in the shop; null if it cannot be bought. */
  price: number | null;
  /** Only to be had from the season track. */
  seasonOnly: boolean;
  /** Owned by everybody without a purchase. The first such item of a kind is worn until something else is equipped. */
  isDefault: boolean;
}

const free = (id: string, kind: CosmeticKind, name: string): CosmeticDef => ({ id, kind, name, price: 0, seasonOnly: false, isDefault: true });
const sold = (id: string, kind: CosmeticKind, name: string, price: number): CosmeticDef => ({ id, kind, name, price, seasonOnly: false, isDefault: false });
const season = (id: string, kind: CosmeticKind, name: string): CosmeticDef => ({ id, kind, name, price: null, seasonOnly: true, isDefault: false });

export const COSMETICS: readonly CosmeticDef[] = [
  free('deck-back-1', 'cardBack', 'Eye'),
  sold('deck-back-2', 'cardBack', 'Lozenge', 6000),
  sold('deck-back-3', 'cardBack', 'Laurel', 12000),
  season('deck-back-4', 'cardBack', 'Midnight'),
  free('deck-face-1', 'cardFace', 'Tarot Black and Red'),
  season('deck-face-2', 'cardFace', 'Woodcut'),
  // Characters: every portrait belongs to everybody from the start. The first one is worn until another is picked.
  free('avatar-1', 'avatar', 'Emrik'),
  free('avatar-2', 'avatar', 'Sarelle'),
  free('avatar-3', 'avatar', 'Brask'),
  free('avatar-4', 'avatar', 'Odalie'),
  free('avatar-5', 'avatar', 'Fenno'),
  free('avatar-6', 'avatar', 'Ardwin'),
  free('avatar-default', 'avatar', 'Tavin'),
  free('table-1', 'table', 'Ink'),
  season('table-2', 'table', 'Red Cloth'),
  sold('table-3', 'table', 'Paper', 20000),
];

export function cosmetic(id: unknown): CosmeticDef | undefined {
  return typeof id === 'string' ? COSMETICS.find((c) => c.id === id) : undefined;
}

/** The characters a player can be, in catalogue order. All of them are free and owned by everybody. */
export const CHARACTERS: readonly CosmeticDef[] = COSMETICS.filter((c) => c.kind === 'avatar');

/** The id of a character, or null for anything else. */
export function cleanCharacter(id: unknown): string | null {
  const def = cosmetic(id);
  return def && def.kind === 'avatar' ? def.id : null;
}

export function defaultCosmetic(kind: CosmeticKind): string {
  return COSMETICS.find((c) => c.kind === kind && c.isDefault)!.id;
}

/** What is equipped per kind. */
export type Equipped = Record<CosmeticKind, string>;

export const DEFAULT_EQUIPPED: Equipped = {
  cardBack: defaultCosmetic('cardBack'),
  cardFace: defaultCosmetic('cardFace'),
  avatar: defaultCosmetic('avatar'),
  table: defaultCosmetic('table'),
};

/** The part of a player's equipment the others at the table get to see. */
export interface Look {
  avatar: string;
  cardBack: string;
  table: string;
}

export const DEFAULT_LOOK: Look = {
  avatar: DEFAULT_EQUIPPED.avatar,
  cardBack: DEFAULT_EQUIPPED.cardBack,
  table: DEFAULT_EQUIPPED.table,
};

/**
 * A look with every id checked against the catalogue (right kind); anything unknown falls back to
 * the default of its kind. Returns null if `value` is no object at all.
 */
export function cleanLook(value: unknown): Look | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const of = (kind: 'avatar' | 'cardBack' | 'table'): string => {
    const def = cosmetic(raw[kind]);
    return def && def.kind === kind ? def.id : DEFAULT_LOOK[kind];
  };
  return { avatar: of('avatar'), cardBack: of('cardBack'), table: of('table') };
}

// ---------------------------------------------------------------------------
// API payloads (GET /api/meta and the POST /api/meta/* answers)

export interface GoalView {
  id: string;
  title: string;
  scope: GoalScope;
  /** Never above `target`. */
  progress: number;
  target: number;
  /** Chips. */
  reward: number;
  claimed: boolean;
  /** Target reached; claimable while not `claimed`. */
  done: boolean;
}

export interface SeasonStepView {
  /** 1-based; pass it to the claim call. */
  index: number;
  threshold: number;
  reward: SeasonReward;
  claimed: boolean;
  /** Enough points; claimable while not `claimed`. */
  reachable: boolean;
}

export interface SeasonView {
  /** `YYYY-MM`. */
  id: string;
  /** Epoch ms. */
  endsAt: number;
  points: number;
  steps: SeasonStepView[];
}

export interface ShopItem {
  id: string;
  kind: CosmeticKind;
  name: string;
  /** Chips; null for season rewards. 0 for the defaults everybody owns. */
  price: number | null;
  seasonOnly: boolean;
  owned: boolean;
  equipped: boolean;
}

export interface MetaView {
  goals: {
    daily: GoalView[];
    weekly: GoalView[];
    /** Epoch ms. */
    dailyResetsAt: number;
    weeklyResetsAt: number;
  };
  season: SeasonView;
  inventory: {
    /** Item ids, defaults included. */
    owned: string[];
    equipped: Equipped;
  };
  /** The whole catalogue. */
  shop: ShopItem[];
  chips: number;
}

export type MetaClaimRequest = { kind: 'goal'; id: string } | { kind: 'season'; index: number };
export type MetaError =
  | 'forbidden'
  | 'noSession'
  | 'badRequest'
  | 'notFound'
  | 'notDone'
  | 'notReached'
  | 'claimed'
  | 'owned'
  | 'notOwned'
  | 'tooPoor'
  | 'seasonOnly';
