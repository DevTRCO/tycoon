/** Rating and tiers. */

export const START_RATING = 1000;

export interface Tier {
  id: string;
  name: string;
  /** 1..maxStars within the tier. */
  stars: number;
  maxStars: number;
  /** Rating at which the current star starts (0 for the very first one). */
  floor: number;
  /** Rating needed for the next star; null at the top. */
  next: number | null;
}

const TIERS = [
  { id: 'dishwasher', name: 'Tellerwäscher' },
  { id: 'merchant', name: 'Händler' },
  { id: 'banker', name: 'Bankier' },
  { id: 'magnate', name: 'Magnat' },
  { id: 'tycoon', name: 'Tycoon' },
] as const;
const STARS_PER_TIER = 3;
const STEP = 100;
const FIRST_STEP_AT = 700;
const STEPS = TIERS.length * STARS_PER_TIER;

/** Five tiers of three stars; one star per 100 rating from 700 upward. Below 700 is the first star. */
export function tierFor(rating: number): Tier {
  const value = Number.isFinite(rating) ? rating : START_RATING;
  const step = Math.min(STEPS - 1, Math.max(0, Math.floor((value - FIRST_STEP_AT) / STEP)));
  const tier = TIERS[Math.floor(step / STARS_PER_TIER)]!;
  return {
    id: tier.id,
    name: tier.name,
    stars: (step % STARS_PER_TIER) + 1,
    maxStars: STARS_PER_TIER,
    floor: step === 0 ? 0 : FIRST_STEP_AT + step * STEP,
    next: step === STEPS - 1 ? null : FIRST_STEP_AT + (step + 1) * STEP,
  };
}

// Lives next to the payout table so that the database package can use it too.
export { ratingDeltas } from '@tycoon/engine';
