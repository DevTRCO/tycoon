import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULES,
  applyAction,
  WHEEL_RANK,
  analyzeSet,
  beats,
  buildDeck,
  card,
  deckCounts,
  rankLabel,
  shuffle,
  sortHand,
  strength,
  chooseBotAction,
  createMatch,
  legalPlays,
  payout,
  standings,
  startNextRound,
  titlesFor,
  viewFor,
  type Action,
  type ErrorCode,
  type GameEvent,
  type MatchState,
  type Rng,
  type Rules,
} from '../src/index';

function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds a table in the play phase with exactly the given hands; the first player is on turn. */
function table(
  hands: Record<string, string[]>,
  overrides: Partial<MatchState> = {},
  rules: Partial<Rules> = {},
): MatchState {
  const players = Object.keys(hands);
  return {
    rules: { ...DEFAULT_RULES, ...rules },
    players,
    round: 1,
    phase: 'play',
    hands: Object.fromEntries(players.map((p) => [p, hands[p]!.map(card)])),
    turn: players[0]!,
    pile: null,
    passCount: 0,
    revolution: false,
    finished: [],
    bankrupt: null,
    pendingGives: [],
    prevPlacement: null,
    placement: null,
    scores: Object.fromEntries(players.map((p) => [p, 0])),
    history: [],
    ...overrides,
  };
}

function ok(state: MatchState, action: Action): { state: MatchState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`Expected success, got ${result.error}`);
  return result;
}

function err(state: MatchState, action: Action): ErrorCode {
  const result = applyAction(state, action);
  if (result.ok) throw new Error('Expected an error');
  return result.error;
}

const play = (player: string, ...cardIds: string[]): Action => ({ type: 'play', player, cardIds });
const pass = (player: string): Action => ({ type: 'pass', player });

describe('deck and deal', () => {
  it('has 54 unique cards with two jokers', () => {
    const deck = buildDeck(2);
    expect(deck).toHaveLength(54);
    expect(new Set(deck.map((c) => c.id)).size).toBe(54);
  });

  it('has 56 unique cards with two jokers and two Wheels', () => {
    const deck = buildDeck(2, 2);
    expect(deck).toHaveLength(56);
    expect(new Set(deck.map((c) => c.id)).size).toBe(56);
    expect(deck.filter((c) => c.rank === WHEEL_RANK)).toEqual([card('W1'), card('W2')]);
    expect(card('W1')).toEqual({ id: 'W1', rank: 17, suit: null });
  });

  it('deals all cards and lets the holder of the 3 of diamonds lead', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(1));
    const sizes = state.players.map((p) => state.hands[p]!.length).sort();
    expect(sizes).toEqual([14, 14, 14, 14]);
    expect(state.hands[state.turn!]!.some((c) => c.id === 'D3')).toBe(true);
  });

  it('rejects wrong player counts', () => {
    expect(() => createMatch({ players: ['a', 'b'] }, seeded(1))).toThrow();
  });
});

describe('playing cards', () => {
  const start = () =>
    table({ a: ['S5', 'H5', 'D9', 'CK'], b: ['S7', 'H7', 'D4', 'C2'], c: ['S6', 'HQ', 'DQ'] });

  it('validates turn, ownership, sets, count and strength', () => {
    const s = start();
    expect(err(s, play('b', 'S7'))).toBe('notYourTurn');
    expect(err(s, play('a', 'S7'))).toBe('cardNotInHand');
    expect(err(s, play('a', 'S5', 'D9'))).toBe('invalidSet');
    expect(err(s, pass('a'))).toBe('cannotPassOnLead');

    const afterPair = ok(s, play('a', 'S5', 'H5')).state;
    expect(afterPair.turn).toBe('b');
    expect(err(afterPair, play('b', 'C2'))).toBe('wrongCount');

    const afterSeven = ok(ok(s, play('a', 'D9')).state, play('b', 'C2')).state;
    expect(err(afterSeven, play('c', 'HQ'))).toBe('tooWeak');
  });

  it('does not mutate the previous state', () => {
    const s = start();
    const snapshot = JSON.stringify(s);
    ok(s, play('a', 'S5', 'H5'));
    expect(JSON.stringify(s)).toBe(snapshot);
  });

  it('gives the lead back to the last player after everybody else passed', () => {
    let s = ok(start(), play('a', 'CK')).state;
    s = ok(s, pass('b')).state;
    expect(s.pile).not.toBeNull();
    const result = ok(s, pass('c'));
    expect(result.state.pile).toBeNull();
    expect(result.state.turn).toBe('a');
    expect(result.events).toContainEqual({ type: 'trickCleared', reason: 'allPassed', lead: 'a' });
  });

  it('allows a player to come back into a trick after passing', () => {
    let s = ok(start(), play('a', 'D9')).state;
    s = ok(s, pass('b')).state;
    s = ok(s, play('c', 'HQ')).state;
    s = ok(s, pass('a')).state;
    s = ok(s, play('b', 'C2')).state;
    expect(s.pile?.by).toBe('b');
  });
});

describe('jokers', () => {
  it('act as wild cards in sets and as the strongest single', () => {
    const s = table({ a: ['S9', 'JK1', 'D4'], b: ['SK', 'HK', 'C5'], c: ['JK2', 'H3', 'C3'] });
    const afterPair = ok(s, play('a', 'S9', 'JK1')).state;
    expect(afterPair.pile).toMatchObject({ count: 2, rank: 9 });
    const afterKings = ok(afterPair, play('b', 'SK', 'HK')).state;
    expect(err(afterKings, play('c', 'H3', 'C3'))).toBe('tooWeak');
  });

  it('stay on top during a revolution', () => {
    const s = table(
      { a: ['S3', 'D7'], b: ['JK1', 'C5'], c: ['H4', 'C9'] },
      { revolution: true, pile: { cards: [card('H9')], count: 1, rank: 9, by: 'c' } },
    );
    // During a revolution a 3 beats a 9 ...
    const afterThree = ok(s, play('a', 'S3')).state;
    // ... and the joker still beats the 3.
    expect(ok(afterThree, play('b', 'JK1')).state.pile?.rank).toBe(16);
  });
});

describe('special rules', () => {
  it('four of a kind starts and ends a revolution', () => {
    const s = table({
      a: ['S6', 'H6', 'D6', 'C6', 'D9'],
      b: ['S4', 'H4', 'D4', 'JK1', 'CK'],
      c: ['S5', 'HQ'],
    });
    const first = ok(s, play('a', 'S6', 'H6', 'D6', 'C6'));
    expect(first.state.revolution).toBe(true);
    expect(first.events).toContainEqual({ type: 'revolution', active: true });
    // Fours are now stronger than sixes; three 4s plus a joker counter the revolution.
    const second = ok(first.state, play('b', 'S4', 'H4', 'D4', 'JK1'));
    expect(second.state.revolution).toBe(false);
  });

  it('can be switched off', () => {
    const s = table(
      { a: ['S6', 'H6', 'D6', 'C6', 'D9'], b: ['S4'], c: ['S5'] },
      {},
      { revolution: false },
    );
    expect(ok(s, play('a', 'S6', 'H6', 'D6', 'C6')).state.revolution).toBe(false);
  });

  it('an 8 ends the trick and the same player leads again', () => {
    const s = table({ a: ['S8', 'D9'], b: ['S7', 'CK'], c: ['S6', 'HQ'] });
    const result = ok(s, play('a', 'S8'));
    expect(result.state.pile).toBeNull();
    expect(result.state.turn).toBe('a');
    expect(result.events).toContainEqual({ type: 'trickCleared', reason: 'eightStop', lead: 'a' });
  });

  it('going out with an 8 passes the lead to the next player', () => {
    const s = table({ a: ['S8'], b: ['S7', 'CK'], c: ['S6', 'HQ'] });
    const result = ok(s, play('a', 'S8')).state;
    expect(result.finished).toEqual(['a']);
    expect(result.turn).toBe('b');
    expect(result.pile).toBeNull();
  });

  it('the 3 of spades beats a single joker, other 3s do not', () => {
    const s = table({ a: ['JK1', 'D9'], b: ['H3', 'CK'], c: ['S3', 'HQ'] });
    const afterJoker = ok(s, play('a', 'JK1')).state;
    expect(err(afterJoker, play('b', 'H3'))).toBe('tooWeak');
    const result = ok(ok(afterJoker, pass('b')).state, play('c', 'S3'));
    expect(result.state.turn).toBe('c');
    expect(result.events).toContainEqual({ type: 'trickCleared', reason: 'spadeThree', lead: 'c' });
  });
});

describe('finishing a round', () => {
  it('lets the next player lead when the finisher is not beaten', () => {
    const s = table({ a: ['C2'], b: ['S7', 'CK'], c: ['S6', 'HQ'], d: ['D5', 'D6'] });
    let state = ok(s, play('a', 'C2')).state;
    state = ok(ok(ok(state, pass('b')).state, pass('c')).state, pass('d')).state;
    expect(state.pile).toBeNull();
    expect(state.turn).toBe('b');
  });

  it('ranks players in finishing order and scores the round', () => {
    const s = table({ a: ['C2'], b: ['CA'], c: ['S6', 'HQ'] }, {}, { rounds: 1 });
    // a goes out with the 2, b and c cannot beat it, b leads and goes out too.
    let state = ok(s, play('a', 'C2')).state;
    state = ok(ok(state, pass('b')).state, pass('c')).state;
    const result = ok(state, play('b', 'CA'));
    expect(result.state.placement).toEqual(['a', 'b', 'c']);
    expect(result.state.scores).toEqual({ a: 2, b: 1, c: 0 });
    expect(result.state.phase).toBe('matchEnd');
    expect(result.events).toContainEqual({ type: 'matchEnded', standings: ['a', 'b', 'c'] });
  });

  it('counts the discarded hand of a bankrupt player as seen', () => {
    const s = table(
      { a: ['S4', 'S9', 'JK1'], b: ['C2'], c: ['S6', 'HQ'], d: ['D5', 'D7'] },
      { turn: 'b', round: 2, prevPlacement: ['a', 'b', 'c', 'd'], seen: [] },
    );
    const { state } = ok(s, play('b', 'C2'));
    expect(state.seen).toEqual(['C2', 'S4', 'S9', 'JK1']);
    const view = viewFor(state, 'c');
    expect(view.seen[4]).toBe(1);
    expect(view.seen[9]).toBe(1);
    expect(view.seen[16]).toBe(1);
    expect(view.seen[15]).toBe(1);
    // What is neither seen nor in a hand was never dealt at this table; of the dealt cards, seen + hands is everything.
    const held = Object.values(state.hands).flat().length;
    const seen = Object.values(view.seen).reduce((sum, n) => sum + n, 0);
    expect(seen + held).toBe(8);
  });

  it('keeps deckCounts - seen equal to the cards in hands through a whole match with bankruptcies', () => {
    let state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(7));
    let bankruptcies = 0;
    for (let step = 0; step < 5000 && state.phase !== 'matchEnd'; step++) {
      if (state.phase === 'roundEnd') {
        const next = startNextRound(state, seeded(step));
        if (!next.ok) throw new Error(next.error);
        state = next.state;
        continue;
      }
      const actor = state.phase === 'play' ? state.turn! : state.pendingGives[0]!.from;
      const result = applyAction(state, chooseBotAction(state, actor)!);
      if (!result.ok) throw new Error(result.error);
      if (result.events.some((e) => e.type === 'bankrupt')) bankruptcies += 1;
      state = result.state;
      if (state.phase !== 'play') continue;
      const view = viewFor(state, 'a');
      const held: Record<number, number> = {};
      for (const c of Object.values(state.hands).flat()) held[c.rank] = (held[c.rank] ?? 0) + 1;
      for (const rank of Object.keys(view.deckCounts).map(Number)) {
        expect(view.deckCounts[rank]! - view.seen[rank]!, `rank ${rank} at step ${step}`).toBe(held[rank] ?? 0);
      }
    }
    expect(state.phase).toBe('matchEnd');
    expect(bankruptcies).toBeGreaterThan(0);
  });

  it('bankrupts the former tycoon when somebody else finishes first', () => {
    const s = table(
      { a: ['S4', 'S9'], b: ['C2'], c: ['S6', 'HQ'], d: ['D5', 'D7'] },
      { turn: 'b', round: 2, prevPlacement: ['a', 'b', 'c', 'd'] },
    );
    const result = ok(s, play('b', 'C2'));
    expect(result.state.bankrupt).toBe('a');
    expect(result.state.hands.a).toEqual([]);
    expect(result.state.turn).toBe('c');
    expect(result.events).toContainEqual({ type: 'bankrupt', player: 'a' });

    // c and d play it out; the bankrupt tycoon ends up last.
    let state = ok(ok(result.state, pass('c')).state, pass('d')).state;
    expect(state.turn).toBe('c');
    state = ok(state, play('c', 'S6')).state;
    state = ok(state, play('d', 'D7')).state;
    state = ok(state, play('c', 'HQ')).state;
    expect(state.placement).toEqual(['b', 'c', 'd', 'a']);
  });

  it('keeps the tycoon safe when they finish first again', () => {
    const s = table(
      { a: ['C2'], b: ['S4', 'S9'], c: ['S6', 'HQ'], d: ['D5', 'D7'] },
      { round: 2, prevPlacement: ['a', 'b', 'c', 'd'] },
    );
    expect(ok(s, play('a', 'C2')).state.bankrupt).toBeNull();
  });
});

describe('card exchange', () => {
  function secondRound(): MatchState {
    const ended = table(
      { a: [], b: [], c: [], d: [] },
      { phase: 'roundEnd', turn: null, placement: ['a', 'b', 'c', 'd'] },
    );
    const result = startNextRound(ended, seeded(7));
    if (!result.ok) throw new Error(result.error);
    return result.state;
  }

  it('moves the strongest cards up automatically', () => {
    const state = secondRound();
    expect(state.phase).toBe('exchange');
    const sizes = Object.fromEntries(state.players.map((p) => [p, state.hands[p]!.length]));
    const total = Object.values(sizes).reduce((x, y) => x + y, 0);
    expect(total).toBe(56);
    expect(state.pendingGives).toEqual([
      { from: 'a', to: 'd', count: 2 },
      { from: 'b', to: 'c', count: 1 },
    ]);
    // The beggar kept nothing stronger than what the tycoon received.
    // Wheels are not part of the exchange.
    const ranks = (p: string) => state.hands[p]!.filter((c) => c.rank !== WHEEL_RANK).map((c) => c.rank);
    const beggarBest = Math.max(...ranks('d'));
    const tycoonTopTwo = ranks('a').sort((x, y) => y - x)[1]!;
    expect(tycoonTopTwo).toBeGreaterThanOrEqual(beggarBest);
  });

  it('starts play with the beggar once the higher titles gave cards back', () => {
    let state = secondRound();
    expect(err(state, play('d', state.hands.d![0]!.id))).toBe('wrongPhase');
    expect(err(state, { type: 'give', player: 'd', cardIds: [] })).toBe('nothingToGive');
    expect(err(state, { type: 'give', player: 'a', cardIds: [state.hands.a![0]!.id] })).toBe(
      'wrongCount',
    );
    state = ok(state, chooseBotAction(state, 'a')!).state;
    expect(state.phase).toBe('exchange');
    state = ok(state, chooseBotAction(state, 'b')!).state;
    expect(state.phase).toBe('play');
    expect(state.turn).toBe('d');
    const sizes = state.players.map((p) => state.hands[p]!.length).sort();
    expect(sizes).toEqual([14, 14, 14, 14]);
  });
});

describe('the Wheel', () => {
  const wheelsIn = (state: MatchState, p: string) => state.hands[p]!.filter((c) => c.rank === WHEEL_RANK).length;
  const holders = (state: MatchState) => state.players.filter((p) => wheelsIn(state, p) > 0);

  it('is on by default, labelled W and sorted to the left of the hand', () => {
    expect(DEFAULT_RULES.wheels).toBe(2);
    expect(rankLabel(WHEEL_RANK)).toBe('W');
    expect(sortHand(['JK1', 'S2', 'W1', 'H3', 'D9'].map(card)).map((c) => c.id)).toEqual(['W1', 'H3', 'D9', 'S2', 'JK1']);
    expect(() => createMatch({ players: ['a', 'b', 'c'], rules: { wheels: 3 } }, seeded(1))).toThrow();
    expect(() => createMatch({ players: ['a', 'b', 'c'], rules: { wheels: -1 } }, seeded(1))).toThrow();
    expect(() => createMatch({ players: ['a', 'b', 'c'], rules: { wheels: 1.5 } }, seeded(1))).toThrow();
  });

  it.each([3, 4, 5])('never deals two Wheels to one of %i players', (playerCount) => {
    const players = ['a', 'b', 'c', 'd', 'e'].slice(0, playerCount);
    let swapped = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const state = createMatch({ players }, seeded(seed));
      const all = Object.values(state.hands).flat();
      expect(all).toHaveLength(56);
      expect(new Set(all.map((c) => c.id)).size).toBe(56);
      expect(holders(state)).toHaveLength(2);
      for (const p of players) {
        expect(wheelsIn(state, p)).toBeLessThanOrEqual(1);
        expect(state.hands[p]).toEqual(sortHand(state.hands[p]!));
      }
      const sizes = players.map((p) => state.hands[p]!.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      // Same seed, same deal.
      expect(createMatch({ players }, seeded(seed)).hands).toEqual(state.hands);

      // The plain deal of the same shuffle: where it put both Wheels in one hand, a swap happened.
      const deck = shuffle(buildDeck(2, 2), seeded(seed));
      const seat = deck.flatMap((c, i) => (c.rank === WHEEL_RANK ? [i % playerCount] : []));
      if (seat[0] === seat[1]) swapped += 1;
    }
    expect(swapped).toBeGreaterThan(20);
  });

  it('keeps one Wheel per player in later rounds too', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const ended = table(
        { a: [], b: [], c: [], d: [] },
        { phase: 'roundEnd', turn: null, placement: ['a', 'b', 'c', 'd'] },
      );
      const next = startNextRound(ended, seeded(seed));
      if (!next.ok) throw new Error(next.error);
      expect(holders(next.state)).toHaveLength(2);
    }
  });

  it('is legal as a lead and on top of any pile', () => {
    const hands = { a: ['W1', 'D9', 'C4'], b: ['S7', 'CK', 'C5'], c: ['S6', 'HQ', 'C8'] };
    const piles: Record<string, string[]> = {
      single: ['H5'],
      pair: ['HK', 'DK'],
      triple: ['HA', 'DA', 'CA'],
      quad: ['H10', 'D10', 'C10', 'S10'],
      two: ['S2'],
      joker: ['JK1'],
      'two jokers': ['JK1', 'JK2'],
    };
    for (const revolution of [false, true]) {
      const lead = table(hands, { revolution });
      expect(legalPlays(lead, 'a').map((cards) => cards.map((c) => c.id))).toContainEqual(['W1']);
      expect(ok(lead, play('a', 'W1')).state.turn).toBe('a');

      for (const ids of Object.values(piles)) {
        const cards = ids.map(card);
        const pile = { cards, ...analyzeSet(cards)!, by: 'c' };
        const s = table(hands, { revolution, pile, passCount: 1 });
        expect(beats([card('W1')], pile, revolution, s.rules)).toBe(true);
        expect(legalPlays(s, 'a').map((x) => x.map((c) => c.id))).toContainEqual(['W1']);
        const result = ok(s, play('a', 'W1'));
        expect(result.state.pile).toBeNull();
        expect(result.state.passCount).toBe(0);
        expect(result.state.turn).toBe('a');
        // No revolution starts or ends because of a Wheel.
        expect(result.state.revolution).toBe(revolution);
        expect(result.events).toEqual([
          { type: 'played', player: 'a', cards: [card('W1')] },
          { type: 'wheelStop', player: 'a' },
          { type: 'trickCleared', reason: 'wheelStop', lead: 'a' },
        ]);
      }
    }
  });

  it('only offers plays the engine accepts when a Wheel is in the hand', () => {
    const s = table(
      { a: ['W1', 'S3', 'H9', 'D9', 'JK1'], b: ['C5', 'C6'], c: ['C7', 'C9'] },
      { pile: { cards: [card('HK'), card('DK')], count: 2, rank: 13, by: 'c' } },
    );
    const plays = legalPlays(s, 'a').map((cards) => cards.map((c) => c.id));
    expect(plays).toContainEqual(['W1']);
    expect(plays.filter((ids) => ids.includes('W1'))).toEqual([['W1']]);
    for (const ids of plays) expect(applyAction(s, play('a', ...ids)).ok).toBe(true);
    // Not on somebody else's turn.
    expect(legalPlays(s, 'b')).toEqual([]);
    expect(err(s, play('b', 'C5'))).toBe('notYourTurn');
  });

  it('is never part of a set and never wild', () => {
    const s = table({ a: ['W1', 'W2', 'D9', 'H9', 'JK1'], b: ['S7', 'CK'], c: ['S6', 'HQ'] });
    expect(err(s, play('a', 'W1', 'D9'))).toBe('invalidSet');
    expect(err(s, play('a', 'W1', 'D9', 'H9'))).toBe('invalidSet');
    expect(err(s, play('a', 'W1', 'JK1'))).toBe('invalidSet');
    expect(err(s, play('a', 'W1', 'W2'))).toBe('invalidSet');
    expect(analyzeSet([card('W1')])).toEqual({ count: 1, rank: 17 });
    expect(analyzeSet([card('W1'), card('D9')])).toBeNull();
    const pair = table(
      { a: ['W1', 'D9', 'H9'], b: ['S7', 'CK'], c: ['S6', 'HQ'] },
      { pile: { cards: [card('H5'), card('D5')], count: 2, rank: 5, by: 'c' } },
    );
    expect(err(pair, play('a', 'W1', 'D9'))).toBe('invalidSet');
    expect(typeof strength(WHEEL_RANK, true)).toBe('number');
  });

  it('counts as an ordinary card played: it leaves the hand and shows up in the tracker', () => {
    const s = table({ a: ['W1', 'D9'], b: ['S7', 'CK'], c: ['S6', 'HQ'] }, { seen: [] });
    const before = viewFor(s, 'b');
    expect(before.deckCounts[17]).toBe(2);
    expect(before.seen[17]).toBe(0);
    expect(Object.keys(before.seen)).toEqual(Object.keys(before.deckCounts));
    const after = ok(s, play('a', 'W1')).state;
    expect(after.hands.a!.map((c) => c.id)).toEqual(['D9']);
    for (const viewer of ['a', 'b', 'c']) expect(viewFor(after, viewer).seen[17]).toBe(1);
  });

  it('going out with a Wheel passes the lead to the next player', () => {
    const s = table(
      { a: ['S4', 'S9'], b: ['W1'], c: ['S6', 'HQ'], d: ['D5', 'D7'] },
      { turn: 'b', pile: { cards: [card('S2')], count: 1, rank: 15, by: 'a' } },
    );
    const result = ok(s, play('b', 'W1'));
    expect(result.state.finished).toEqual(['b']);
    expect(result.state.pile).toBeNull();
    expect(result.state.turn).toBe('c');
    expect(result.events).toEqual([
      { type: 'played', player: 'b', cards: [card('W1')] },
      { type: 'wheelStop', player: 'b' },
      { type: 'finished', player: 'b', place: 1 },
      { type: 'trickCleared', reason: 'wheelStop', lead: 'c' },
    ]);
    // Same as going out with an 8.
    const eight = ok(table({ a: ['S4', 'S9'], b: ['S8'], c: ['S6', 'HQ'], d: ['D5'] }, { turn: 'b' }), play('b', 'S8'));
    expect(eight.state.turn).toBe(result.state.turn);
  });

  it('ends the round, bankrupts and scores like any other last card', () => {
    const last = table({ a: ['W1'], b: ['CA'] , c: [] }, { finished: ['c'] }, { rounds: 1 });
    const done = ok(last, play('a', 'W1'));
    expect(done.state.placement).toEqual(['c', 'a', 'b']);
    expect(done.state.scores).toEqual({ c: 2, a: 1, b: 0 });
    expect(done.state.phase).toBe('matchEnd');
    expect(done.events.map((e) => e.type)).toEqual(['played', 'wheelStop', 'finished', 'roundEnded', 'matchEnded']);

    const tycoon = table(
      { a: ['S4', 'S9'], b: ['W2'], c: ['S6', 'HQ'], d: ['D5', 'D7'] },
      { turn: 'b', round: 2, prevPlacement: ['a', 'b', 'c', 'd'] },
    );
    const result = ok(tycoon, play('b', 'W2')).state;
    expect(result.bankrupt).toBe('a');
    expect(result.turn).toBe('c');
  });

  it('never changes hands in the exchange', () => {
    let checked = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const ended = () =>
        table({ a: [], b: [], c: [], d: [] }, { phase: 'roundEnd', turn: null, placement: ['a', 'b', 'c', 'd'] });
      // The same deal without an exchange shows who was dealt the Wheels.
      const plain = startNextRound({ ...ended(), rules: { ...DEFAULT_RULES, exchange: false } }, seeded(seed));
      const next = startNextRound(ended(), seeded(seed));
      if (!plain.ok || !next.ok) throw new Error('deal failed');
      let state = next.state;
      expect(state.phase).toBe('exchange');
      expect(holders(state)).toEqual(holders(plain.state));

      for (const giver of ['a', 'b']) {
        const wheel = state.hands[giver]!.find((c) => c.rank === WHEEL_RANK);
        if (!wheel) continue;
        checked += 1;
        const count = state.pendingGives.find((g) => g.from === giver)!.count;
        const others = state.hands[giver]!.filter((c) => c !== wheel).slice(0, count - 1);
        const give: Action = { type: 'give', player: giver, cardIds: [wheel.id, ...others.map((c) => c.id)] };
        expect(err(state, give)).toBe('wheelNotTradable');
      }
      while (state.phase === 'exchange') {
        const giver = state.pendingGives[0]!.from;
        state = ok(state, chooseBotAction(state, giver, seed % 2 ? 'hard' : 'normal')!).state;
      }
      expect(holders(state)).toEqual(holders(plain.state));
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('skips a Wheel when the beggar hands over the strongest cards', () => {
    // Find deals where the beggar holds a Wheel: it stays, the two best other cards go.
    let found = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const ended = () =>
        table({ a: [], b: [], c: [], d: [] }, { phase: 'roundEnd', turn: null, placement: ['a', 'b', 'c', 'd'] });
      const plain = startNextRound({ ...ended(), rules: { ...DEFAULT_RULES, exchange: false } }, seeded(seed));
      const next = startNextRound(ended(), seeded(seed));
      if (!plain.ok || !next.ok) throw new Error('deal failed');
      const before = plain.state.hands.d!;
      if (!before.some((c) => c.rank === WHEEL_RANK)) continue;
      found += 1;
      const expected = before
        .filter((c) => c.rank !== WHEEL_RANK)
        .sort((x, y) => y.rank - x.rank || x.id.localeCompare(y.id))
        .slice(0, 2)
        .map((c) => c.id);
      const after = new Set(next.state.hands.d!.map((c) => c.id));
      expect(before.filter((c) => !after.has(c.id)).map((c) => c.id).sort()).toEqual(expected.sort());
      expect(next.state.hands.d!).toHaveLength(12);
    }
    expect(found).toBeGreaterThan(20);
  });

  it('hides the Wheels of the other players', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(3));
    const [first, second] = holders(state);
    const outsider = state.players.find((p) => p !== first && p !== second)!;
    const serialized = JSON.stringify(viewFor(state, outsider));
    expect(serialized).not.toContain('"W1"');
    expect(serialized).not.toContain('"W2"');
    expect(serialized).not.toContain('"rank":17');
    expect(JSON.stringify(viewFor(state, first!))).not.toContain(`"${state.hands[second!]!.find((c) => c.rank === 17)!.id}"`);
  });
});

describe('without Wheels', () => {
  it('wheels: 0 is the 54-card game, dealt exactly as before', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const state = createMatch({ players: ['a', 'b', 'c', 'd'], rules: { wheels: 0 } }, seeded(seed));
      const all = Object.values(state.hands).flat();
      expect(all).toHaveLength(54);
      expect(all.some((c) => c.rank === WHEEL_RANK)).toBe(false);
      expect(state.players.map((p) => state.hands[p]!.length).sort()).toEqual([13, 13, 14, 14]);
      // The deal the engine made before the card existed: shuffle the 54 cards, deal round-robin.
      const deck = shuffle(buildDeck(2), seeded(seed));
      state.players.forEach((p, seat) => {
        expect(state.hands[p]).toEqual(sortHand(deck.filter((_, i) => i % 4 === seat)));
      });
      expect(legalPlays(state, state.turn!).flat().some((c) => c.rank === WHEEL_RANK)).toBe(false);
    }
    expect(deckCounts({ ...DEFAULT_RULES, wheels: 0 })[17]).toBe(0);
    expect(viewFor(createMatch({ players: ['a', 'b', 'c'], rules: { wheels: 0 } }, seeded(1)), 'a').seen[17]).toBe(0);
  });

  it('treats matches stored before the rule existed as wheels: 0', () => {
    const { wheels: _dropped, ...oldRules } = DEFAULT_RULES;
    const stored = createMatch({ players: ['a', 'b', 'c', 'd'], rules: { wheels: 0 } }, seeded(5));
    let state = { ...stored, rules: oldRules as Rules };
    expect(viewFor(state, 'a').deckCounts[17]).toBe(0);
    const rng = seeded(9);
    let steps = 0;
    while (state.phase !== 'matchEnd') {
      if (++steps > 5000) throw new Error('did not finish');
      if (state.phase === 'roundEnd') {
        const next = startNextRound(state, rng);
        if (!next.ok) throw new Error(next.error);
        state = next.state;
        expect(Object.values(state.hands).flat()).toHaveLength(54);
        continue;
      }
      const actor = state.phase === 'exchange' ? state.pendingGives[0]!.from : state.turn!;
      state = ok(state, chooseBotAction(state, actor, 'hard')!).state;
    }
    expect(state.history).toHaveLength(3);
    expect('wheels' in state.rules).toBe(false);
  });
});

describe('titles, standings and payout', () => {
  it('assigns titles by placement', () => {
    expect(titlesFor(['a', 'b', 'c', 'd'])).toEqual({
      a: 'tycoon',
      b: 'rich',
      c: 'poor',
      d: 'beggar',
    });
    expect(titlesFor(['a', 'b', 'c'])).toEqual({ a: 'tycoon', b: 'commoner', c: 'beggar' });
  });

  it('breaks score ties by the most recent round', () => {
    const s = table(
      { a: [], b: [], c: [] },
      { scores: { a: 3, b: 3, c: 0 }, history: [['a', 'b', 'c'], ['b', 'a', 'c']] },
    );
    expect(standings(s)).toEqual(['b', 'a', 'c']);
  });

  it('splits the pot 55/30/15/0 and sums to zero', () => {
    const net = payout(1000, ['a', 'b', 'c', 'd']);
    expect(net).toEqual({ a: 1200, b: 200, c: -400, d: -1000 });
    const odd = payout(33, ['a', 'b', 'c', 'd']);
    expect(Object.values(odd).reduce((x, y) => x + y, 0)).toBe(0);
  });
});

describe('player view', () => {
  it('shows the own hand but only card counts of the others', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(3));
    const view = viewFor(state, 'a');
    expect(view.hand).toEqual(state.hands.a);
    const serialized = JSON.stringify(view);
    for (const other of ['b', 'c', 'd']) {
      for (const c of state.hands[other]!) {
        expect(serialized).not.toContain(`"${c.id}"`);
      }
    }
    expect(view.players.map((p) => p.cardCount)).toEqual(
      state.players.map((p) => state.hands[p]!.length),
    );
  });
});

describe('legal plays', () => {
  it('only offers plays the engine accepts, and at least one when leading', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(11));
    const lead = state.turn!;
    const plays = legalPlays(state, lead);
    expect(plays.length).toBeGreaterThan(0);
    for (const cards of plays) {
      expect(applyAction(state, play(lead, ...cards.map((c) => c.id))).ok).toBe(true);
    }
  });

  it('offers the 3 of spades against a single joker', () => {
    const s = table(
      { a: ['S3', 'H3', 'D9'], b: ['C5', 'C6'], c: ['C7', 'C9'] },
      { pile: { cards: [card('JK1')], count: 1, rank: 16, by: 'c' } },
    );
    expect(legalPlays(s, 'a').map((cards) => cards.map((c) => c.id))).toEqual([['S3']]);
  });
});

describe('full matches with bots', () => {
  it.each([3, 4, 5])('always finish with %i players', (playerCount) => {
    const players = ['a', 'b', 'c', 'd', 'e'].slice(0, playerCount);
    for (let seed = 1; seed <= 150; seed++) {
      const rng = seeded(seed * 31 + playerCount);
      let state = createMatch({ players }, rng);
      let steps = 0;
      while (state.phase !== 'matchEnd') {
        if (++steps > 5000) throw new Error(`Match ${seed} did not finish`);
        if (state.phase === 'roundEnd') {
          const next = startNextRound(state, rng);
          if (!next.ok) throw new Error(next.error);
          state = next.state;
          continue;
        }
        const actor =
          state.phase === 'exchange' ? state.pendingGives[0]!.from : (state.turn as string);
        const action = chooseBotAction(state, actor);
        if (!action) throw new Error(`Bot had no action in phase ${state.phase}`);
        state = ok(state, action).state;

        const inPlay = [
          ...Object.values(state.hands).flat(),
          ...(state.pile?.cards ?? []),
        ].map((c) => c.id);
        expect(new Set(inPlay).size).toBe(inPlay.length);
      }
      expect(state.history).toHaveLength(3);
      for (const placement of state.history) {
        expect([...placement].sort()).toEqual([...players].sort());
      }
      const perRound = (playerCount * (playerCount - 1)) / 2;
      expect(Object.values(state.scores).reduce((x, y) => x + y, 0)).toBe(perRound * 3);
      expect(Object.values(payout(100, standings(state))).reduce((x, y) => x + y, 0)).toBe(0);
    }
  });
});
