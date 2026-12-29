import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULES,
  applyAction,
  card,
  chooseBotAction,
  createMatch,
  deckCounts,
  startNextRound,
  viewFor,
  type BotLevel,
  type MatchState,
} from '../src/index';
import { averagePlacement, playMatch, seeded } from './sim';

function table(hands: Record<string, string[]>, overrides: Partial<MatchState> = {}): MatchState {
  const players = Object.keys(hands);
  return {
    rules: { ...DEFAULT_RULES },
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
    seen: [],
    ...overrides,
  };
}

describe('bot levels', () => {
  it.each(['easy', 'normal', 'hard'] as BotLevel[])('%s bots only make legal moves and finish matches', (level) => {
    for (let seed = 1; seed <= 40; seed++) {
      // playMatch throws on an illegal or missing action.
      expect(playMatch({ a: level, b: level, c: level, d: level }, seed)).toHaveLength(4);
    }
    expect(playMatch({ a: level, b: level, c: level }, 5, 1)).toHaveLength(3);
    expect(playMatch({ a: level, b: level, c: level, d: level, e: level }, 6, 1)).toHaveLength(5);
  });

  it('is deterministic for a given state at every level', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(11));
    for (const level of ['easy', 'normal', 'hard'] as BotLevel[]) {
      expect(chooseBotAction(state, state.turn!, level)).toEqual(chooseBotAction(state, state.turn!, level));
    }
    // Without a level the normal heuristic plays, as before.
    expect(chooseBotAction(state, state.turn!)).toEqual(chooseBotAction(state, state.turn!, 'normal'));
  });

  it('hard beats normal and normal beats easy on average placement', () => {
    const mixed = averagePlacement(['hard', 'normal', 'easy', 'normal'], 300, 1);
    const top = averagePlacement(['hard', 'normal', 'hard', 'normal'], 300, 2);
    const bottom = averagePlacement(['normal', 'easy', 'normal', 'easy'], 300, 3);
    console.log('average placement (1 = best)', JSON.stringify({ mixed, top, bottom }));
    // Equal strength would put everybody at 2.5.
    expect(mixed.hard!).toBeLessThan(mixed.normal! - 0.2);
    expect(mixed.normal!).toBeLessThan(mixed.easy! - 0.4);
    expect(top.hard!).toBeLessThan(top.normal! - 0.25);
    expect(bottom.normal!).toBeLessThan(bottom.easy! - 0.5);
  }, 60_000);

  it('the hard bot takes a lone joker with the 3 of spades and keeps its sets together', () => {
    const joker = table(
      { a: ['S3', 'H5', 'D5', 'C9', 'HK'], b: ['H4', 'H6', 'H7'], c: ['C4', 'C6', 'C7'] },
      { pile: { cards: [card('JK1')], count: 1, rank: 16, by: 'b' }, seen: ['JK1'] },
    );
    expect(chooseBotAction(joker, 'a', 'hard')).toEqual({ type: 'play', player: 'a', cardIds: ['S3'] });

    // A 4 is on the table: the lone 9 answers it, the pair of 5s stays whole.
    const single = table(
      { a: ['H5', 'D5', 'C9', 'HK', 'DK', 'S2', 'H3', 'D6', 'C6'], b: ['H4', 'H6', 'H7', 'HQ'], c: ['C7', 'D7', 'S7', 'CQ'] },
      { pile: { cards: [card('C4')], count: 1, rank: 4, by: 'b' }, seen: ['C4'] },
    );
    expect(chooseBotAction(single, 'a', 'hard')).toEqual({ type: 'play', player: 'a', cardIds: ['C9'] });
  });

  it('the hard bot plays out a hand it cannot lose', () => {
    // Both jokers and three 2s are gone: the last 2 cannot be beaten, so it goes first and the 4 follows.
    const state = table(
      { a: ['S2', 'H4'], b: ['H5', 'H6', 'H7'], c: ['C5', 'C6', 'C7'] },
      { seen: ['JK1', 'JK2', 'H2', 'D2', 'C2'] },
    );
    expect(chooseBotAction(state, 'a', 'hard')).toEqual({ type: 'play', player: 'a', cardIds: ['S2'] });
    // The normal bot leads its weakest card and hopes.
    expect(chooseBotAction(state, 'a', 'normal')).toEqual({ type: 'play', player: 'a', cardIds: ['H4'] });
  });
});

describe('bots and the Wheel', () => {
  it.each(['easy', 'normal', 'hard'] as BotLevel[])('%s bots finish 300 seeded matches with Wheels in play', (level) => {
    for (let seed = 1000; seed < 1300; seed++) {
      expect(playMatch({ a: level, b: level, c: level, d: level }, seed)).toHaveLength(4);
    }
  }, 60_000);

  it.each(['easy', 'normal', 'hard'] as BotLevel[])('%s bots still play the game without Wheels', (level) => {
    for (let seed = 1; seed <= 40; seed++) {
      expect(playMatch({ a: level, b: level, c: level, d: level }, seed, 3, { wheels: 0 })).toHaveLength(4);
    }
  });

  it('the easy bot throws the Wheel away at the first chance', () => {
    const state = table({ a: ['W1', 'H5', 'D5', 'C9', 'HK'], b: ['H4', 'H6', 'H7'], c: ['C4', 'C6', 'C7'] });
    expect(chooseBotAction(state, 'a', 'easy')).toEqual({ type: 'play', player: 'a', cardIds: ['W1'] });
  });

  it('normal and hard keep the Wheel while it buys nothing', () => {
    const lead = table({
      a: ['W1', 'H5', 'D5', 'C9', 'HK', 'D3', 'C7', 'SJ'],
      b: ['H4', 'H6', 'H7', 'HQ', 'S9'],
      c: ['C4', 'C6', 'D7', 'CQ', 'S10'],
    });
    const answer = { ...lead, pile: { cards: [card('C2')], count: 1, rank: 15, by: 'b' }, seen: ['C2'] };
    for (const level of ['normal', 'hard'] as BotLevel[]) {
      expect(chooseBotAction(lead, 'a', level)).not.toEqual({ type: 'play', player: 'a', cardIds: ['W1'] });
      // A 2 from somebody with plenty of cards left is not worth the Wheel.
      expect(chooseBotAction(answer, 'a', level)).toEqual({ type: 'pass', player: 'a' });
    }
  });

  it('normal and hard take the lead with the Wheel to go out with their last set', () => {
    const hands = { a: ['W1', 'H5', 'D5'], b: ['H4', 'H6', 'H7', 'HQ'], c: ['C4', 'C6', 'D7', 'CQ'] };
    const lead = table(hands);
    const answer = table(hands, { pile: { cards: [card('CA')], count: 1, rank: 14, by: 'b' }, seen: ['CA'] });
    for (const level of ['normal', 'hard'] as BotLevel[]) {
      for (const state of [lead, answer]) {
        const first = chooseBotAction(state, 'a', level)!;
        expect(first).toEqual({ type: 'play', player: 'a', cardIds: ['W1'] });
        const after = applyAction(state, first);
        if (!after.ok) throw new Error(after.error);
        expect(after.state.turn).toBe('a');
        // The Wheel was not left over as the last card: the pair ends the round for a.
        expect(chooseBotAction(after.state, 'a', level)).toEqual({ type: 'play', player: 'a', cardIds: ['D5', 'H5'] });
      }
    }
  });

  it('the Wheel stops an opponent who is about to go out', () => {
    // b played a joker and holds two cards; a cannot beat it.
    const state = table(
      { a: ['W1', 'H5', 'D6', 'C9', 'HK', 'D4', 'C7'], b: ['H4', 'H6'], c: ['C4', 'C6', 'D7', 'CQ', 'S10'] },
      { pile: { cards: [card('JK1')], count: 1, rank: 16, by: 'b' }, seen: ['JK1'] },
    );
    for (const level of ['normal', 'hard'] as BotLevel[]) {
      expect(chooseBotAction(state, 'a', level)).toEqual({ type: 'play', player: 'a', cardIds: ['W1'] });
    }
    // The hard bot already reacts when the owner is down to three cards.
    const three = { ...state, hands: { ...state.hands, b: ['H4', 'H6', 'S6'].map(card) } };
    expect(chooseBotAction(three, 'a', 'hard')).toEqual({ type: 'play', player: 'a', cardIds: ['W1'] });
    expect(chooseBotAction(three, 'a', 'normal')).toEqual({ type: 'pass', player: 'a' });
  });

  it('the hard bot counts the Wheel as a lead when it plans its way out', () => {
    // Twos and jokers are gone: the ace wins its trick, the Wheel then brings the lead back for the 4.
    const state = table(
      { a: ['W1', 'SA', 'H4', 'D6'], b: ['H5', 'H7', 'H9', 'HJ', 'S9'], c: ['C5', 'C7', 'C9', 'CJ', 'D9'] },
      {
        pile: { cards: [card('CK')], count: 1, rank: 13, by: 'b' },
        seen: ['JK1', 'JK2', 'H2', 'D2', 'C2', 'S2', 'HA', 'DA', 'CA', 'CK'],
      },
    );
    expect(chooseBotAction(state, 'a', 'hard')).toEqual({ type: 'play', player: 'a', cardIds: ['SA'] });
  });

  it('never offers a Wheel in the exchange', () => {
    for (const level of ['easy', 'normal', 'hard'] as BotLevel[]) {
      const state = table(
        { a: ['W1', 'H3', 'D4', 'C9', 'HK'], b: ['H4', 'H6', 'H7'], c: ['C4', 'C6', 'C7'] },
        { phase: 'exchange', turn: null, round: 2, prevPlacement: ['a', 'b', 'c'], pendingGives: [{ from: 'a', to: 'c', count: 2 }] },
      );
      const action = chooseBotAction(state, 'a', level)!;
      expect(action.type).toBe('give');
      expect(action.type === 'give' && action.cardIds).not.toContain('W1');
      expect(applyAction(state, action).ok).toBe(true);
    }
  });
});

describe('card tracker', () => {
  it('lists the deck per rank for the rules in force', () => {
    const counts = deckCounts(DEFAULT_RULES);
    for (let rank = 3; rank <= 15; rank++) expect(counts[rank]).toBe(4);
    expect(counts[16]).toBe(2);
    expect(deckCounts({ ...DEFAULT_RULES, jokers: 0 })[16]).toBe(0);
    // 13 ranks, the jokers and the Wheels.
    expect(counts[17]).toBe(2);
    expect(deckCounts({ ...DEFAULT_RULES, wheels: 0 })[17]).toBe(0);
    expect(Object.keys(counts)).toHaveLength(15);
  });

  it('counts the cards played face-up, jokers as jokers, for every viewer alike', () => {
    let state = table({ a: ['H5', 'D5', 'C9'], b: ['H7', 'JK1', 'HK'], c: ['C4', 'C6', 'CQ'] });
    const fresh = viewFor(state, 'b');
    expect(Object.values(fresh.seen).every((n) => n === 0)).toBe(true);
    expect(Object.keys(fresh.seen)).toEqual(Object.keys(fresh.deckCounts));

    const play = (player: string, cardIds: string[]) => {
      const result = applyAction(state, { type: 'play', player, cardIds });
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    };
    play('a', ['H5', 'D5']);
    play('b', ['H7', 'JK1']); // a pair of 7s with a wild joker
    const pass = applyAction(state, { type: 'pass', player: 'c' });
    if (!pass.ok) throw new Error(pass.error);
    state = pass.state;

    for (const viewer of ['a', 'b', 'c']) {
      const view = viewFor(state, viewer);
      expect(view.seen[5]).toBe(2);
      expect(view.seen[7]).toBe(1);
      expect(view.seen[16]).toBe(1);
      expect(Object.values(view.seen).reduce((x, y) => x + y, 0)).toBe(4);
      expect(view.deckCounts[16]).toBe(2);
    }
    // States stored before the tracker existed still produce a view.
    const { seen: _dropped, ...old } = state;
    expect(viewFor(old, 'a').seen[5]).toBe(0);
  });

  it('starts from zero each round and ignores the card exchange', () => {
    const rng = seeded(21);
    let state = createMatch({ players: ['a', 'b', 'c', 'd'] }, rng);
    while (state.phase === 'play') {
      const result = applyAction(state, chooseBotAction(state, state.turn!)!);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    expect(state.phase).toBe('roundEnd');
    const played = Object.values(viewFor(state, 'a').seen).reduce((x, y) => x + y, 0);
    expect(played).toBeGreaterThan(30);
    expect(played).toBe(state.seen!.length);

    const next = startNextRound(state, rng);
    if (!next.ok) throw new Error(next.error);
    state = next.state;
    expect(state.phase).toBe('exchange');
    while (state.phase === 'exchange') {
      const result = applyAction(state, chooseBotAction(state, state.pendingGives[0]!.from, 'hard')!);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    expect(Object.values(viewFor(state, 'a').seen).every((n) => n === 0)).toBe(true);
  });
});
