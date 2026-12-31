import { describe, expect, it } from 'vitest';
import { holdemRatingDeltas } from '../src/index';

describe('hold\'em rating', () => {
  it('falls evenly from the winner to the first player out', () => {
    expect(holdemRatingDeltas(['a', 'b'], ['a', 'b'])).toEqual({ a: 30, b: -30 });
    expect(holdemRatingDeltas(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual({ a: 30, b: 0, c: -30 });
    const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const deltas = holdemRatingDeltas(eight, eight);
    expect(eight.map((id) => deltas[id])).toEqual([30, 21, 13, 4, -4, -13, -21, -30]);
    expect(Object.values(deltas).reduce((x, y) => x + y, 0)).toBe(0);
  });

  it('rates humans only and halves a match against computer players', () => {
    expect(holdemRatingDeltas(['bot1', 'a', 'b', 'bot2'], ['a', 'b'])).toEqual({ a: 10, b: -10 });
    expect(holdemRatingDeltas(['a', 'bot1', 'bot2'], ['a'])).toEqual({ a: 15 });
    expect(holdemRatingDeltas(['bot1', 'bot2', 'a'], ['a', 'stranger'])).toEqual({ a: -15 });
    expect(holdemRatingDeltas(['a'], ['a'])).toEqual({});
  });
});
