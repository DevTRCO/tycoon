import { cardCode, rankName } from './cards';
import type { Card, HandCategory, HandRank } from './types';

// Lookup tables over 13-bit rank masks (bit 0 = deuce, bit 12 = ace).
const POP = new Uint8Array(8192);
/** Rank index of the top card of the best straight in the mask, or -1. The wheel has top card five (index 3). */
const STRAIGHT = new Int8Array(8192);
for (let m = 1; m < 8192; m++) POP[m] = POP[m >> 1]! + (m & 1);
for (let m = 0; m < 8192; m++) {
  let top = -1;
  for (let hi = 12; hi >= 4; hi--) {
    if (((m >> (hi - 4)) & 0x1f) === 0x1f) {
      top = hi;
      break;
    }
  }
  if (top < 0 && (m & 0x100f) === 0x100f) top = 3;
  STRAIGHT[m] = top;
}

const CAT_SHIFT = 20;

function hi(mask: number): number {
  return 31 - Math.clz32(mask);
}

/** The `count` highest ranks of the mask as nibbles (rank 2..14), most significant first, shifted to fill five places. */
function top(mask: number, count: number): number {
  let out = 0;
  let m = mask;
  for (let i = 0; i < count; i++) {
    const h = hi(m);
    out = (out << 4) | (h + 2);
    m ^= 1 << h;
  }
  return out;
}

/** Strength from one rank mask per suit. Exact for 5, 6 or 7 cards. */
function evaluateMasks(s0: number, s1: number, s2: number, s3: number): number {
  const any = s0 | s1 | s2 | s3;

  // With at most seven cards a flush rules out four of a kind and a full house.
  const fl = POP[s0]! >= 5 ? s0 : POP[s1]! >= 5 ? s1 : POP[s2]! >= 5 ? s2 : POP[s3]! >= 5 ? s3 : 0;
  if (fl) {
    const st = STRAIGHT[fl]!;
    if (st >= 0) return (8 << CAT_SHIFT) | ((st + 2) << 16);
    return (5 << CAT_SHIFT) | top(fl, 5);
  }

  const quads = s0 & s1 & s2 & s3;
  if (quads) {
    const q = hi(quads);
    const k = hi(any ^ (1 << q));
    return (7 << CAT_SHIFT) | ((q + 2) << 16) | ((k + 2) << 12);
  }

  const ge3 = (s0 & s1 & s2) | (s0 & s1 & s3) | (s0 & s2 & s3) | (s1 & s2 & s3);
  const ge2 = (s0 & s1) | (s0 & s2) | (s0 & s3) | (s1 & s2) | (s1 & s3) | (s2 & s3);
  if (ge3) {
    const t = hi(ge3);
    const rest = ge2 ^ (1 << t);
    if (rest) return (6 << CAT_SHIFT) | ((t + 2) << 16) | ((hi(rest) + 2) << 12);
  }

  const st = STRAIGHT[any]!;
  if (st >= 0) return (4 << CAT_SHIFT) | ((st + 2) << 16);

  if (ge3) {
    const t = hi(ge3);
    return (3 << CAT_SHIFT) | ((t + 2) << 16) | (top(any ^ (1 << t), 2) << 8);
  }
  if (ge2) {
    const p1 = hi(ge2);
    const lower = ge2 ^ (1 << p1);
    if (lower) {
      const p2 = hi(lower);
      const k = hi(any ^ (1 << p1) ^ (1 << p2));
      return (2 << CAT_SHIFT) | ((p1 + 2) << 16) | ((p2 + 2) << 12) | ((k + 2) << 8);
    }
    return (1 << CAT_SHIFT) | ((p1 + 2) << 16) | (top(any ^ (1 << p1), 3) << 4);
  }
  return top(any, 5);
}

/**
 * Strength of the best five card hand in 5 to 7 cards given as codes 0..51 (see `cardCode`).
 * A higher number wins, equal numbers tie. `count` limits how many entries of `codes` are read.
 */
export function evaluateCodes(codes: ArrayLike<number>, count: number = codes.length): number {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  for (let i = 0; i < count; i++) {
    const c = codes[i]!;
    const bit = 1 << (c >> 2);
    switch (c & 3) {
      case 0:
        s0 |= bit;
        break;
      case 1:
        s1 |= bit;
        break;
      case 2:
        s2 |= bit;
        break;
      default:
        s3 |= bit;
    }
  }
  return evaluateMasks(s0, s1, s2, s3);
}

const CATEGORIES: HandCategory[] = [
  'highCard',
  'pair',
  'twoPair',
  'threeOfAKind',
  'straight',
  'flush',
  'fullHouse',
  'fourOfAKind',
  'straightFlush',
];
/** How many cards of each deciding rank a category uses. */
const SHAPES: number[][] = [[1, 1, 1, 1, 1], [2, 1, 1, 1], [2, 2, 1], [3, 1, 1], [], [1, 1, 1, 1, 1], [3, 2], [4, 1], []];

function describe(category: HandCategory, r: number[]): string {
  const one = (i: number) => rankName(r[i]!);
  const many = (i: number) => rankName(r[i]!, true);
  switch (category) {
    case 'royalFlush':
      return 'Royal flush';
    case 'straightFlush':
      return `Straight flush, ${one(0)} high`;
    case 'fourOfAKind':
      return `Four of a kind, ${many(0)}`;
    case 'fullHouse':
      return `Full house, ${many(0)} over ${many(1)}`;
    case 'flush':
      return `Flush, ${one(0)} high`;
    case 'straight':
      return `Straight, ${one(0)} high`;
    case 'threeOfAKind':
      return `Three of a kind, ${many(0)}`;
    case 'twoPair':
      return `Two pair, ${many(0)} and ${many(1)}`;
    case 'pair':
      return `Pair of ${many(0)}`;
    default:
      return `High card ${one(0)}`;
  }
}

/** Category number 0 (high card) to 8 (straight flush) of a strength value. */
export function categoryOf(value: number): number {
  return value >> CAT_SHIFT;
}

/**
 * Best five card hand out of 5 to 7 cards, with the cards used and a readable name.
 * Compare two hands by `value`; use `evaluateCodes` where only the strength is needed.
 */
export function evaluate(hand: readonly Card[]): HandRank {
  if (hand.length < 5 || hand.length > 7) throw new Error('A hand is ranked from 5 to 7 cards');
  const value = evaluateCodes(hand.map(cardCode));
  const cat = value >> CAT_SHIFT;
  const nibbles = [16, 12, 8, 4, 0].map((s) => (value >> s) & 15);
  const sorted = [...hand].sort((a, b) => b.rank - a.rank);
  let ranks: number[];
  let used: Card[];
  if (cat === 4 || cat === 8) {
    const topRank = nibbles[0]!;
    ranks = [topRank];
    const run = [0, 1, 2, 3, 4].map((i) => (topRank - i === 1 ? 14 : topRank - i));
    let pool = sorted;
    if (cat === 8) {
      // The suit that holds all five cards of the run.
      const suit = sorted.find((c) => run.every((r) => sorted.some((o) => o.suit === c.suit && o.rank === r)))!.suit;
      pool = sorted.filter((c) => c.suit === suit);
    }
    used = run.map((r) => pool.find((c) => c.rank === r)!);
  } else if (cat === 5) {
    ranks = nibbles;
    const suit = sorted.find((c) => sorted.filter((o) => o.suit === c.suit).length >= 5)!.suit;
    used = sorted.filter((c) => c.suit === suit).slice(0, 5);
  } else {
    const shape = SHAPES[cat]!;
    ranks = nibbles.slice(0, shape.length);
    used = shape.flatMap((n, i) => sorted.filter((c) => c.rank === ranks[i]).slice(0, n));
  }
  const category: HandCategory = cat === 8 && ranks[0] === 14 ? 'royalFlush' : CATEGORIES[cat]!;
  return { value, category, ranks, cards: used, name: describe(category, ranks) };
}

/** Negative if a loses to b, 0 for a tie, positive if a wins. */
export function compareHands(a: readonly Card[], b: readonly Card[]): number {
  return evaluate(a).value - evaluate(b).value;
}
