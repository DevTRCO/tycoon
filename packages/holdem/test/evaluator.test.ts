import { describe, expect, it } from 'vitest';
import { buildDeck, cardCode, cardFromCode, cards, compareHands, evaluate, evaluateCodes, seededRng, shuffle, type Card } from '../src/index';

// An independent, slow evaluator: rank every five card subset on its own.
function rankFive(five: Card[]): number[] {
  const ranks = five.map((c) => c.rank).sort((a, b) => b - a);
  const flush = five.every((c) => c.suit === five[0]!.suit);
  const distinct = [...new Set(ranks)];
  let straightTop = 0;
  if (distinct.length === 5) {
    if (ranks[0]! - ranks[4]! === 4) straightTop = ranks[0]!;
    else if (ranks.join(',') === '14,5,4,3,2') straightTop = 5;
  }
  const groups = distinct
    .map((r) => ({ r, n: ranks.filter((x) => x === r).length }))
    .sort((a, b) => b.n - a.n || b.r - a.r);
  const shape = groups.map((g) => g.n).join('');
  const byGroup = groups.map((g) => g.r);
  if (straightTop && flush) return [8, straightTop];
  if (shape === '41') return [7, ...byGroup];
  if (shape === '32') return [6, ...byGroup];
  if (flush) return [5, ...ranks];
  if (straightTop) return [4, straightTop];
  if (shape === '311') return [3, ...byGroup];
  if (shape === '221') return [2, ...byGroup];
  if (shape === '2111') return [1, ...byGroup];
  return [0, ...ranks];
}

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function bruteForce(hand: Card[]): number[] {
  let best: number[] | null = null;
  const n = hand.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) {
            const key = rankFive([hand[a]!, hand[b]!, hand[c]!, hand[d]!, hand[e]!]);
            if (!best || compareKeys(key, best) > 0) best = key;
          }
  return best!;
}

const value = (text: string) => evaluate(cards(text)).value;

describe('hand evaluator', () => {
  it('agrees with a brute force ranking of all five card subsets', () => {
    const rng = seededRng(2024);
    const deck = buildDeck();
    const seen: { key: number[]; value: number }[] = [];
    for (let i = 0; i < 30000; i++) {
      const size = i % 10 === 0 ? 5 : i % 10 === 1 ? 6 : 7;
      const hand = shuffle(deck, rng).slice(0, size);
      const key = bruteForce(hand);
      const rank = evaluate(hand);
      expect(Math.floor(rank.value / 2 ** 20)).toBe(key[0]);
      // The five cards named are a real subset with exactly that strength.
      expect(rank.cards).toHaveLength(5);
      expect(new Set(rank.cards.map((c) => c.id)).size).toBe(5);
      expect(rank.cards.every((c) => hand.some((h) => h.id === c.id))).toBe(true);
      expect(compareKeys(rankFive(rank.cards), key)).toBe(0);
      expect(evaluate(rank.cards).value).toBe(rank.value);
      seen.push({ key, value: rank.value });
    }
    // The order of any two hands is the same in both evaluators.
    for (let i = 1; i < seen.length; i++) {
      const a = seen[i - 1]!;
      const b = seen[i]!;
      expect(Math.sign(a.value - b.value)).toBe(Math.sign(compareKeys(a.key, b.key)));
    }
    const sorted = [...seen].sort((a, b) => a.value - b.value);
    for (let i = 1; i < sorted.length; i++) {
      expect(compareKeys(sorted[i - 1]!.key, sorted[i]!.key)).toBeLessThanOrEqual(0);
    }
  }, 60_000);

  it('ranks the categories in order', () => {
    const ladder = [
      'SA HK D9 C7 S4 H3 D2', // high card
      'SA HA D9 C7 S4 H3 D2', // pair
      'SA HA D9 C9 S4 H3 D2', // two pair
      'SA HA DA C9 S4 H3 D2', // three of a kind
      'S5 H6 D7 C8 S9 HA DA', // straight
      'S2 S6 S7 S9 SK HA DA', // flush
      'SA HA DA C9 S9 H3 D2', // full house
      'SA HA DA CA S9 H9 D9', // four of a kind
      'S5 S6 S7 S8 S9 HA DA', // straight flush
      'S10 SJ SQ SK SA HA DA', // royal flush
    ].map(value);
    for (let i = 1; i < ladder.length; i++) expect(ladder[i]!).toBeGreaterThan(ladder[i - 1]!);
  });

  it('names the hand and the cards used', () => {
    const royal = evaluate(cards('S10 SJ SQ SK SA HA DA'));
    expect(royal.category).toBe('royalFlush');
    expect(royal.name).toBe('Royal flush');
    expect(royal.cards.map((c) => c.id)).toEqual(['SA', 'SK', 'SQ', 'SJ', 'S10']);

    const full = evaluate(cards('SK HK DK C4 S4 H9 D2'));
    expect(full.category).toBe('fullHouse');
    expect(full.ranks).toEqual([13, 4]);
    expect(full.name).toBe('Full house, kings over fours');
    expect(full.cards.map((c) => c.rank)).toEqual([13, 13, 13, 4, 4]);

    const two = evaluate(cards('SK HK D6 C6 S4 H4 DA'));
    expect(two.category).toBe('twoPair');
    expect(two.ranks).toEqual([13, 6, 14]);
    expect(two.name).toBe('Two pair, kings and sixes');

    expect(evaluate(cards('S2 H2 D9 C7 S4 HJ DA')).name).toBe('Pair of twos');
    expect(evaluate(cards('S3 H2 D9 C7 S4 HJ DA')).name).toBe('High card ace');
    expect(evaluate(cards('S9 H9 D9 C9 S4 HJ DA')).ranks).toEqual([9, 14]);
    expect(evaluate(cards('S9 H9 D9 C5 S4 HJ DA')).ranks).toEqual([9, 14, 11]);
  });

  it('plays the wheel as a five high straight', () => {
    const wheel = evaluate(cards('SA H2 D3 C4 S5 HK DK'));
    expect(wheel.category).toBe('straight');
    expect(wheel.ranks).toEqual([5]);
    expect(wheel.name).toBe('Straight, five high');
    expect(wheel.cards.map((c) => c.rank)).toEqual([5, 4, 3, 2, 14]);
    // A six high straight beats it, and it beats three of a kind.
    expect(value('S2 H3 D4 C5 S6 HK DK')).toBeGreaterThan(wheel.value);
    expect(wheel.value).toBeGreaterThan(value('SK HK DK C4 S5 H9 D2'));
    // With a six as well the higher straight counts.
    expect(evaluate(cards('SA H2 D3 C4 S5 H6 DK')).ranks).toEqual([6]);
  });

  it('plays the ace high straight and no wrap around', () => {
    const broadway = evaluate(cards('S10 HJ DQ CK SA H2 D3'));
    expect(broadway.category).toBe('straight');
    expect(broadway.ranks).toEqual([14]);
    expect(broadway.name).toBe('Straight, ace high');
    for (const wrap of ['SQ HK DA C2 S3 H7 D9', 'SJ HQ DK CA S2 H7 D9', 'SK HA D2 C3 S4 H8 D9']) {
      expect(evaluate(cards(wrap)).category).toBe('highCard');
    }
  });

  it('finds a straight flush only in one suit and prefers the wheel flush over a higher straight', () => {
    // A straight and a flush, but not in the same five cards.
    const split = evaluate(cards('S5 S6 S7 S8 H9 SK D2'));
    expect(split.category).toBe('flush');
    expect(split.ranks).toEqual([13, 8, 7, 6, 5]);
    const steel = evaluate(cards('SA S2 S3 S4 S5 H6 D7'));
    expect(steel.category).toBe('straightFlush');
    expect(steel.ranks).toEqual([5]);
    expect(steel.cards.every((c) => c.suit === 'S')).toBe(true);
    // Six cards of a suit: the best five count.
    expect(evaluate(cards('S2 S4 S6 S8 S10 SQ HA')).ranks).toEqual([12, 10, 8, 6, 4]);
  });

  it('beats a straight with a flush and a flush with a full house', () => {
    expect(value('S2 S5 S7 S9 SJ H3 D4')).toBeGreaterThan(value('S10 HJ DQ CK SA H2 D3'));
    expect(value('S2 H2 D2 C3 S3 H9 DJ')).toBeGreaterThan(value('SA SK SQ SJ S9 H3 D4'));
  });

  it('orders full houses by the three of a kind first', () => {
    expect(value('S3 H3 D3 C2 S2 H9 DJ')).toBeGreaterThan(value('S2 H2 D2 CA SA H9 DJ'));
    expect(value('S3 H3 D3 CA SA H9 DJ')).toBeGreaterThan(value('S3 H3 D3 CK SK H9 DJ'));
    // Two sets of three: the higher one is the three of a kind.
    const two = evaluate(cards('S9 H9 D9 C4 S4 H4 DA'));
    expect(two.ranks).toEqual([9, 4]);
    // Three of a kind and two pairs: the higher pair fills it.
    expect(evaluate(cards('S9 H9 D9 C4 S4 HK DK')).ranks).toEqual([9, 13]);
  });

  it('compares kickers exactly', () => {
    const board = 'SA HA D9 C7 S4';
    expect(compareHands(cards(`${board} HK D2`), cards(`${board} HQ DJ`))).toBeGreaterThan(0);
    expect(compareHands(cards(`${board} HK D3`), cards(`${board} CK D2`))).toBe(0);
    expect(compareHands(cards(`${board} HK D8`), cards(`${board} CK D5`))).toBeGreaterThan(0);
    // Two pair: the fifth card decides.
    expect(compareHands(cards('SA HA D9 C9 S4 HK D2'), cards('SA HA D9 C9 S4 HQ DJ'))).toBeGreaterThan(0);
    // Three pairs: the third pair can be the kicker, but a higher side card wins.
    expect(evaluate(cards('SA HA D9 C9 S4 H4 DK')).ranks).toEqual([14, 9, 13]);
    expect(evaluate(cards('SA HA D9 C9 S4 H4 D3')).ranks).toEqual([14, 9, 4]);
    // Four of a kind on the board: the kicker decides.
    expect(compareHands(cards('S7 H7 D7 C7 S4 HK D2'), cards('S7 H7 D7 C7 S4 HQ DJ'))).toBeGreaterThan(0);
    // Flushes compare all five cards.
    expect(compareHands(cards('SA SK S9 S7 S3 H2 D2'), cards('SA SK S9 S7 S2 H3 D3'))).toBeGreaterThan(0);
  });

  it('lets both players play the board and never breaks a tie by suit', () => {
    const board = 'S10 HJ DQ CK SA';
    const a = evaluate(cards(`${board} H2 D3`));
    const b = evaluate(cards(`${board} C9 S9`));
    expect(a.value).toBe(b.value);
    expect(a.cards.map((c) => c.id).sort()).toEqual(cards(board).map((c) => c.id).sort());
    // The same five ranks in other suits are the same hand.
    expect(value('SA HK DQ CJ S9')).toBe(value('HA DK CQ SJ H9'));
    expect(value('SA SK SQ SJ S9')).toBe(value('HA HK HQ HJ H9'));
    // A higher card in the hand that does not make the best five changes nothing.
    expect(compareHands(cards('S8 H8 D8 C8 SA HK D2'), cards('S8 H8 D8 C8 SA HQ DJ'))).toBe(0);
  });

  it('works on card codes without objects', () => {
    const hand = cards('SK HK DK C4 S4 H9 D2');
    const codes = hand.map(cardCode);
    expect(evaluateCodes(codes)).toBe(evaluate(hand).value);
    expect(codes.map(cardFromCode)).toEqual(hand);
    expect(evaluateCodes(Int8Array.from([...codes, 0, 1]), 7)).toBe(evaluate(hand).value);
    expect(() => evaluate(cards('SK HK DK C4'))).toThrow();
  });
});
