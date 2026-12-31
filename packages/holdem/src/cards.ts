import type { Card, Rng, Suit } from './types';

export const SUITS: readonly Suit[] = ['S', 'H', 'D', 'C'];
const LABELS: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const NAMES: Record<number, [string, string]> = {
  2: ['two', 'twos'],
  3: ['three', 'threes'],
  4: ['four', 'fours'],
  5: ['five', 'fives'],
  6: ['six', 'sixes'],
  7: ['seven', 'sevens'],
  8: ['eight', 'eights'],
  9: ['nine', 'nines'],
  10: ['ten', 'tens'],
  11: ['jack', 'jacks'],
  12: ['queen', 'queens'],
  13: ['king', 'kings'],
  14: ['ace', 'aces'],
};

export function rankLabel(rank: number): string {
  return LABELS[rank] ?? String(rank);
}

/** "king" or "kings". */
export function rankName(rank: number, plural = false): string {
  return NAMES[rank]?.[plural ? 1 : 0] ?? String(rank);
}

/** The 52 cards in a fixed order. */
export function buildDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank++) deck.push({ id: `${suit}${rankLabel(rank)}`, rank, suit });
  }
  return deck;
}

/** Parses ids like "S2", "D10", "HK", "CA". Mainly for tests and tooling. */
export function card(id: string): Card {
  const suit = id[0] as Suit;
  const label = id.slice(1);
  const named = Object.entries(LABELS).find(([, l]) => l === label);
  const rank = named ? Number(named[0]) : Number(label);
  if (!SUITS.includes(suit) || !Number.isInteger(rank) || rank < 2 || rank > 14) {
    throw new Error(`Unknown card id: ${id}`);
  }
  return { id, rank, suit };
}

/** Parses "SA HK D10". */
export function cards(ids: string): Card[] {
  return ids.split(/\s+/).filter(Boolean).map(card);
}

export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    // Clamped: a generator that answers exactly 1 must not reach past the end.
    const j = Math.min(i, Math.max(0, Math.floor(rng() * (i + 1))));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** 0..51: (rank - 2) * 4 + suit index. The evaluator and the computer player work on these. */
export function cardCode(c: Card): number {
  return (c.rank - 2) * 4 + SUITS.indexOf(c.suit);
}

export function cardFromCode(code: number): Card {
  const rank = (code >> 2) + 2;
  const suit = SUITS[code & 3]!;
  return { id: `${suit}${rankLabel(rank)}`, rank, suit };
}

/** Small seeded generator (mulberry32) for tests, simulations and the computer player. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
