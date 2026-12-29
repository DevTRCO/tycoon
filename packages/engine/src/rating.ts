import type { PlayerId } from './types';

/** Rating change by final place, best first. */
const DELTAS: Record<number, number[]> = {
  3: [30, 0, -30],
  4: [30, 12, -12, -30],
  5: [30, 12, 0, -12, -30],
};

/**
 * Rating change for the humans of a finished ranked match. `placement` is the final
 * standing of all seats, best first. Against bots only (a single human) gains and
 * losses count half, rounded toward zero.
 */
export function ratingDeltas(placement: PlayerId[], humans: PlayerId[]): Record<PlayerId, number> {
  const table = DELTAS[placement.length];
  const out: Record<PlayerId, number> = {};
  if (!table) return out;
  const real = new Set(humans.filter((id) => placement.includes(id)));
  const halve = real.size === 1;
  placement.forEach((id, place) => {
    if (!real.has(id)) return;
    const delta = table[place]!;
    out[id] = halve ? Math.trunc(delta / 2) : delta;
  });
  return out;
}
