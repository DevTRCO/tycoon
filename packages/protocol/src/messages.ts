import type { BotLevel, ErrorCode, GameEvent, PlayerId, PlayerView } from '@tycoon/engine';
import type { Look, MatchStats } from './meta';

export const MAX_SEATS = 4;
export const NAME_MAX_LENGTH = 16;
/** Table ids double as room codes. */
export const TABLE_ID_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;

export type Visibility = 'public' | 'private';

/**
 * ranked: public matchmaking, played for rating. friends: private room by code, no rating.
 * solo: one human against three bots, no rating. Chips are never at play in any mode.
 */
export type Mode = 'ranked' | 'friends' | 'solo';
export const MODES = ['ranked', 'friends', 'solo'] as const satisfies readonly Mode[];
export type { BotLevel };
/** The computer players have one strength. The field stays in the messages for older clients and the solo records. */
export const BOT_LEVELS = ['ultra'] as const satisfies readonly BotLevel[];
/** Rounds per match a host may choose. */
export const ROUND_OPTIONS = [1, 3] as const;
export type Rounds = (typeof ROUND_OPTIONS)[number];

export function parseMode(value: unknown): Mode {
  return (MODES as readonly unknown[]).includes(value) ? (value as Mode) : 'friends';
}

/** Whatever an old link or a stored table says (easy, normal, hard): the bots play at their one strength. */
export function parseLevel(_value?: unknown): BotLevel {
  return 'ultra';
}

export function parseRounds(value: unknown): Rounds {
  return value !== null && value !== '' && Number(value) === 1 ? 1 : 3;
}

export interface Seat {
  id: PlayerId;
  name: string;
  bot: boolean;
  connected: boolean;
  /** What a human has equipped, as far as others see it. Bots have none; so do tickets from before looks existed. */
  look?: Look;
}

/**
 * Display names: compatibility-normalised, without control, format or bidi
 * characters, single spaces, at most NAME_MAX_LENGTH code points.
 */
export function cleanName(name: unknown): string {
  const text = (typeof name === 'string' ? name : '')
    .normalize('NFKC')
    .replace(/\p{C}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, NAME_MAX_LENGTH).join('').trim() || 'Gast';
}

/** Contents of the signed ticket the web app issues for one table. */
export interface TicketPayload {
  pid: PlayerId;
  name: string;
  table: string;
  /**
   * Unused. Table servers from before chips stopped being wagered check it at the door, so the web app
   * still sends a large constant; drop it once no such table server is deployed.
   */
  chips?: number;
  /** Equipped avatar, card back and table when the ticket was issued. */
  look?: Look;
  /** Epoch seconds. */
  exp: number;
}

/** Contents of the signed session cookie. */
export interface SessionPayload {
  pid: PlayerId;
  name: string;
  /** Epoch seconds. */
  exp: number;
}

/** Quick reactions players can send to the table. */
export const EMOTES = ['gg', 'nice', 'ouch', 'hurry', 'thanks', 'wow'] as const;
export type Emote = (typeof EMOTES)[number];
/** A player's emotes are relayed at most this often; extra ones are dropped silently. */
export const EMOTE_INTERVAL_MS = 2000;

/** Client -> server. The acting player always comes from the verified ticket, never from the message. */
export type ClientMessage =
  | { type: 'start' }
  | { type: 'play'; cardIds: string[] }
  | { type: 'pass' }
  | { type: 'give'; cardIds: string[] }
  | { type: 'next' }
  | { type: 'rematch' }
  | { type: 'emote'; emote: Emote }
  /** Give up the seat in a running match for good; bot logic plays it out. */
  | { type: 'leave' };

export type RejectReason = 'badTicket' | 'full' | 'inProgress' | 'replaced';

/** WebSocket close codes used by the table server. */
export const CLOSE_BAD_TICKET = 4002;
export const CLOSE_NO_SEAT = 4003;
export const CLOSE_REPLACED = 4004;

interface TableInfo {
  tableId: string;
  visibility: Visibility;
  mode: Mode;
  /** Rounds per match. */
  rounds: Rounds;
  /** Always 'ultra': the bots that fill free seats see all cards and play as a team. */
  level: BotLevel;
  hostId: PlayerId;
  seats: Seat[];
  /** Epoch ms at which the server acts on its own (auto start, turn timeout, next round). */
  deadline: number | null;
}

/** Server -> client. */
export type ServerMessage =
  | (TableInfo & { type: 'lobby'; you: PlayerId })
  | (TableInfo & {
      type: 'state';
      view: PlayerView;
      events: GameEvent[];
      standings: PlayerId[] | null;
      /** Rating change per human once a ranked match is settled; null otherwise. */
      rating?: Record<PlayerId, RatingChange> | null;
    })
  /** Somebody at the table (a player or a bot) sent a reaction. */
  | { type: 'emote'; from: PlayerId; emote: Emote }
  | { type: 'rejected'; reason: RejectReason }
  | { type: 'error'; code: ErrorCode | 'badMessage' | 'notHost' };

export interface RatingChange {
  before: number;
  after: number;
}

/**
 * Signed requests from the table server to the web app, which owns the database.
 * No call carries or moves chips: matches are played for rating, goals and season points only.
 */
export type MatchCall =
  /**
   * A finished ranked or friends match. Idempotent per matchId. With `tableId` and `bots` the web app
   * records the match on the spot; without them (older table server) it must have been announced by 'start'.
   * Kept small: the signed token must stay under 2000 characters (see `verifyToken`).
   */
  | {
      kind: 'settle';
      matchId: string;
      standings: PlayerId[];
      /** Per human, for goals. Absent from older table servers. */
      stats?: Record<PlayerId, MatchStats>;
      tableId?: string;
      /** Which of the ids in `standings` are bots; everybody else is a human. */
      bots?: PlayerId[];
      /** Absent means 'ranked'. */
      mode?: 'ranked' | 'friends';
    }
  /** A finished solo match: counts for goals and the season, never for rating. Idempotent per matchId. */
  | {
      kind: 'solo';
      matchId: string;
      player: PlayerId;
      /** 1-based final place. */
      place: number;
      rounds: Rounds;
      level: BotLevel;
      stats: MatchStats;
    }
  | LegacyMatchCall;

/**
 * Calls only table servers from before chips stopped being wagered send. The web app still answers them
 * (an `ante` is ignored), so either side can be deployed first.
 */
export type LegacyMatchCall =
  | {
      kind: 'start';
      matchId: string;
      tableId: string;
      ante?: number;
      players: { id: PlayerId; bot: boolean }[];
      mode?: 'ranked' | 'friends';
    }
  | { kind: 'refund'; matchId: string };

export type MatchCallResult =
  | { ok: true; rating?: Record<PlayerId, RatingChange> | null }
  | { ok: false; error?: string };
