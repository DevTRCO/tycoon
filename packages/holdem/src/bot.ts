import { cardCode, seededRng } from './cards';
import { evaluateCodes } from './evaluator';
import type { Action, Card, LegalActions, PlayerView, Rng } from './types';

/**
 * The computer player. It is fair: it decides from its own `PlayerView` alone, so it knows its two
 * cards, the board, the bets and the stacks, and nothing about other hands or the deck.
 * One strength, three temperaments.
 */
export type BotStyle = 'tight' | 'loose' | 'tricky';
export const BOT_STYLES = ['tight', 'loose', 'tricky'] as const satisfies readonly BotStyle[];

/** A stable style for a seat id, so a computer player keeps its temperament for a match. */
export function botStyleFor(id: string): BotStyle {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return BOT_STYLES[(h >>> 0) % BOT_STYLES.length]!;
}

interface Temper {
  /** Added to the preflop score a hand needs. */
  open: number;
  /** Equity a call needs above the pot odds. */
  callMargin: number;
  /** Chance to bet with nothing when checked to. */
  bluff: number;
  /** Chance to check or just call a very strong hand. */
  trap: number;
  /** Chance to raise as a bluff. */
  bluffRaise: number;
}

const TEMPERS: Record<BotStyle, Temper> = {
  tight: { open: 0.5, callMargin: 0.06, bluff: 0.06, trap: 0.05, bluffRaise: 0.01 },
  loose: { open: -1.5, callMargin: 0.01, bluff: 0.14, trap: 0.05, bluffRaise: 0.03 },
  tricky: { open: -0.5, callMargin: 0.03, bluff: 0.18, trap: 0.3, bluffRaise: 0.07 },
};

/**
 * Chance to win (ties count as shares) with `hole` on `board` against `opponents` random hands,
 * by Monte Carlo over `iterations` deals drawn with `rng`.
 */
export function estimateEquity(
  hole: readonly Card[],
  board: readonly Card[],
  opponents: number,
  iterations: number,
  rng: Rng,
): number {
  const used = new Uint8Array(52);
  const mine = new Int8Array(7);
  const theirs = new Int8Array(7);
  mine[0] = cardCode(hole[0]!);
  mine[1] = cardCode(hole[1]!);
  used[mine[0]] = 1;
  used[mine[1]] = 1;
  const known = board.length;
  for (let i = 0; i < known; i++) {
    const c = cardCode(board[i]!);
    mine[2 + i] = c;
    theirs[2 + i] = c;
    used[c] = 1;
  }
  const deck = new Int8Array(52 - 2 - known);
  let n = 0;
  for (let c = 0; c < 52; c++) if (!used[c]) deck[n++] = c;
  const missing = 5 - known;
  const need = Math.min(n, missing + 2 * opponents);
  const opps = Math.floor((need - missing) / 2);
  let score = 0;
  for (let it = 0; it < iterations; it++) {
    for (let k = 0; k < need; k++) {
      const j = k + Math.floor(rng() * (n - k));
      const t = deck[k]!;
      deck[k] = deck[j]!;
      deck[j] = t;
    }
    for (let k = 0; k < missing; k++) {
      mine[2 + known + k] = deck[k]!;
      theirs[2 + known + k] = deck[k]!;
    }
    const my = evaluateCodes(mine, 7);
    let ties = 0;
    let lost = false;
    for (let o = 0; o < opps; o++) {
      theirs[0] = deck[missing + 2 * o]!;
      theirs[1] = deck[missing + 2 * o + 1]!;
      const v = evaluateCodes(theirs, 7);
      if (v > my) {
        lost = true;
        break;
      }
      if (v === my) ties++;
    }
    if (!lost) score += 1 / (ties + 1);
  }
  return iterations > 0 ? score / iterations : 0;
}

/**
 * Starting hand score after Bill Chen: about -1 (seven deuce) to 20 (aces).
 * 12 and up is a premium hand, 9 a good one, 6 playable in late position.
 */
export function preflopScore(hole: readonly Card[]): number {
  const a = Math.max(hole[0]!.rank, hole[1]!.rank);
  const b = Math.min(hole[0]!.rank, hole[1]!.rank);
  const points = (r: number) => (r === 14 ? 10 : r === 13 ? 8 : r === 12 ? 7 : r === 11 ? 6 : r / 2);
  let score = points(a);
  if (a === b) return Math.max(5, score * 2);
  if (hole[0]!.suit === hole[1]!.suit) score += 2;
  const gap = a - b - 1;
  score -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && a < 12) score += 1;
  return Math.ceil(score);
}

function mix(seed: number, view: PlayerView): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  const add = (n: number) => {
    h = Math.imul(h ^ (n >>> 0), 0x85ebca6b);
    h = (h ^ (h >>> 13)) >>> 0;
  };
  add(view.handNo);
  add(view.board.length);
  add(view.pot);
  add(view.currentBet);
  for (const c of view.hole) add(cardCode(c) + 1);
  return h;
}

/** Turns a wish into a legal action. */
class Moves {
  constructor(
    private readonly legal: LegalActions,
    private readonly unit: number,
  ) {}

  passive(): Action {
    return this.legal.canCheck ? { type: 'check' } : { type: 'fold' };
  }

  call(): Action {
    return this.legal.canCall ? { type: 'call' } : this.passive();
  }

  allIn(): Action {
    return this.legal.canAllIn ? { type: 'allIn' } : this.call();
  }

  /** Bet or raise to about `to` chips in front; all-in when that takes most of the stack anyway. */
  raiseTo(to: number): Action {
    const l = this.legal;
    if (!l.canBet && !l.canRaise) return this.call();
    const min = l.canBet ? l.minBet : l.minRaiseTo;
    let amount = Math.round(to / this.unit) * this.unit;
    amount = Math.max(min, Math.min(l.maxRaiseTo, amount));
    const stack = l.maxRaiseTo - l.bet;
    if (amount >= l.maxRaiseTo || amount - l.bet >= stack * 0.7) return { type: 'allIn' };
    return l.canBet ? { type: 'bet', amount } : { type: 'raise', amount };
  }
}

interface Spot {
  view: PlayerView;
  legal: LegalActions;
  temper: Temper;
  rng: Rng;
  moves: Moves;
  bb: number;
  stack: number;
  /** Opponents still in the hand. */
  opponents: number;
  /** 0 = first to act after the flop, 1 = the button or the last seat before it. */
  position: number;
}

function preflop(s: Spot): Action {
  const { view, legal, temper, rng, moves, bb } = s;
  const score = preflopScore(view.hole);
  const total = s.stack + legal.bet;
  const stackBb = total / bb;
  const toCall = legal.callAmount;
  const raised = legal.currentBet > bb;
  const headsUp = s.opponents === 1;
  const late = s.position >= 0.75;

  if (stackBb <= 12) {
    // Short stack: push or fold.
    if (!raised) {
      let need = stackBb <= 5 ? 4 : stackBb <= 8 ? 6 : 7.5;
      if (late) need -= 1.5;
      if (headsUp) need -= 2;
      need += temper.open * 0.5;
      if (score >= need) return moves.allIn();
      if (legal.canCheck) return { type: 'check' };
      // Completing the small blind for a fraction of the pot.
      if (toCall * 5 <= legal.pot && score >= 4 && stackBb > 6) return moves.call();
      return moves.passive();
    }
    let need = stackBb <= 5 ? 6 : stackBb <= 8 ? 8 : 9;
    if (headsUp) need -= 1.5;
    if (toCall * 4 <= legal.pot) need = Math.min(need, 3);
    if (score >= need) return score >= 10 || legal.callIsAllIn || toCall * 3 >= s.stack ? moves.allIn() : moves.call();
    return moves.passive();
  }

  if (!raised) {
    const seats = s.opponents + 1;
    let need = 6 + 3.5 * (1 - s.position) * Math.min(1, (seats - 2) / 5) + temper.open;
    if (headsUp) need = 4 + temper.open;
    if (score >= need) {
      const limpers = Math.max(0, view.seats.filter((p) => p.inHand && !p.folded && p.id !== view.you && p.bet >= bb).length - 1);
      const size = (2.2 + rng() * 0.8 + limpers) * bb;
      // Now and then a big hand just calls to trap.
      if (score >= 14 && rng() < temper.trap && legal.canCall) return moves.call();
      return moves.raiseTo(size);
    }
    if (legal.canCheck) return { type: 'check' };
    if (toCall <= bb / 2 && score >= 3) return moves.call();
    if (toCall <= bb && score >= need - 2 && temper.open < 0) return moves.call();
    return moves.passive();
  }

  // Facing a raise.
  const callBb = toCall / bb;
  const share = toCall / Math.max(1, s.stack);
  if (score >= 16 || (score >= 12 && legal.currentBet <= 12 * bb)) {
    if (rng() < temper.trap && score >= 16 && share < 0.2) return moves.call();
    return moves.raiseTo(legal.currentBet * 3);
  }
  let need = callBb <= 3 ? 7 : callBb <= 6 ? 8 : callBb <= 12 ? 9.5 : callBb <= 25 ? 11 : 13;
  // Closing the action for a good price.
  if (toCall * 3 <= legal.pot) need -= 2;
  if (late) need -= 0.5;
  need += temper.open * 0.5;
  if (share > 0.35) need = Math.max(need, 11);
  if (score >= need) return moves.call();
  if (legal.canRaise && rng() < temper.bluffRaise && view.hole.some((c) => c.rank === 14) && callBb <= 4) {
    return moves.raiseTo(legal.currentBet * 3);
  }
  return moves.passive();
}

function postflop(s: Spot): Action {
  const { view, legal, temper, rng, moves } = s;
  const iterations = Math.max(200, Math.min(900, Math.floor(3000 / (s.opponents + 1))));
  const raw = estimateEquity(view.hole, view.board, s.opponents, iterations, rng);
  const pot = legal.pot;
  const toCall = legal.callAmount;
  const river = view.board.length === 5;
  const extra = Math.max(0, s.opponents - 1);

  if (toCall === 0) {
    const value = Math.max(0.45, 0.64 - 0.07 * extra);
    if (raw >= value) {
      if (raw >= 0.85 && !river && rng() < temper.trap) return { type: 'check' };
      return moves.raiseTo(legal.bet + pot * (0.5 + rng() * 0.3));
    }
    if (raw >= value - 0.14) {
      if (rng() < 0.25 + 0.3 * s.position) return moves.raiseTo(legal.bet + pot * (0.3 + rng() * 0.2));
      return moves.passive();
    }
    if (legal.canBet && rng() < temper.bluff * (extra === 0 ? 1 : 0.35) * (0.6 + 0.8 * s.position)) {
      return moves.raiseTo(legal.bet + pot * (0.45 + rng() * 0.25));
    }
    return moves.passive();
  }

  // A bet says something about the hand behind it: a random hand is too kind an opponent.
  const before = Math.max(1, pot - toCall);
  const pressure = Math.min(1.2, toCall / before);
  const equity = raw * (1 - 0.2 * pressure) - (legal.currentBet > 2 * toCall ? 0.03 : 0);
  const odds = toCall / (pot + toCall);
  const strong = Math.max(0.6, 0.8 - 0.05 * extra);
  if (equity >= strong && legal.canRaise) {
    if (rng() < temper.trap && !river) return moves.call();
    return moves.raiseTo(legal.currentBet + (pot + toCall) * (0.6 + rng() * 0.4));
  }
  let margin = temper.callMargin;
  if (toCall >= s.stack * 0.4) margin += 0.05;
  if (equity >= odds + margin) return moves.call();
  if (legal.canRaise && !river && toCall * 2 <= before && rng() < temper.bluffRaise) {
    return moves.raiseTo(legal.currentBet + (pot + toCall) * 0.75);
  }
  return moves.passive();
}

/**
 * The action a computer player takes in this view. Deterministic: the same view, seed and style
 * give the same action. Always legal. Call it only when it is this player's turn (`view.legal` is
 * set); otherwise it answers with a fold, which the engine rejects.
 */
export function chooseAction(view: PlayerView, rngSeed: number, style: BotStyle = 'tight'): Action {
  const legal = view.legal;
  const me = view.seats.find((p) => p.id === view.you);
  if (!legal || !me || view.hole.length < 2) return { type: 'fold' };
  const rng = seededRng(mix(rngSeed, view));
  const bb = view.blinds.big;
  const opponents = Math.max(1, view.seats.filter((p) => p.inHand && !p.folded && p.id !== me.id).length);
  // Seats in the hand in the order they act after the flop.
  const n = view.seats.length;
  const order: number[] = [];
  for (let k = 1; k <= n; k++) {
    const p = view.seats[(view.button + k) % n]!;
    if (p.inHand && !p.folded) order.push(p.seat);
  }
  const at = order.indexOf(me.seat);
  const spot: Spot = {
    view,
    legal,
    temper: TEMPERS[style] ?? TEMPERS.tight,
    rng,
    moves: new Moves(legal, Math.max(1, view.blinds.small)),
    bb,
    stack: me.stack,
    opponents,
    position: order.length > 1 && at >= 0 ? at / (order.length - 1) : 1,
  };
  return view.board.length === 0 ? preflop(spot) : postflop(spot);
}
