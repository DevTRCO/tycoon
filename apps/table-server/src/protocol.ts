import type { ErrorCode, GameEvent, PlayerId, PlayerView } from '@tycoon/engine';

export interface Seat {
  id: PlayerId;
  name: string;
  bot: boolean;
}

/** Client -> server. The acting player is always taken from the connection, never from the message. */
export type ClientMessage =
  | { type: 'play'; cardIds: string[] }
  | { type: 'pass' }
  | { type: 'give'; cardIds: string[] }
  | { type: 'next' }
  | { type: 'rematch' };

/** Server -> client. */
export type ServerMessage =
  | {
      type: 'state';
      view: PlayerView;
      seats: Seat[];
      /** Epoch ms at which the server acts on its own (turn timeout or next round). */
      deadline: number | null;
      events: GameEvent[];
      standings: PlayerId[] | null;
    }
  | { type: 'error'; code: ErrorCode | 'badMessage' };
