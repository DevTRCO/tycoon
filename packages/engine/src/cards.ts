import { JOKER_RANK, WHEEL_RANK, type Card, type Rng, type Suit } from './types';

const SUITS: Suit[] = ['S', 'H', 'D', 'C'];
const LABELS: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' };

export function rankLabel(rank: number): string {
  if (rank === JOKER_RANK) return 'Joker';
  if (rank === WHEEL_RANK) return 'W';
  return LABELS[rank] ?? String(rank);
}

export function isJoker(card: Card): boolean {
  return card.rank === JOKER_RANK;
}

export function isWheel(card: Card): boolean {
  return card.rank === WHEEL_RANK;
}

export function buildDeck(jokers: number, wheels = 0): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (let rank = 3; rank <= 15; rank++) {
      deck.push({ id: `${suit}${rankLabel(rank)}`, rank, suit });
    }
  }
  for (let i = 1; i <= jokers; i++) {
    deck.push({ id: `JK${i}`, rank: JOKER_RANK, suit: null });
  }
  for (let i = 1; i <= wheels; i++) {
    deck.push({ id: `W${i}`, rank: WHEEL_RANK, suit: null });
  }
  return deck;
}

/** Parses ids like "S3", "D10", "HK", "C2", "JK1", "W1". Mainly for tests and tooling. */
export function card(id: string): Card {
  if (id.startsWith('JK')) return { id, rank: JOKER_RANK, suit: null };
  if (/^W\d+$/.test(id)) return { id, rank: WHEEL_RANK, suit: null };
  const suit = id[0] as Suit;
  const label = id.slice(1);
  const named = Object.entries(LABELS).find(([, l]) => l === label);
  const rank = named ? Number(named[0]) : Number(label);
  if (!SUITS.includes(suit) || !Number.isInteger(rank) || rank < 3 || rank > 15) {
    throw new Error(`Unknown card id: ${id}`);
  }
  return { id, rank, suit };
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Strength of a rank; jokers stay on top during a revolution. A Wheel is not compared by
 * strength at all (it is legal on anything and ends the trick): do not rely on its value.
 */
export function strength(rank: number, revolution: boolean): number {
  if (rank === WHEEL_RANK) return WHEEL_RANK;
  if (rank === JOKER_RANK) return JOKER_RANK;
  return revolution ? 18 - rank : rank;
}

export function sortHand(hand: Card[]): Card[] {
  // Wheels sit on the far left, jokers on the far right.
  const key = (c: Card) => (c.rank === WHEEL_RANK ? -1 : c.rank);
  return [...hand].sort((a, b) => key(a) - key(b) || a.id.localeCompare(b.id));
}
