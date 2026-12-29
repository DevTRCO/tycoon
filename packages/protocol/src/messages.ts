import type { BotLevel, ErrorCode, GameEvent, PlayerId, PlayerView } from '@tycoon/engine';
import type { Look, MatchStats } from './meta';

export const MAX_SEATS = 4;
export const NAME_MAX_LENGTH = 16;
/** Table ids double as room codes. */
export const TABLE_ID_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;

export type Visibility = 'public' | 'private';

/** Ante per player in play-money chips. */
export const STAKES = [100, 1_000, 10_000] as const;
export type Stake = (typeof STAKES)[number];

export function parseStake(value: unknown): Stake {
  const n = Number(value);
  return (STAKES as readonly number[]).includes(n) ? (n as Stake) : STAKES[0];
}

/**
 * ranked: public matchmaking, chips and rating. friends: private room by code, chips only.
 * solo: one human against three bots, neither chips nor rating.
 */
export type Mode = 'ranked' | 'friends' | 'solo';
export const MODES = ['ranked', 'friends', 'solo'] as const satisfies readonly Mode[];
export type { BotLevel };
export const BOT_LEVELS = ['easy', 'normal', 'hard'] as const satisfies readonly BotLevel[];
/** Rounds per match a host may choose. */
export const ROUND_OPTIONS = [1, 3] as const;
export type Rounds = (typeof ROUND_OPTIONS)[number];

export function parseMode(value: unknown): Mode {
  return (MODES as readonly unknown[]).includes(value) ? (value as Mode) : 'friends';
}

export function parseLevel(value: unknown): BotLevel {
  return (BOT_LEVELS as readonly unknown[]).includes(value) ? (value as BotLevel) : 'normal';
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
  /** Chip balance when the ticket was issued; lets the table turn away players who cannot afford the stake. */
  chips: number;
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

export type RejectReason = 'badTicket' | 'full' | 'inProgress' | 'replaced' | 'noChips';

/** WebSocket close codes used by the table server. */
export const CLOSE_BAD_TICKET = 4002;
export const CLOSE_NO_SEAT = 4003;
export const CLOSE_REPLACED = 4004;

interface TableInfo {
  tableId: string;
  visibility: Visibility;
  stake: Stake;
  mode: Mode;
  /** Rounds per match. */
  rounds: Rounds;
  /** Strength of the bots that fill free seats. */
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
      /** Net chip result per human once the match is settled. */
      net: Record<PlayerId, number> | null;
      /** Rating change per human once a ranked match is settled; null otherwise. */
      rating?: Record<PlayerId, RatingChange> | null;
    })
  /** Somebody at the table (a player or a bot) sent a reaction. */
  | { type: 'emote'; from: PlayerId; emote: Emote }
  | { type: 'rejected'; reason: RejectReason }
  | { type: 'error'; code: ErrorCode | 'badMessage' | 'notHost' | 'chipsUnavailable' };

export interface RatingChange {
  before: number;
  after: number;
}

/** Signed requests from the table server to the web app, which owns the chips database. */
export type MatchCall =
  | {
      kind: 'start';
      matchId: string;
      tableId: string;
      ante: Stake;
      players: { id: PlayerId; bot: boolean }[];
      /** Solo matches never reach the web app. Absent (older table server) means 'ranked'. */
      mode?: 'ranked' | 'friends';
    }
  | {
      kind: 'settle';
      matchId: string;
      standings: PlayerId[];
      /** Per human, for goals. Absent from older table servers. */
      stats?: Record<PlayerId, MatchStats>;
    }
  | { kind: 'refund'; matchId: string }
  /** A finished solo match: counts for goals and the season, never for chips or rating. Idempotent per matchId. */
  | {
      kind: 'solo';
      matchId: string;
      player: PlayerId;
      /** 1-based final place. */
      place: number;
      rounds: Rounds;
      level: BotLevel;
      stats: MatchStats;
    };

export type MatchCallResult =
  | { ok: true; net?: Record<PlayerId, number>; rating?: Record<PlayerId, RatingChange> | null }
  | { ok: false; broke?: PlayerId[]; error?: string };
