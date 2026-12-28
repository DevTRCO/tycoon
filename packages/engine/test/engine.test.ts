import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULES,
  applyAction,
  buildDeck,
  card,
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

  it('deals all cards and lets the holder of the 3 of diamonds lead', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(1));
    const sizes = state.players.map((p) => state.hands[p]!.length).sort();
    expect(sizes).toEqual([13, 13, 14, 14]);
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
    expect(total).toBe(54);
    expect(state.pendingGives).toEqual([
      { from: 'a', to: 'd', count: 2 },
      { from: 'b', to: 'c', count: 1 },
    ]);
    // The beggar kept nothing stronger than what the tycoon received.
    const beggarBest = Math.max(...state.hands.d!.map((c) => c.rank));
    const tycoonTopTwo = state.hands.a!.map((c) => c.rank).sort((x, y) => y - x)[1]!;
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
    expect(sizes).toEqual([13, 13, 14, 14]);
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
