export type Suit = 'S' | 'H' | 'D' | 'C';

/** rank: 3..10, J=11, Q=12, K=13, A=14, 2=15, Joker=16 (suit null), Wheel=17 (suit null). */
export interface Card {
  id: string;
  rank: number;
  suit: Suit | null;
}

export const JOKER_RANK = 16;
/** The Wheel: played alone on anything, ends the trick at once. Never part of a set. */
export const WHEEL_RANK = 17;

export type PlayerId = string;
export type Title = 'tycoon' | 'rich' | 'commoner' | 'poor' | 'beggar';

export interface Rules {
  /** Number of jokers in the deck (0-2). */
  jokers: number;
  /** Four of a kind inverts card strength for the rest of the round. */
  revolution: boolean;
  /** A set of 8s ends the trick immediately. */
  eightStop: boolean;
  /** A single 3 of spades beats a single joker. */
  spadeThreeBeatsJoker: boolean;
  /** Card exchange between rounds according to titles. */
  exchange: boolean;
  /** The previous tycoon drops to last place if somebody else finishes first. */
  bankruptcy: boolean;
  /** Rounds per match. */
  rounds: number;
  /**
   * Number of Wheel cards in the deck (0-2). Absent in matches stored by older versions,
   * which play without Wheels: read it through `wheelCount`.
   */
  wheels: number;
}

export const DEFAULT_RULES: Rules = {
  jokers: 2,
  revolution: true,
  eightStop: true,
  spadeThreeBeatsJoker: true,
  exchange: true,
  bankruptcy: true,
  rounds: 3,
  wheels: 2,
};

/** Wheels in play under these rules; rules stored before the card existed count as 0. */
export function wheelCount(rules: { wheels?: number }): number {
  return rules.wheels ?? 0;
}

export interface Pile {
  cards: Card[];
  count: number;
  rank: number;
  by: PlayerId;
}

export interface PendingGive {
  from: PlayerId;
  to: PlayerId;
  count: number;
}

export type Phase = 'exchange' | 'play' | 'roundEnd' | 'matchEnd';

export interface MatchState {
  rules: Rules;
  /** Seat order. */
  players: PlayerId[];
  /** 1-based. */
  round: number;
  phase: Phase;
  hands: Record<PlayerId, Card[]>;
  turn: PlayerId | null;
  pile: Pile | null;
  /** Consecutive passes since the last play. */
  passCount: number;
  revolution: boolean;
  /** Players who emptied their hand this round, in order. */
  finished: PlayerId[];
  bankrupt: PlayerId | null;
  pendingGives: PendingGive[];
  /** Placement of the previous round (first = tycoon). */
  prevPlacement: PlayerId[] | null;
  /** Placement of the current round once it has ended. */
  placement: PlayerId[] | null;
  scores: Record<PlayerId, number>;
  history: PlayerId[][];
  /**
   * Ids of the cards played openly this round, in order, plus the discarded hand of a bankrupt player. Public knowledge (everybody
   * watched them go by); absent in states stored by older versions.
   */
  seen?: string[];
}

export type Action =
  | { type: 'play'; player: PlayerId; cardIds: string[] }
  | { type: 'pass'; player: PlayerId }
  | { type: 'give'; player: PlayerId; cardIds: string[] };

export type TrickEndReason = 'allPassed' | 'eightStop' | 'spadeThree' | 'wheelStop';

export type GameEvent =
  | { type: 'played'; player: PlayerId; cards: Card[] }
  | { type: 'passed'; player: PlayerId }
  /** A Wheel was played; always followed by `trickCleared` with reason 'wheelStop' unless the round ended. */
  | { type: 'wheelStop'; player: PlayerId }
  | { type: 'trickCleared'; reason: TrickEndReason; lead: PlayerId }
  | { type: 'revolution'; active: boolean }
  | { type: 'finished'; player: PlayerId; place: number }
  | { type: 'bankrupt'; player: PlayerId }
  | { type: 'gave'; from: PlayerId; to: PlayerId; count: number }
  | { type: 'playStarted'; lead: PlayerId }
  | { type: 'roundEnded'; placement: PlayerId[] }
  | { type: 'matchEnded'; standings: PlayerId[] };

export type ErrorCode =
  | 'wrongPhase'
  | 'notYourTurn'
  | 'cardNotInHand'
  | 'invalidSet'
  | 'wrongCount'
  | 'tooWeak'
  | 'cannotPassOnLead'
  | 'nothingToGive'
  | 'wheelNotTradable';

export type Result =
  | { ok: true; state: MatchState; events: GameEvent[] }
  | { ok: false; error: ErrorCode };

/** Random source returning a float in [0, 1). The server injects a crypto-backed one. */
export type Rng = () => number;

export interface PlayerView {
  you: PlayerId;
  rules: Rules;
  round: number;
  phase: Phase;
  turn: PlayerId | null;
  hand: Card[];
  players: {
    id: PlayerId;
    cardCount: number;
    title: Title | null;
    place: number | null;
    bankrupt: boolean;
    score: number;
  }[];
  pile: Pile | null;
  revolution: boolean;
  /** What you still have to hand over in the exchange phase. */
  yourGive: { to: PlayerId; count: number } | null;
  waitingForGives: PlayerId[];
  placement: PlayerId[] | null;
  /**
   * Card tracker: cards played face-up this round, counted per rank (3..15, 16 = joker, 17 = Wheel).
   * A joker played as a wild counts as a joker. Cards moved in the exchange are not included.
   * The hand a bankrupt player has to throw away counts as seen too.
   */
  seen: Record<number, number>;
  /** How many cards of each rank the deck holds under these rules; remaining = deckCounts - seen. */
  deckCounts: Record<number, number>;
}
