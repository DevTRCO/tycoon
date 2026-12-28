import type { PlayerId } from './types';

/** Share of the pot per final place, in percent. */
const SHARES: Record<number, number[]> = {
  3: [65, 35, 0],
  4: [55, 30, 15, 0],
  5: [50, 27, 15, 8, 0],
};

/**
 * Net chip change per player for a finished match. Everybody pays the ante into
 * the pot; the pot is split by final standing. Always sums to zero.
 */
export function payout(ante: number, standing: PlayerId[]): Record<PlayerId, number> {
  const shares = SHARES[standing.length];
  if (!shares) throw new Error(`No payout table for ${standing.length} players`);
  if (!Number.isInteger(ante) || ante < 0) throw new Error('Ante must be a non-negative integer');
  const pot = ante * standing.length;
  const wins = shares.map((share) => Math.floor((pot * share) / 100));
  wins[0] = wins[0]! + (pot - wins.reduce((a, b) => a + b, 0));
  return Object.fromEntries(standing.map((p, i) => [p, wins[i]! - ante]));
}
