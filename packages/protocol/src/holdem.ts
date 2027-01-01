/**
 * Wire contract of the Texas Hold'em tables. It stands next to the Tycoon messages and shares only
 * the basics with them (emotes, looks, close codes, rating change).
 *
 * Chips at a Hold'em table are table chips of one sit and go: every seat starts with the same stack
 * and nothing is taken from or paid to an account.
 */
import {
  DEFAULT_LEVELS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  type Action,
  type BlindLevel,
  type ErrorCode,
  type GameEvent,
  type PlayerId,
  type PlayerView,
  type Settings,
} from '@tycoon/holdem';
import { EMOTES, type Emote, type RatingChange, type RejectReason, type Visibility } from './messages';
import type { Look } from './meta';

export const HOLDEM_MIN_SEATS = MIN_PLAYERS;
export const HOLDEM_MAX_SEATS = MAX_PLAYERS;

/**
 * ranked: quick match, computer players fill the empty seats, played for the Hold'em rating.
 * friends: private room by code, no rating. solo: one human against computer players, no rating.
 */
export type HoldemMode = 'ranked' | 'friends' | 'solo';
export const HOLDEM_MODES = ['ranked', 'friends', 'solo'] as const satisfies readonly HoldemMode[];

export function parseHoldemMode(value: unknown): HoldemMode {
  return (HOLDEM_MODES as readonly unknown[]).includes(value) ? (value as HoldemMode) : 'friends';
}

/** What a host may choose. */
export const HOLDEM_STACK_OPTIONS = [1000, 1500, 3000] as const;
export const HOLDEM_HANDS_PER_LEVEL_OPTIONS = [5, 8, 12] as const;
export const HOLDEM_TURN_SECONDS_OPTIONS = [15, 25, 40] as const;

export interface HoldemTableSettings {
  /** Seats at the table, 2 to 8. */
  seats: number;
  /** Table chips every seat starts with. */
  startingStack: number;
  /** Blind schedule, first level first. Set by the server. */
  blinds: BlindLevel[];
  /** The blinds rise after this many hands. */
  handsPerLevel: number;
  /** Seconds a player has for one decision. */
  turnSeconds: number;
  bigBlindAnte: boolean;
}

export const DEFAULT_HOLDEM_SETTINGS: HoldemTableSettings = {
  seats: 6,
  startingStack: 1500,
  blinds: DEFAULT_LEVELS,
  handsPerLevel: 8,
  turnSeconds: 25,
  bigBlindAnte: false,
};

/** Ranked tables always play these. */
export const RANKED_HOLDEM_SETTINGS: HoldemTableSettings = { ...DEFAULT_HOLDEM_SETTINGS };

function option<T extends number>(value: unknown, options: readonly T[], fallback: T): T {
  const n = typeof value === 'string' && value !== '' ? Number(value) : value;
  return (options as readonly unknown[]).includes(n) ? (n as T) : fallback;
}

/**
 * Settings as a table may use them: every field checked, anything unknown replaced by the default.
 * Numbers may come as strings (from a URL). The blind schedule is never taken from the input.
 */
export function cleanHoldemSettings(value: unknown): HoldemTableSettings {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const d = DEFAULT_HOLDEM_SETTINGS;
  const seats = typeof raw.seats === 'string' && raw.seats !== '' ? Number(raw.seats) : raw.seats;
  return {
    seats:
      typeof seats === 'number' && Number.isInteger(seats) && seats >= HOLDEM_MIN_SEATS && seats <= HOLDEM_MAX_SEATS
        ? seats
        : d.seats,
    startingStack: option(raw.startingStack, HOLDEM_STACK_OPTIONS, d.startingStack as 1500),
    blinds: DEFAULT_LEVELS.map((l) => ({ ...l })),
    handsPerLevel: option(raw.handsPerLevel, HOLDEM_HANDS_PER_LEVEL_OPTIONS, d.handsPerLevel as 8),
    turnSeconds: option(raw.turnSeconds, HOLDEM_TURN_SECONDS_OPTIONS, d.turnSeconds as 25),
    bigBlindAnte: raw.bigBlindAnte === true || raw.bigBlindAnte === '1' || raw.bigBlindAnte === 'true',
  };
}

/** Query parameters that carry the settings when a table is opened, as the Tycoon tables carry `rounds`. */
export function holdemSettingsQuery(settings: HoldemTableSettings): Record<string, string> {
  return {
    seats: String(settings.seats),
    stack: String(settings.startingStack),
    hands: String(settings.handsPerLevel),
    turn: String(settings.turnSeconds),
    ante: settings.bigBlindAnte ? '1' : '0',
  };
}

/** Reads what `holdemSettingsQuery` wrote, for example from `url.searchParams`. */
export function parseHoldemSettings(query: { get(name: string): string | null }): HoldemTableSettings {
  return cleanHoldemSettings({
    seats: query.get('seats') ?? undefined,
    startingStack: query.get('stack') ?? undefined,
    handsPerLevel: query.get('hands') ?? undefined,
    turnSeconds: query.get('turn') ?? undefined,
    bigBlindAnte: query.get('ante') ?? undefined,
  });
}

/** The engine settings for a table. */
export function holdemEngineSettings(settings: HoldemTableSettings): Settings {
  return {
    startingStack: settings.startingStack,
    levels: settings.blinds.map((l) => ({ ...l })),
    handsPerLevel: settings.handsPerLevel,
    bigBlindAnte: settings.bigBlindAnte,
    autoMuck: true,
  };
}

export interface HoldemSeat {
  id: PlayerId;
  name: string;
  bot: boolean;
  connected: boolean;
  /** Sitting out or timed out: the server checks or folds for this player, blinds are still posted. */
  away: boolean;
  /** What a human has equipped, as far as others see it. Computer players have none. */
  look?: Look;
}

export const HOLDEM_ACTIONS = ['fold', 'check', 'call', 'bet', 'raise', 'allIn'] as const satisfies readonly Action['type'][];
export type HoldemActionType = (typeof HOLDEM_ACTIONS)[number];

/** Client -> server. The acting player always comes from the verified ticket, never from the message. */
export type HoldemClientMessage =
  /** Host: start the match from the lobby. Empty seats are filled as the mode says. */
  | { type: 'start' }
  /** Host of a friends room, before the match: seat one more computer player, or take the last one away. */
  | { type: 'addBot' }
  | { type: 'removeBot' }
  /**
   * A decision of the player on turn. `amount` is needed for 'bet' and 'raise' only and is the total
   * in front of the player on this street ("raise to"), as `legal.minRaiseTo` and `legal.maxRaiseTo` give it.
   */
  | { type: 'action'; action: HoldemActionType; amount?: number }
  | { type: 'emote'; emote: Emote }
  /** Stay seated but let the server check or fold. */
  | { type: 'sitOut' }
  /** Back at the table. */
  | { type: 'sitIn' }
  /** After the match: play again with the same table. */
  | { type: 'rematch' }
  /** Give up the seat in a running match for good. */
  | { type: 'leave' };

/** Largest amount a message may name; far above any stack. */
export const HOLDEM_MAX_AMOUNT = 1_000_000_000;

/**
 * Checks an incoming message: a JSON string (at most 2000 characters) or an already parsed value.
 * Returns null for anything that is not a well formed client message. Whether an action is legal
 * right now is for the engine to say.
 */
export function parseHoldemClientMessage(raw: unknown): HoldemClientMessage | null {
  let msg: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 2000) return null;
    try {
      msg = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const { type, action, amount, emote } = msg as Record<string, unknown>;
  if (
    type === 'start' ||
    type === 'addBot' ||
    type === 'removeBot' ||
    type === 'sitOut' ||
    type === 'sitIn' ||
    type === 'rematch' ||
    type === 'leave'
  ) {
    return { type };
  }
  if (type === 'emote') {
    return (EMOTES as readonly unknown[]).includes(emote) ? { type, emote: emote as Emote } : null;
  }
  if (type === 'action') {
    if (!(HOLDEM_ACTIONS as readonly unknown[]).includes(action)) return null;
    const kind = action as HoldemActionType;
    if (kind !== 'bet' && kind !== 'raise') return { type, action: kind };
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1 || amount > HOLDEM_MAX_AMOUNT) return null;
    return { type, action: kind, amount };
  }
  return null;
}

/** The engine action for an 'action' message that passed `parseHoldemClientMessage`. */
export function holdemAction(msg: Extract<HoldemClientMessage, { type: 'action' }>): Action {
  if (msg.action === 'bet' || msg.action === 'raise') return { type: msg.action, amount: msg.amount ?? 0 };
  return { type: msg.action };
}

interface HoldemTableInfo {
  game: 'holdem';
  tableId: string;
  visibility: Visibility;
  mode: HoldemMode;
  settings: HoldemTableSettings;
  hostId: PlayerId;
  /** People and computer players at the table, in seat order once the match runs. */
  seats: HoldemSeat[];
  /** Epoch ms at which the server acts on its own (auto start, turn timeout, next hand). */
  deadline: number | null;
}

export type HoldemErrorCode = ErrorCode | 'badMessage' | 'notHost';

/** Server -> client. */
export type HoldemServerMessage =
  | (HoldemTableInfo & { type: 'lobby'; you: PlayerId })
  | (HoldemTableInfo & {
      type: 'state';
      /** What this client may know: its own hole cards, never anybody else's before they are shown. */
      view: PlayerView;
      /** What happened since the last state, in order. Events never carry hidden cards. */
      events: GameEvent[];
      /** Final standings, winner first, once the match has ended; null before. */
      standings: PlayerId[] | null;
      /** Rating change per human once a ranked match is settled; null otherwise. */
      rating?: Record<PlayerId, RatingChange> | null;
    })
  /** Somebody at the table (a player or a computer player) sent a reaction. */
  | { type: 'emote'; from: PlayerId; emote: Emote }
  | { type: 'rejected'; reason: RejectReason }
  | { type: 'error'; code: HoldemErrorCode };

// ---------------------------------------------------------------------------
// Settling a finished match
// ---------------------------------------------------------------------------

/** What a human did during one match, counted by the table server from engine events. */
export interface HoldemMatchStats {
  /** Hands dealt in. */
  hands: number;
  /** Hands in which the player won chips from a pot. */
  handsWon: number;
  /** Of those, hands won at a showdown. */
  showdownsWon: number;
  /** Largest single pot share won. */
  biggestPot: number;
}

export const HOLDEM_STAT_KEYS = ['hands', 'handsWon', 'showdownsWon', 'biggestPot'] as const satisfies readonly (keyof HoldemMatchStats)[];
/** No counter of one match goes above this. */
export const HOLDEM_STAT_MAX = 1_000_000;

export function emptyHoldemStats(): HoldemMatchStats {
  return { hands: 0, handsWon: 0, showdownsWon: 0, biggestPot: 0 };
}

/** Only the known counters, each an integer 0..HOLDEM_STAT_MAX; anything else counts as 0. Never throws. */
export function cleanHoldemStats(value: unknown): HoldemMatchStats {
  const stats = emptyHoldemStats();
  if (typeof value !== 'object' || value === null) return stats;
  for (const key of HOLDEM_STAT_KEYS) {
    const n = (value as Record<string, unknown>)[key];
    if (typeof n === 'number' && Number.isInteger(n) && n > 0) stats[key] = Math.min(HOLDEM_STAT_MAX, n);
  }
  return stats;
}

/**
 * Adds the events of one step to the stats. Only players that already have an entry in `stats`
 * are counted, so pass a record with one empty entry per human. Feed it every event exactly once.
 */
export function tallyHoldemStats(stats: Record<PlayerId, HoldemMatchStats>, events: readonly GameEvent[]): void {
  for (const event of events) {
    if (event.type === 'handStarted') {
      for (const id of event.players) if (stats[id]) stats[id]!.hands += 1;
    } else if (event.type === 'handEnded') {
      const showdown = event.result.shown.length > 0;
      const won = new Map<PlayerId, number>();
      for (const pot of event.result.pots) {
        for (const w of pot.winners) won.set(w.player, (won.get(w.player) ?? 0) + w.amount);
      }
      for (const [id, amount] of won) {
        const s = stats[id];
        if (!s || amount <= 0) continue;
        s.handsWon += 1;
        if (showdown) s.showdownsWon += 1;
        s.biggestPot = Math.max(s.biggestPot, amount);
      }
    }
  }
}

/**
 * Signed request from the table server to the web app, which owns the database: a finished match.
 * Idempotent per matchId. No chips are booked: the web app records the match, counts it for goals
 * and the season, and for 'ranked' changes the Hold'em rating (never the Tycoon rating).
 * Kept small: the signed token must stay under 2000 characters (see `verifyToken`), so `stats`
 * holds humans only.
 */
export interface HoldemSettleCall {
  kind: 'holdemSettle';
  matchId: string;
  tableId: string;
  mode: HoldemMode;
  /** All seats, winner first, then by the hand they went out in (last out first). */
  standings: PlayerId[];
  /** Which of the ids in `standings` are computer players; everybody else is a human. */
  bots: PlayerId[];
  /** Hands played. */
  hands: number;
  /** Per human. */
  stats?: Record<PlayerId, HoldemMatchStats>;
}

export type HoldemSettleResult =
  | { ok: true; rating?: Record<PlayerId, RatingChange> | null }
  | { ok: false; error?: string };

/** A settle call as it may be booked, or null if it is malformed. */
export function cleanHoldemSettleCall(value: unknown): HoldemSettleCall | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;
  if (raw.kind !== 'holdemSettle' || !isId(raw.matchId) || !isId(raw.tableId)) return null;
  if (!(HOLDEM_MODES as readonly unknown[]).includes(raw.mode)) return null;
  const { standings, bots } = raw;
  if (!Array.isArray(standings) || standings.length < HOLDEM_MIN_SEATS || standings.length > HOLDEM_MAX_SEATS) return null;
  if (!standings.every(isId) || new Set(standings).size !== standings.length) return null;
  if (!Array.isArray(bots) || !bots.every((b) => isId(b) && standings.includes(b))) return null;
  if (new Set(bots).size !== bots.length) return null;
  const stats: Record<PlayerId, HoldemMatchStats> = {};
  if (typeof raw.stats === 'object' && raw.stats !== null && !Array.isArray(raw.stats)) {
    for (const [id, s] of Object.entries(raw.stats as Record<string, unknown>)) {
      if (standings.includes(id) && !bots.includes(id)) stats[id] = cleanHoldemStats(s);
    }
  }
  const hands = typeof raw.hands === 'number' && Number.isInteger(raw.hands) && raw.hands > 0 ? Math.min(raw.hands, HOLDEM_STAT_MAX) : 0;
  return {
    kind: 'holdemSettle',
    matchId: raw.matchId,
    tableId: raw.tableId,
    mode: raw.mode as HoldemMode,
    standings: [...standings],
    bots: [...(bots as string[])],
    hands,
    stats,
  };
}
