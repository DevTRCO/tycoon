import { JOKER_RANK, type Card, type Rng, type Suit } from './types';

const SUITS: Suit[] = ['S', 'H', 'D', 'C'];
const LABELS: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' };

export function rankLabel(rank: number): string {
  if (rank === JOKER_RANK) return 'Joker';
  return LABELS[rank] ?? String(rank);
}

export function isJoker(card: Card): boolean {
  return card.rank === JOKER_RANK;
}

export function buildDeck(jokers: number): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (let rank = 3; rank <= 15; rank++) {
      deck.push({ id: `${suit}${rankLabel(rank)}`, rank, suit });
    }
  }
  for (let i = 1; i <= jokers; i++) {
    deck.push({ id: `JK${i}`, rank: JOKER_RANK, suit: null });
  }
  return deck;
}

/** Parses ids like "S3", "D10", "HK", "C2", "JK1". Mainly for tests and tooling. */
export function card(id: string): Card {
  if (id.startsWith('JK')) return { id, rank: JOKER_RANK, suit: null };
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

/** Strength of a rank; jokers stay on top during a revolution. */
export function strength(rank: number, revolution: boolean): number {
  if (rank === JOKER_RANK) return JOKER_RANK;
  return revolution ? 18 - rank : rank;
}

export function sortHand(hand: Card[]): Card[] {
  return [...hand].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
}
