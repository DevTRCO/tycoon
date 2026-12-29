import type { Card, PlayerId, TrickEndReason } from '@tycoon/engine';

/** How a trick ended on screen. */
export type SweepReason = TrickEndReason;

/** Presentation timings in ms. The stage waits on these, the pile animates with them. */
export const T = {
  /** Flight of a played card including the slam and settle. */
  fly: 320,
  /** Delay between the cards of one multi-card play. */
  stagger: 34,
  /** How long a finished trick stays on the table before it is swept away. */
  hold: 420,
  sweep: 380,
  /** 8-stop and spade three: short hold, sharp cut. */
  cutHold: 170,
  cut: 250,
  /** The Wheel: the heap is spun off the table. */
  wheel: 460,
  /** Revolution beat; the palette flips at half time. */
  beat: 900,
  /** Pause before the round overlay opens over the last card. */
  roundEnd: 550,
} as const;

export const MAX_TRICK_PLAYS = 6;

export interface TrickPlay {
  key: string;
  by: PlayerId;
  cards: Card[];
}

/** Where a played card starts its flight, in viewport pixels. */
export interface Origin {
  x: number;
  y: number;
  /** Rendered card width at the origin. */
  w: number;
  /** Degrees. */
  rot: number;
  /** Starts face down and flips on the way (opponents). */
  flip: boolean;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Stable pseudo-random number in [-1, 1) from a string, so a card keeps its place across re-renders. */
export function seeded(text: string, salt: number): number {
  let h = 2166136261 ^ Math.imul(salt + 1, 0x9e3779b1);
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return ((h >>> 0) / 0x80000000) - 1;
}

/** Rotation of the play while it is the top of the pile: a slight tilt. */
export function topTilt(play: TrickPlay): number {
  return Math.round(seeded(play.key, 1) * 5 * 10) / 10;
}

/**
 * Pose of a play once it is covered: pushed down-left into the heap and turned away,
 * some nearly upside down. Offsets are in card widths / heights.
 */
export function heapPose(play: TrickPlay): { x: number; y: number; rot: number } {
  const a = seeded(play.key, 2);
  const b = seeded(play.key, 3);
  const c = seeded(play.key, 4);
  const sign = c < 0 ? -1 : 1;
  return {
    x: -0.5 + a * 0.5,
    y: 0.2 + b * 0.12,
    rot: Math.round(sign * (24 + Math.abs(c) * 150)),
  };
}

/** Resting place of card `i` of a play inside the play's own box (offsets in card widths). */
export function fanSlot(count: number, i: number): { x: number; y: number; rot: number } {
  const d = i - (count - 1) / 2;
  return { x: d * 0.4, y: Math.abs(d) * 0.025, rot: d * 4 };
}

/** Rotation in degrees currently applied to an element. */
export function angleOf(el: Element): number {
  const t = getComputedStyle(el).transform;
  const m = /^matrix\(([^,]+),([^,]+)/.exec(t);
  return m ? (Math.atan2(Number(m[2]), Number(m[1])) * 180) / Math.PI : 0;
}

interface Pose {
  x: number;
  y: number;
  r: number;
  s: number;
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Keyframes of a card flight: quick travel while lifted off the table, a hard slam and a tiny settle.
 * Sampled by hand so position, lift and the flip can each follow their own curve.
 */
export function flightFrames(from: Pose, to: Pose, flip: boolean): Keyframe[] {
  const TRAVEL = 0.68;
  const stops = [0, 0.06, 0.12, 0.18, 0.24, 0.3, 0.36, 0.44, 0.52, 0.6, TRAVEL, 0.84, 1];
  return stops.map((u) => {
    const t = Math.min(1, u / TRAVEL);
    const p = easeOut(t);
    const lift = 1 + 0.2 * Math.sin(Math.PI * Math.min(1, t * 1.02)) * (1 - t * 0.2);
    const squash = u <= TRAVEL ? 1 : u < 1 ? 0.955 : 1;
    const s = (from.s + (to.s - from.s) * p) * (u < TRAVEL ? lift : squash);
    const fx = flip ? Math.max(0.04, Math.abs(Math.cos(Math.PI * Math.min(1, u / 0.5)))) : 1;
    const x = from.x + (to.x - from.x) * p;
    const y = from.y + (to.y - from.y) * p;
    const r = from.r + (to.r - from.r) * p;
    return {
      offset: u,
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${r.toFixed(1)}deg) scale(${s.toFixed(3)}) scaleX(${fx.toFixed(3)})`,
    };
  });
}
