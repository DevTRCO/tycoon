export type Suit = 'S' | 'H' | 'D' | 'C';

/**
 * rank: 2..10, J=11, Q=12, K=13, A=14. The id is suit plus label ("S2", "D10", "HK", "CA"),
 * the same form the Tycoon cards use, so the shared card rendering can draw them.
 */
export interface Card {
  id: string;
  rank: number;
  suit: Suit;
}

export type PlayerId = string;

/** Random source returning a float in [0, 1). The server injects a crypto-backed one. */
export type Rng = () => number;

export interface BlindLevel {
  small: number;
  big: number;
}

export interface Settings {
  /** Chips every seat starts the match with. */
  startingStack: number;
  /** Blind schedule; the last level stays for the rest of the match. */
  levels: BlindLevel[];
  /** The level rises after this many hands. */
  handsPerLevel: number;
  /**
   * Big blind ante: the big blind posts one extra big blind as an ante for the whole table.
   * The blind is paid first, the ante from what is left. The ante is dead money in the main pot.
   */
  bigBlindAnte: boolean;
  /** Later players at a showdown throw away a losing hand unseen. Off: every hand at a showdown is shown. */
  autoMuck: boolean;
}

export type Street = 'preflop' | 'flop' | 'turn' | 'river';

/**
 * waiting: no hand dealt yet. betting: a hand is running and `hand.turn` has to act.
 * handEnd: the hand is settled, `lastHand` holds the outcome, `startHand` deals the next one.
 * matchEnd: one player holds all chips.
 */
export type Phase = 'waiting' | 'betting' | 'handEnd' | 'matchEnd';

export interface SeatState {
  id: PlayerId;
  stack: number;
  /** Lost all chips. The seat stays where it is (the button may land on it). */
  out: boolean;
  /** 1-based final place once known. */
  place: number | null;
}

/** One seat's part in the running hand. */
export interface HandSeat {
  hole: Card[];
  folded: boolean;
  allIn: boolean;
  /** Chips put in on the current street. */
  bet: number;
  /** Chips put in during the whole hand, without a big blind ante. */
  total: number;
  /** Stack before blinds were posted. */
  startStack: number;
  /** `currentBet` at the moment of this seat's last voluntary action on this street; null if it has not acted. */
  actedAt: number | null;
  /** Hole cards are face up for everybody. */
  shown: boolean;
  mucked: boolean;
  last: ActionKind | null;
}

export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise';

export interface HandState {
  street: Street;
  /** Cards still to deal; the next card is the last element. */
  deck: Card[];
  burned: Card[];
  board: Card[];
  /** Indexed like `MatchState.seats`; null for seats that are not dealt in. */
  seats: (HandSeat | null)[];
  /** Seat index that has to act, null while nothing is to decide. */
  turn: number | null;
  /** Highest bet of the current street that has to be matched. */
  currentBet: number;
  /** Size of the last full bet or raise on this street; the minimum raise goes this much above `currentBet`. */
  lastRaiseSize: number;
  /** Seat of the last bet or raise on this street. */
  aggressor: number | null;
  /** Big blind ante lying in the main pot. */
  ante: number;
  blinds: BlindLevel;
  /** Every remaining hand is face up and the board is run out without betting. */
  runout: boolean;
}

export interface Pot {
  amount: number;
  /** Players who can win it. */
  eligible: PlayerId[];
}

export type HandCategory =
  | 'highCard'
  | 'pair'
  | 'twoPair'
  | 'threeOfAKind'
  | 'straight'
  | 'flush'
  | 'fullHouse'
  | 'fourOfAKind'
  | 'straightFlush'
  | 'royalFlush';

export interface HandRank {
  /** Comparable strength: a higher value wins, equal values split. Suits never count. */
  value: number;
  category: HandCategory;
  /**
   * The ranks that decide the hand, most important first: for a full house [trips, pair],
   * for two pair [high pair, low pair, kicker], for a straight [top card] (5 for the wheel),
   * for a flush or high card all five ranks.
   */
  ranks: number[];
  /** The five cards played, most important first. */
  cards: Card[];
  /** Plain English, for example "Full house, kings over fours". */
  name: string;
}

export interface PotResult {
  amount: number;
  eligible: PlayerId[];
  winners: { player: PlayerId; amount: number }[];
}

/** Outcome of the last finished hand. Public: it holds only cards that were shown. */
export interface HandResult {
  handNo: number;
  board: Card[];
  pots: PotResult[];
  /** Hands tabled at the showdown or in an all-in runout. Empty when everybody else folded. */
  shown: { player: PlayerId; cards: Card[]; hand: HandRank | null }[];
  mucked: PlayerId[];
  /** Stack after the hand minus stack before it, per player dealt in. */
  net: Record<PlayerId, number>;
  /** Players who lost their last chips in this hand, with their final place. */
  busted: { player: PlayerId; place: number }[];
}

export interface MatchState {
  settings: Settings;
  /** Seat order, clockwise. Fixed for the whole match. */
  seats: SeatState[];
  phase: Phase;
  /** 1-based number of the current or last hand; 0 before the first. */
  handNo: number;
  /** Index into `settings.levels`. */
  level: number;
  /** Seat index of the button. It may be a seat whose player is out (dead button). */
  button: number;
  /** Seat index of the small blind position; null before the first hand. The player there may be out (dead small blind). */
  sbSeat: number | null;
  /** Seat index of the big blind; null before the first hand. */
  bbSeat: number | null;
  hand: HandState | null;
  lastHand: HandResult | null;
  /** Players who are out, first out first. */
  bustOrder: PlayerId[];
  /** Final standings, winner first, once the match has ended. */
  standings: PlayerId[] | null;
}

/**
 * `amount` of a bet or raise is the total the player will have in front of them on this street
 * ("raise to"), not the chips added. 'allIn' puts in the whole stack, as a call, bet or raise.
 */
export type Action =
  | { type: 'fold' }
  | { type: 'check' }
  | { type: 'call' }
  | { type: 'bet'; amount: number }
  | { type: 'raise'; amount: number }
  | { type: 'allIn' };

export type ActionType = Action['type'];

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  /** Chips a call adds; 0 when there is nothing to call. Never more than the stack. */
  callAmount: number;
  /** The call takes the whole stack. */
  callIsAllIn: boolean;
  /** Nobody has bet on this street: 'bet' with an amount from `minBet` to `maxRaiseTo`. */
  canBet: boolean;
  minBet: number;
  /**
   * There is a bet and this player may raise it: 'raise' with an amount from `minRaiseTo` to `maxRaiseTo`.
   * False when a short all-in did not reopen the betting for this player, when the stack does not
   * go above the bet, or when nobody else has chips left to answer.
   */
  canRaise: boolean;
  /** Smallest legal "raise to". Equals `maxRaiseTo` when only an all-in is left. */
  minRaiseTo: number;
  /** Bet in front plus the whole stack: the all-in total for a bet or raise. */
  maxRaiseTo: number;
  /** 'allIn' is legal (as a call, bet or raise). */
  canAllIn: boolean;
  /** Highest bet on this street. */
  currentBet: number;
  /** What this player already has in front on this street. */
  bet: number;
  /** Chips in the middle including all bets on this street. */
  pot: number;
}

export type GameEvent =
  | {
      type: 'handStarted';
      handNo: number;
      level: number;
      blinds: BlindLevel;
      /** Seat indexes. */
      button: number;
      sbSeat: number | null;
      bbSeat: number;
      /** Players dealt in, in dealing order (first card to the seat left of the button). */
      players: PlayerId[];
    }
  | { type: 'levelUp'; level: number; blinds: BlindLevel }
  | { type: 'blindPosted'; player: PlayerId; kind: 'small' | 'big' | 'ante'; amount: number; allIn: boolean }
  /** Two cards each, face down. Carries no cards: every event is safe to send to everybody. */
  | { type: 'holeDealt'; players: PlayerId[] }
  | {
      type: 'action';
      player: PlayerId;
      action: ActionKind;
      /** Chips added by this action. */
      amount: number;
      /** The player's bet on this street afterwards. */
      to: number;
      allIn: boolean;
    }
  | { type: 'uncalledReturned'; player: PlayerId; amount: number }
  /** New board cards. `cards` are the ones just dealt, `board` is the whole board. */
  | { type: 'street'; street: 'flop' | 'turn' | 'river'; cards: Card[]; board: Card[] }
  /** Betting is over with cards to come: these hands are turned face up before the board is run out. */
  | { type: 'runout'; hands: { player: PlayerId; cards: Card[] }[] }
  | { type: 'shown'; player: PlayerId; cards: Card[]; hand: HandRank }
  | { type: 'mucked'; player: PlayerId }
  | { type: 'potAwarded'; index: number; amount: number; winners: { player: PlayerId; amount: number }[] }
  | { type: 'handEnded'; handNo: number; result: HandResult }
  | { type: 'busted'; player: PlayerId; place: number }
  | { type: 'matchEnded'; standings: PlayerId[] };

export type ErrorCode =
  | 'wrongPhase'
  | 'notInHand'
  | 'notYourTurn'
  | 'cannotCheck'
  | 'nothingToCall'
  | 'cannotBet'
  | 'cannotRaise'
  | 'badAmount'
  | 'betTooSmall'
  | 'raiseTooSmall'
  | 'notEnoughChips';

export type Result =
  | { ok: true; state: MatchState; events: GameEvent[] }
  | { ok: false; error: ErrorCode };

export interface PlayerViewSeat {
  id: PlayerId;
  /** Seat index. */
  seat: number;
  stack: number;
  out: boolean;
  place: number | null;
  /** Dealt into the current hand. */
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  /** Chips in front on this street. */
  bet: number;
  /** Chips put in during the whole hand. */
  total: number;
  /** Face up hole cards: your own, or anybody's once they are shown. Null while hidden or not dealt in. */
  hole: Card[] | null;
  /** The hole cards are face up for the whole table. */
  shown: boolean;
  mucked: boolean;
  /** Last action on this street. */
  last: ActionKind | null;
}

export interface PlayerView {
  /** Null for a spectator. */
  you: PlayerId | null;
  settings: Settings;
  phase: Phase;
  handNo: number;
  level: number;
  blinds: BlindLevel;
  /** Blinds of the next level, null on the last one. */
  nextBlinds: BlindLevel | null;
  /** Hands still played on this level, the current one included. */
  handsLeftOnLevel: number;
  /** Seat indexes. */
  button: number;
  sbSeat: number | null;
  bbSeat: number | null;
  street: Street | null;
  board: Card[];
  /** All chips in the middle, bets of this street included. */
  pot: number;
  /** Main pot first, then side pots, as they stand with the bets of this street. */
  pots: Pot[];
  currentBet: number;
  turn: PlayerId | null;
  seats: PlayerViewSeat[];
  /** Your hole cards; empty when you have none. */
  hole: Card[];
  /** Your best hand with the board so far, from the flop on. */
  yourHand: HandRank | null;
  /** What you may do; null when it is not your turn. */
  legal: LegalActions | null;
  runout: boolean;
  lastHand: HandResult | null;
  bustOrder: PlayerId[];
  standings: PlayerId[] | null;
}
