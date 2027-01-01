import type { PlayerId } from './types';

/** Rating won by the winner and lost by the last place of a ranked match. */
export const HOLDEM_RATING_SWING = 30;

/**
 * Change of the Hold'em rating for the humans of a finished ranked match. `standings` holds all
 * seats, winner first. The change falls evenly from +30 for the winner to -30 for the first player
 * out, at any table size from 2 to 8. Against computer players only (a single human) gains and
 * losses count half, rounded toward zero. This rating is separate from the Tycoon rating.
 */
export function holdemRatingDeltas(standings: PlayerId[], humans: PlayerId[]): Record<PlayerId, number> {
  const out: Record<PlayerId, number> = {};
  const n = standings.length;
  if (n < 2 || n > 8) return out;
  const real = new Set(humans.filter((id) => standings.includes(id)));
  const halve = real.size === 1;
  standings.forEach((id, place) => {
    if (!real.has(id)) return;
    const delta = Math.round(HOLDEM_RATING_SWING * (1 - (2 * place) / (n - 1)));
    // `|| 0` keeps a middle place at 0 rather than -0.
    out[id] = (halve ? Math.trunc(delta / 2) : delta) || 0;
  });
  return out;
}
