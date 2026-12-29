import type { ErrorCode, GameEvent, PlayerId, PlayerView } from '@tycoon/engine';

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

export interface Seat {
  id: PlayerId;
  name: string;
  bot: boolean;
  connected: boolean;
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

/** Client -> server. The acting player always comes from the verified ticket, never from the message. */
export type ClientMessage =
  | { type: 'start' }
  | { type: 'play'; cardIds: string[] }
  | { type: 'pass' }
  | { type: 'give'; cardIds: string[] }
  | { type: 'next' }
  | { type: 'rematch' }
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
    })
  | { type: 'rejected'; reason: RejectReason }
  | { type: 'error'; code: ErrorCode | 'badMessage' | 'notHost' | 'chipsUnavailable' };

/** Signed requests from the table server to the web app, which owns the chips database. */
export type MatchCall =
  | { kind: 'start'; matchId: string; tableId: string; ante: Stake; players: { id: PlayerId; bot: boolean }[] }
  | { kind: 'settle'; matchId: string; standings: PlayerId[] }
  | { kind: 'refund'; matchId: string };

export type MatchCallResult =
  | { ok: true; net?: Record<PlayerId, number> }
  | { ok: false; broke?: PlayerId[]; error?: string };
