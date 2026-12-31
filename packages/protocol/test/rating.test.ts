import { describe, expect, it } from 'vitest';
import { START_RATING, parseLevel, parseMode, parseRounds, ratingDeltas, tierFor } from '../src/index';

describe('tierFor', () => {
  it('walks five tiers of three stars in steps of 100 from 700', () => {
    const names = ['Tellerwäscher', 'Händler', 'Bankier', 'Magnat', 'Tycoon'];
    for (let step = 0; step < 15; step++) {
      const rating = 700 + step * 100;
      for (const r of [rating, rating + 99]) {
        const tier = tierFor(r);
        expect(tier.name).toBe(names[Math.floor(step / 3)]);
        expect(tier.stars).toBe((step % 3) + 1);
        expect(tier.maxStars).toBe(3);
        expect(tier.next).toBe(step === 14 ? null : rating + 100);
        expect(tier.floor).toBe(step === 0 ? 0 : rating);
      }
    }
    expect(new Set([700, 1000, 1300, 1600, 1900].map((r) => tierFor(r).id)).size).toBe(5);
  });

  it('puts new players at the first star of the second tier', () => {
    expect(tierFor(START_RATING)).toEqual({ id: 'merchant', name: 'Händler', stars: 1, maxStars: 3, floor: 1000, next: 1100 });
  });

  it('clamps at both ends', () => {
    expect(tierFor(0)).toMatchObject({ name: 'Tellerwäscher', stars: 1, floor: 0, next: 800 });
    expect(tierFor(699)).toMatchObject({ name: 'Tellerwäscher', stars: 1 });
    expect(tierFor(-50)).toMatchObject({ name: 'Tellerwäscher', stars: 1 });
    expect(tierFor(2100)).toMatchObject({ name: 'Tycoon', stars: 3, floor: 2100, next: null });
    expect(tierFor(99_999)).toMatchObject({ name: 'Tycoon', stars: 3, next: null });
  });
});

describe('ratingDeltas', () => {
  const placement = ['a', 'b', 'c', 'd'];
  it('gives +30/+12/-12/-30 by place to humans only', () => {
    expect(ratingDeltas(placement, placement)).toEqual({ a: 30, b: 12, c: -12, d: -30 });
    expect(ratingDeltas(placement, ['b', 'd'])).toEqual({ b: 12, d: -30 });
    expect(ratingDeltas(placement, [])).toEqual({});
  });

  it('halves toward zero against bots only', () => {
    expect(ratingDeltas(placement, ['a'])).toEqual({ a: 15 });
    expect(ratingDeltas(placement, ['b'])).toEqual({ b: 6 });
    expect(ratingDeltas(placement, ['c'])).toEqual({ c: -6 });
    expect(ratingDeltas(placement, ['d'])).toEqual({ d: -15 });
  });

  it('ignores ids that did not play and sums to zero among four humans', () => {
    expect(ratingDeltas(placement, ['a', 'ghost'])).toEqual({ a: 15 });
    expect(Object.values(ratingDeltas(placement, placement)).reduce((x, y) => x + y, 0)).toBe(0);
  });
});

describe('table settings', () => {
  it('parse with safe defaults', () => {
    expect([parseMode('ranked'), parseMode('solo'), parseMode('friends'), parseMode(null), parseMode('x')]).toEqual([
      'ranked', 'solo', 'friends', 'friends', 'friends',
    ]);
    // One strength only: old links and stored tables with easy, normal or hard all map to it.
    expect([parseLevel('easy'), parseLevel('normal'), parseLevel('hard'), parseLevel(null), parseLevel('god'), parseLevel()]).toEqual(Array(6).fill('ultra'));
    expect([parseRounds('1'), parseRounds(1), parseRounds('3'), parseRounds(null), parseRounds('2'), parseRounds('')]).toEqual([1, 1, 3, 3, 3, 3]);
  });
});
