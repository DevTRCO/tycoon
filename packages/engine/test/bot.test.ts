import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULES,
  applyAction,
  card,
  analyzeSet,
  chooseFairAction,
  chooseUltraAction,
  createMatch,
  deckCounts,
  legalPlays,
  observeHabits,
  startNextRound,
  ultraInternals,
  viewFor,
  type Action,
  type MatchState,
  type UltraHabits,
} from '../src/index';
import { chooseHumanAction, type HumanStyle } from './humans';
import { FRIENDS, playMatch, seatAction, seeded, tally, type Seat } from './sim';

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

/** Lets the test runner talk to its worker between two long, synchronous stretches of simulation. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

const pileOf = (id: string, by: string) => ({ cards: [card(id)], count: 1, rank: card(id).rank, by });
const play = (player: string, ...cardIds: string[]): Action => ({ type: 'play', player, cardIds });

describe('the fair stand-in (a seat whose human is away, and the human of the simulation)', () => {
  it('only makes legal moves and finishes matches at every table size', () => {
    for (let seed = 1; seed <= 40; seed++) {
      // playMatch throws on an illegal or missing action.
      expect(playMatch({ a: 'fair', b: 'fair', c: 'fair', d: 'fair' }, seed).standings).toHaveLength(4);
      expect(playMatch({ a: 'fair', b: 'fair', c: 'fair', d: 'fair' }, seed, 3, { wheels: 0 }).standings).toHaveLength(4);
    }
    expect(playMatch({ a: 'fair', b: 'fair', c: 'fair' }, 5, 1).standings).toHaveLength(3);
    expect(playMatch({ a: 'fair', b: 'fair', c: 'fair', d: 'fair', e: 'fair' }, 6, 1).standings).toHaveLength(5);
  });

  it('is deterministic for a given state', () => {
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(11));
    expect(chooseFairAction(state, state.turn!)).toEqual(chooseFairAction(state, state.turn!));
  });

  it('takes a lone joker with the 3 of spades and keeps its sets together', () => {
    const joker = table(
      { a: ['S3', 'H5', 'D5', 'C9', 'HK'], b: ['H4', 'H6', 'H7'], c: ['C4', 'C6', 'C7'] },
      { pile: pileOf('JK1', 'b'), seen: ['JK1'] },
    );
    expect(chooseFairAction(joker, 'a')).toEqual(play('a', 'S3'));

    // A 4 is on the table: the lone 9 answers it, the pair of 5s stays whole.
    const single = table(
      { a: ['H5', 'D5', 'C9', 'HK', 'DK', 'S2', 'H3', 'D6', 'C6'], b: ['H4', 'H6', 'H7', 'HQ'], c: ['C7', 'D7', 'S7', 'CQ'] },
      { pile: pileOf('C4', 'b'), seen: ['C4'] },
    );
    expect(chooseFairAction(single, 'a')).toEqual(play('a', 'C9'));
  });

  it('plays out a hand it cannot lose', () => {
    // Both jokers and three 2s are gone: the last 2 cannot be beaten, so it goes first and the 4 follows.
    const state = table(
      { a: ['S2', 'H4'], b: ['H5', 'H6', 'H7'], c: ['C5', 'C6', 'C7'] },
      { seen: ['JK1', 'JK2', 'H2', 'D2', 'C2'] },
    );
    expect(chooseFairAction(state, 'a')).toEqual(play('a', 'S2'));
  });

  it('keeps the Wheel while it buys nothing and uses it to go out or to stop somebody', () => {
    const lead = table({
      a: ['W1', 'H5', 'D5', 'C9', 'HK', 'D3', 'C7', 'SJ'],
      b: ['H4', 'H6', 'H7', 'HQ', 'S9'],
      c: ['C4', 'C6', 'D7', 'CQ', 'S10'],
    });
    expect(chooseFairAction(lead, 'a')).not.toEqual(play('a', 'W1'));
    // A 2 from somebody with plenty of cards left is not worth the Wheel.
    expect(chooseFairAction({ ...lead, pile: pileOf('C2', 'b'), seen: ['C2'] }, 'a')).toEqual({ type: 'pass', player: 'a' });

    // The Wheel and one last set: take the lead, then go out.
    const last = table({ a: ['W1', 'H5', 'D5'], b: ['H4', 'H6', 'H7', 'HQ'], c: ['C4', 'C6', 'D7', 'CQ'] });
    expect(chooseFairAction(last, 'a')).toEqual(play('a', 'W1'));

    // b played a joker and holds three cards; a cannot beat it.
    const stop = table(
      { a: ['W1', 'H5', 'D6', 'C9', 'HK', 'D4', 'C7'], b: ['H4', 'H6', 'S6'], c: ['C4', 'C6', 'D7', 'CQ', 'S10'] },
      { pile: pileOf('JK1', 'b'), seen: ['JK1'] },
    );
    expect(chooseFairAction(stop, 'a')).toEqual(play('a', 'W1'));
  });

  it('never offers a Wheel in the exchange', () => {
    const state = table(
      { a: ['W1', 'H3', 'D4', 'C9', 'HK'], b: ['H4', 'H6', 'H7'], c: ['C4', 'C6', 'C7'] },
      { phase: 'exchange', turn: null, round: 2, prevPlacement: ['a', 'b', 'c'], pendingGives: [{ from: 'a', to: 'c', count: 2 }] },
    );
    for (const action of [chooseFairAction(state, 'a')!, chooseUltraAction(state, 'a', { bots: ['a', 'b'], humans: ['c'] })!]) {
      expect(action.type).toBe('give');
      expect(action.type === 'give' && action.cardIds).not.toContain('W1');
      expect(applyAction(state, action).ok).toBe(true);
    }
  });
});

describe('ultra: the computer players see every hand and play as a team', () => {
  const team = { bots: ['a', 'b'], humans: ['h'] };
  const ultra = (state: MatchState, player = state.turn!) => chooseUltraAction(state, player, team)!;
  /** Plays the round to its end: bots by search, the human by the fair stand-in. */
  const finish = (start: MatchState): string[] => {
    let state = start;
    for (let step = 0; step < 500 && state.phase === 'play'; step++) {
      const actor = state.turn!;
      const result = applyAction(state, team.bots.includes(actor) ? ultra(state) : chooseFairAction(state, actor)!);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    return state.placement!;
  };

  it('starves a human who is down to one card', () => {
    // h goes out on any single below the king. The pair and the ace are safe, the 5 is not.
    const state = table({ a: ['H4', 'D4', 'C5', 'SA'], h: ['HK'], b: ['C6', 'C7', 'D9', 'S9'] });
    const first = ultra(state);
    expect(first).not.toEqual(play('a', 'C5'));
    expect(first.type === 'play' && first.cardIds.length === 1 && card(first.cardIds[0]!).rank < 13).toBe(false);
    // With two aces to cover what b leads, the human never gets to play its king.
    expect(finish(table({ a: ['H4', 'D4', 'CA', 'SA'], h: ['HK'], b: ['C6', 'D9', 'S9'] }))[2]).toBe('h');
  });

  it('feeds the partner the lead it needs to go out', () => {
    // a cannot finish before h takes over with its 2 and ace; b is one small card from going out.
    const state = table({ a: ['C4', 'H5', 'D9', 'CJ', 'SQ'], b: ['H7'], h: ['S2', 'HA', 'D3'] });
    const first = ultra(state);
    expect(first.type === 'play' && first.cardIds.length === 1 && card(first.cardIds[0]!).rank < 7).toBe(true);
    expect(finish(state)[0]).toBe('b');
  });

  it('steals the lead with the Wheel before a human goes out', () => {
    // h holds the trick with a joker and has one card left. Nobody can beat the joker.
    const state = table(
      { a: ['W1', 'H5', 'SA'], b: ['H4', 'H6', 'CQ', 'DA'], h: ['HK'] },
      { pile: pileOf('JK1', 'h'), seen: ['JK1'] },
    );
    expect(ultra(state)).toEqual(play('a', 'W1'));
    expect(finish(state)[0]).toBe('a');
  });

  it('starts a revolution when it wrecks the human hand', () => {
    // h holds twos and aces. After four 5s they are the weakest cards at the table.
    const state = table({
      a: ['H5', 'D5', 'C5', 'S5', 'H3', 'D4', 'C6'],
      b: ['H7', 'D9', 'CJ', 'HQ', 'S10'],
      h: ['S2', 'H2', 'HA', 'DA', 'CK'],
    });
    expect(ultra(state)).toEqual(play('a', 'C5', 'D5', 'H5', 'S5'));
    expect(finish(state)[2]).toBe('h');
  });

  it('passes so that the partner keeps control', () => {
    // b holds the trick with a 2 nobody else can beat and goes out with its pair next. The joker stays in hand.
    const state = table(
      { a: ['JK1', 'H4', 'D6'], h: ['HK', 'DQ', 'C3', 'C5'], b: ['H9', 'D9'] },
      { pile: pileOf('S2', 'b'), seen: ['S2'] },
    );
    expect(ultra(state)).toEqual({ type: 'pass', player: 'a' });
    expect(finish(state)[0]).toBe('b');
  });

  it('covers a partner lead that the human could take', () => {
    // b led a 6 and h, next to act, would shed its jack on it. a tops it with the ace h cannot beat.
    const state = table(
      { a: ['SA', 'H4', 'D4'], h: ['HJ', 'C3'], b: ['H9', 'D9', 'C10'] },
      { pile: pileOf('C6', 'b'), seen: ['C6'] },
    );
    expect(ultra(state)).toEqual(play('a', 'SA'));
  });

  it('takes a lone joker of a human with the 3 of spades', () => {
    const state = table(
      { a: ['S3', 'H5', 'D5', 'C9'], b: ['H4', 'H6', 'H7'], h: ['C4', 'C6'] },
      { pile: pileOf('JK1', 'h'), seen: ['JK1'] },
    );
    expect(ultra(state)).toEqual(play('a', 'S3'));
  });

  it('bankrupts a human Tycoon when it can', () => {
    // h won the last round. b goes out on a low single if a leads one: h is bankrupt and last.
    const state = table(
      { a: ['C4', 'D9', 'CJ'], b: ['H7'], h: ['S2', 'HA'] },
      { round: 2, prevPlacement: ['h', 'a', 'b'] },
    );
    expect(ultra(state)).toEqual(play('a', 'C4'));
    expect(finish(state)).toEqual(['b', 'a', 'h']);
  });

  it('gives a human Beggar weak cards that match nothing and keeps the joker killer', () => {
    const state = table(
      { a: ['S3', 'H4', 'D6', 'C6', 'H8', 'SK', 'S2', 'JK1'], b: ['H5', 'H7', 'H9', 'HJ'], h: ['C4', 'D4', 'C9', 'CQ'] },
      { phase: 'exchange', turn: null, round: 2, prevPlacement: ['a', 'b', 'h'], pendingGives: [{ from: 'a', to: 'h', count: 2 }] },
    );
    const action = ultra(state, 'a');
    expect(action.type).toBe('give');
    const given = action.type === 'give' ? action.cardIds : [];
    expect(given).toHaveLength(2);
    for (const keep of ['S3', 'H8', 'S2', 'JK1', 'SK']) expect(given).not.toContain(keep);
    expect(applyAction(state, action).ok).toBe(true);
  });

  it('offers exactly the legal moves of the engine in every state of many matches', () => {
    const signature = (ids: string[]) => {
      const cards = ids.map(card);
      const set = analyzeSet(cards)!;
      if (ids.length === 0) return 'pass';
      // The lone 3 of spades on a joker is the one play the engine lists by card, not by rank.
      const killer = onJoker && ids.length === 1 && ids[0] === 'S3' ? 'killer' : '';
      return `${set.rank}x${set.count}j${cards.filter((c) => c.rank === 16).length}${killer}`;
    };
    let onJoker = false;
    let checked = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const rng = seeded(seed);
      const players = ['p0', 'p1', 'p2', 'p3', 'p4'].slice(0, 3 + (seed % 3));
      const seats = { bots: players.slice(1), humans: players.slice(0, 1) };
      let state = createMatch({ players, rules: { rounds: 2, wheels: seed % 3, jokers: seed % 5 === 0 ? 0 : 2 } }, rng);
      for (let step = 0; step < 3000 && state.phase !== 'matchEnd'; step++) {
        if (state.phase === 'roundEnd') {
          const next = startNextRound(state, rng);
          if (!next.ok) throw new Error(next.error);
          state = next.state;
          continue;
        }
        let action: Action;
        if (state.phase === 'exchange') action = chooseFairAction(state, state.pendingGives[0]!.from)!;
        else {
          const actor = state.turn!;
          const mine = ultraInternals.moves(state, seats);
          const engine = legalPlays(state, actor).map((cards) => cards.map((c) => c.id));
          onJoker = state.pile?.rank === 16;
          const want = new Set(engine.map(signature));
          if (state.pile) want.add('pass');
          const got = new Set(mine.map(signature));
          expect([...got].sort()).toEqual([...want].sort());
          for (const ids of mine) {
            expect(applyAction(state, ids.length ? play(actor, ...ids) : { type: 'pass', player: actor }).ok).toBe(true);
          }
          checked += mine.length;
          // A random legal move keeps the walk away from what any one policy would visit.
          const pick = mine[Math.floor(rng() * mine.length)]!;
          action = pick.length ? play(actor, ...pick) : { type: 'pass', player: actor };
        }
        const result = applyAction(state, action);
        if (!result.ok) throw new Error(result.error);
        state = result.state;
      }
      expect(state.phase).toBe('matchEnd');
    }
    expect(checked).toBeGreaterThan(10_000);
  }, 60_000);

  it('simulates a round exactly as the engine plays it', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const players = ['p0', 'p1', 'p2', 'p3', 'p4'].slice(0, 3 + (seed % 3));
      const seats = { bots: players.filter((_, i) => i % 2 === 1), humans: players.filter((_, i) => i % 2 === 0) };
      const rng = seeded(seed + 500);
      let state = createMatch({ players, rules: { rounds: 2, wheels: seed % 3 } }, rng);
      for (let round = 0; round < 2; round++) {
        while (state.phase === 'exchange') {
          const give = applyAction(state, chooseFairAction(state, state.pendingGives[0]!.from)!);
          if (!give.ok) throw new Error(give.error);
          state = give.state;
        }
        const predicted = ultraInternals.playout(state, seats);
        while (state.phase === 'play') {
          const ids = ultraInternals.policyMove(state, seats);
          const result = applyAction(state, ids.length ? play(state.turn!, ...ids) : { type: 'pass', player: state.turn! });
          if (!result.ok) throw new Error(`${result.error} ${JSON.stringify(ids)}`);
          state = result.state;
        }
        expect(state.placement).toEqual(predicted);
        if (state.phase === 'roundEnd') {
          const next = startNextRound(state, rng);
          if (!next.ok) throw new Error(next.error);
          state = next.state;
        }
      }
    }
  });

  it('plays whole matches legally at every table size, with and without Wheels, alone or with humans', () => {
    const lineups: Record<string, Seat>[] = [
      { a: 'fair', b: 'ultra', c: 'ultra', d: 'ultra' },
      { a: 'fair', b: 'fair', c: 'ultra', d: 'ultra' },
      { a: 'fair', b: 'fair', c: 'fair', d: 'ultra' },
      { a: 'ultra', b: 'ultra', c: 'ultra', d: 'ultra' },
      { a: 'fair', b: 'ultra', c: 'ultra' },
      { a: 'fair', b: 'ultra', c: 'ultra', d: 'fair', e: 'ultra' },
    ];
    for (const seats of lineups) {
      for (let seed = 1; seed <= 12; seed++) {
        // playMatch throws on an illegal or missing action.
        expect(playMatch(seats, seed).standings).toHaveLength(Object.keys(seats).length);
        expect(playMatch(seats, seed + 50, 2, { wheels: 0, jokers: seed % 3 }).standings).toHaveLength(Object.keys(seats).length);
      }
    }
    // A seat in neither list (its human left for good) is played around, not against.
    const state = createMatch({ players: ['a', 'b', 'c', 'd'] }, seeded(3));
    expect(applyAction(state, chooseUltraAction(state, state.turn!, { bots: [state.turn!], humans: [] })!).ok).toBe(true);
  }, 120_000);

  it('is deterministic: the same state gives the same action, whatever was decided in between', () => {
    const seats: Record<string, Seat> = { a: 'fair', b: 'ultra', c: 'ultra', d: 'ultra' };
    const rng = seeded(77);
    let state = createMatch({ players: Object.keys(seats) }, rng);
    const seen: { state: MatchState; actor: string; action: Action }[] = [];
    for (let step = 0; step < 400 && state.phase === 'play'; step++) {
      const actor = state.turn!;
      const action = seatAction(state, actor, seats)!;
      if (seats[actor] === 'ultra') seen.push({ state, actor, action });
      const result = applyAction(state, action);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    expect(seen.length).toBeGreaterThan(20);
    for (const entry of [...seen].reverse()) expect(seatAction(entry.state, entry.actor, seats)).toEqual(entry.action);
  });

  it('stays inside its time budget: under 5 ms on average, under 20 ms for all but one decision in a thousand', () => {
    const seats: Record<string, Seat> = { a: 'fair', b: 'ultra', c: 'ultra', d: 'ultra' };
    // Two humans whose styles are open cost the most: every likely style gets its own search.
    const pair: Record<string, Seat> = { a: 'mixed', b: 'ultra', c: 'adaptive', d: 'ultra' };
    // Warm up first: the very first calls pay for compiling the search.
    for (let seed = 1; seed <= 3; seed++) playMatch(seats, seed);
    for (let seed = 1; seed <= 3; seed++) playMatch(pair, seed);
    const times: number[] = [];
    for (let seed = 10; seed < 25; seed++) playMatch(seats, seed, 3, {}, times);
    for (let seed = 10; seed < 30; seed++) playMatch(pair, seed, 3, {}, times);
    times.sort((x, y) => x - y);
    const mean = times.reduce((x, y) => x + y, 0) / times.length;
    const worst = times[times.length - 1]!;
    console.log(`ultra: ${times.length} decisions, mean ${mean.toFixed(3)} ms, p99 ${times[Math.floor(times.length * 0.99)]!.toFixed(2)} ms, max ${worst.toFixed(2)} ms`);
    expect(times.length).toBeGreaterThan(3000);
    // The search itself is bounded by a move count, not a clock; the single slowest call is
    // left out of the limits because a pause of the test machine lands there.
    expect(mean).toBeLessThan(5);
    expect(times[Math.floor(times.length * 0.999)]!).toBeLessThan(20);
  }, 240_000);

  it('beats the fair stand-in by a wide margin', async () => {
    const one = tally(['fair', 'ultra', 'ultra', 'ultra'], 120, 7);
    await breathe();
    const two = tally(['fair', 'ultra', 'fair', 'ultra'], 80, 8);
    await breathe();
    const fair = tally(['fair', 'fair', 'fair', 'fair'], 60, 9);
    console.log('match wins of the human stand-in', JSON.stringify({ oneVsThree: one.winner.fair / one.matches, twoVsTwo: two.winner.fair / two.matches }));
    expect(fair.winner.fair).toBe(60);
    // A fair table would give the lone human 25% of the matches and an average round place of 2.5.
    expect(one.winner.fair / one.matches).toBeLessThan(0.06);
    const rounds = one.round.fair.reduce((x, y) => x + y, 0);
    expect(one.round.fair.reduce((sum, v, i) => sum + v * (i + 1), 0) / rounds).toBeGreaterThan(3.5);
    expect(one.round.fair[3]! / rounds).toBeGreaterThan(0.75);
    // Two humans against two bots: a fair table would give the bots half the matches.
    expect(two.winner.ultra / two.matches).toBeGreaterThan(0.7);
  }, 240_000);
});

describe('ultra against humans of different styles', () => {
  const bots = ['b', 'd'];
  const humans = ['a', 'c'];
  /** What the bots have seen of a player who keeps every strong card back. */
  const hoarder = [0, 6, 4, 0, 0, 3, 0, 4, 0, 0];
  const hoarders: UltraHabits = { a: hoarder, c: hoarder, h: hoarder };
  const allCards = [...'SHDC'].flatMap((suit) => ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'].map((r) => suit + r));
  /** A table late in a round: everything that is in no hand has been played. */
  const late = (hands: Record<string, string[]>, overrides: Partial<MatchState> = {}) => {
    const held = new Set(Object.values(hands).flat());
    return table(hands, { seen: [...allCards, 'JK1', 'JK2', 'W1', 'W2'].filter((id) => !held.has(id)), ...overrides });
  };
  /** Plays the round out: bots by search (learning as they go), humans in the given style. */
  const finish = (start: MatchState, style: HumanStyle, team = { bots, humans }, known: UltraHabits = {}): string[] => {
    let state = start;
    let habits = known;
    for (let step = 0; step < 500 && state.phase === 'play'; step++) {
      const actor = state.turn!;
      const isBot = team.bots.includes(actor);
      const action = isBot ? chooseUltraAction(state, actor, { ...team, habits })! : chooseHumanAction(style, state, actor)!;
      if (!isBot) habits = observeHabits(habits, state, action, team.humans);
      const result = applyAction(state, action);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    return state.placement!;
  };
  const pass = (player: string): Action => ({ type: 'pass', player });

  it('learns from what a human does: passing on a trick they could take marks a hoarder', () => {
    // h could take the 9 with the 2 or the joker and has nothing cheap: styles differ here.
    const state = table(
      { h: ['S2', 'JK1', 'C3', 'D4', 'C5', 'D6', 'C7', 'S8', 'D8'], a: ['H4', 'H6', 'HQ'], b: ['C4', 'C6', 'CQ'] },
      { turn: 'h', pile: pileOf('C9', 'a'), seen: ['C9'] },
    );
    const held = observeHabits({}, state, pass('h'), ['h']).h!;
    const spent = observeHabits({}, state, play('h', 'S2'), ['h']).h!;
    // Index 1 is the picture "holds everything back", index 4 "holds nothing back".
    expect(held[1]).toBe(1);
    expect(held[4]).toBe(0);
    expect(spent[1]).toBe(0);
    expect(spent[4]).toBe(1);
    // A move every style would make tells nothing, and neither does anything outside the play phase.
    const forced = table({ h: ['C3', 'D4'], a: ['H4', 'H6', 'HQ'], b: ['C4', 'C6', 'CQ'] }, { turn: 'h', pile: pileOf('C9', 'a') });
    expect(observeHabits({}, forced, pass('h'), ['h'])).toEqual({});
    expect(observeHabits(undefined, { ...state, pile: null }, play('h', 'C3'), ['h'])).toEqual({});
    // Old observations fade: a change of style overtakes them within a few moves.
    let habits: UltraHabits = {};
    for (let i = 0; i < 6; i++) habits = observeHabits(habits, state, pass('h'), ['h']);
    for (let i = 0; i < 6; i++) habits = observeHabits(habits, state, play('h', 'S2'), ['h']);
    expect(habits.h![4]!).toBeGreaterThan(habits.h![1]!);
    // The input is never changed.
    const frozen = Object.freeze({ h: Object.freeze([...held]) as number[] });
    expect(() => observeHabits(frozen, state, pass('h'), ['h'])).not.toThrow();
  });

  it('notices humans who let each other\'s piles stand', () => {
    // c could put its 9 on a's 5 at no cost and passes instead.
    const state = table(
      { c: ['C9', 'D4', 'C3', 'S6', 'D7', 'HK'], a: ['H4', 'H6', 'HQ'], b: ['C4', 'C6', 'CQ'] },
      { turn: 'c', pile: pileOf('C5', 'a'), seen: ['C5'] },
    );
    const friend = observeHabits({}, state, pass('c'), ['a', 'c']).c!;
    expect(friend.slice(-2)).toEqual([0, 1]);
    expect(observeHabits({}, state, play('c', 'S6'), ['a', 'c']).c!.slice(-2)).toEqual([1, 0]);
    // The same pass on a bot's pile says nothing about friendship.
    expect(observeHabits({}, { ...state, pile: pileOf('C5', 'b') }, pass('c'), ['a', 'c']).c?.slice(-2) ?? [0, 0]).toEqual([0, 0]);
  });

  it('against a hoarder, leaves the pile alone so that the partner goes out on it', () => {
    // From a lost game. c holds the trick with a pair of 6s and goes out next (Wheel, then the 3).
    // d climbing over with its jacks draws a's 2s, and b's queens never get played. Left alone, a
    // sheds a cheap pair and b goes out on it.
    const state = late(
      {
        a: ['C3', 'H3', 'S4', 'D8', 'C9', 'H9', 'S9', 'D2', 'H2', 'JK2'],
        b: ['HQ', 'SQ'],
        c: ['W2', 'D3'],
        d: ['H7', 'S10', 'DJ', 'SJ'],
      },
      { turn: 'd', pile: { cards: [card('H6'), card('D6')], count: 2, rank: 6, by: 'c' } },
    );
    expect(chooseUltraAction(state, 'd', { bots, humans, habits: hoarders })).toEqual(pass('d'));
    expect(finish(state, 'patient', { bots, humans }, hoarders)[0]).toBe('b');
  });

  it('against a hoarder, keeps the lead with the 8 and feeds its partner the single it needs', () => {
    // From a lost game. b needs one single below its ace; a goes out on any pair d leads.
    const state = late(
      {
        a: ['C7', 'D7', 'H7', 'D9', 'S9'],
        b: ['HA'],
        c: ['S3', 'C6', 'D6', 'H6', 'S6', 'H8', 'D2', 'H2'],
        d: ['S7', 'D8', 'C9', 'JK2'],
      },
      { turn: 'd' },
    );
    const first = chooseUltraAction(state, 'd', { bots, humans, habits: hoarders })!;
    // Not the pair of 7s (7 and joker) that a's 9s would take.
    expect(first.type === 'play' && first.cardIds.includes('S7')).toBe(false);
    expect(finish(state, 'patient', { bots, humans }, hoarders)[0]).toBe('b');
  });

  it('blocker keeps its 2 while the partner holds the trick', () => {
    const team = { bots: ['a', 'b'], humans: ['h'] };
    const state = table(
      { a: ['S2', 'H4', 'D6', 'C9'], h: ['HK', 'DQ', 'C3', 'C5', 'D7'], b: ['H9', 'D9', 'C10'] },
      { pile: pileOf('SA', 'b'), seen: ['SA'] },
    );
    for (const habits of [{}, hoarders]) expect(chooseUltraAction(state, 'a', { ...team, habits })).toEqual(pass('a'));
    expect(finish(state, 'patient', team)[2]).toBe('h');
  });

  it('does not spend the jokers on a trick the human cannot follow anyway', () => {
    const team = { bots: ['a', 'b'], humans: ['h'] };
    // b led a pair of kings; h has no pair at all.
    const state = table(
      { a: ['JK1', 'JK2', 'H4', 'D6', 'C9'], h: ['HA', 'D2', 'C3', 'C5', 'D7', 'S8'], b: ['H9', 'D9', 'C10', 'D10'] },
      { pile: { cards: [card('HK'), card('DK')], count: 2, rank: 13, by: 'b' }, seen: ['HK', 'DK'] },
    );
    for (const habits of [{}, hoarders]) expect(chooseUltraAction(state, 'a', { ...team, habits })).toEqual(pass('a'));
    expect(finish(state, 'patient', team)[2]).toBe('h');
  });

  it('stops a patient human who waits with a pair of 2s', () => {
    const team = { bots: ['a', 'b'], humans: ['h'] };
    const state = table({
      a: ['H4', 'D4', 'C6', 'S6', 'HJ', 'DJ', 'SA', 'CA', 'JK1'],
      h: ['S2', 'H2', 'C3', 'D5', 'C7', 'D7'],
      b: ['H9', 'D9', 'C10', 'D10', 'HQ', 'CQ', 'S5', 'S8'],
    });
    for (const style of ['patient', 'counter', 'fair'] as const) expect(finish(state, style, team)[2]).toBe('h');
  });

  it('plays whole matches legally against every style, with habits, friends and at every table size', async () => {
    const kinds: Seat[] = ['patient', 'counter', 'mixed', 'adaptive', 'oracle'];
    for (const kind of kinds) {
      await breathe();
      for (let seed = 1; seed <= 4; seed++) {
        // playMatch throws on an illegal or missing action.
        expect(playMatch({ a: kind, b: 'ultra', c: kind, d: 'ultra' }, seed).standings).toHaveLength(4);
        expect(playMatch({ a: kind, b: 'ultra', c: 'ultra', d: 'ultra' }, seed + 20, 2, { wheels: seed % 3 }).standings).toHaveLength(4);
      }
      expect(playMatch({ a: kind, b: 'ultra', c: 'ultra' }, 7, 2).standings).toHaveLength(3);
      expect(playMatch({ a: kind, b: 'ultra', c: kind, d: 'ultra', e: 'fair' }, 8, 2).standings).toHaveLength(5);
    }
    FRIENDS.on = true;
    try {
      for (let seed = 1; seed <= 6; seed++) expect(playMatch({ a: 'fair', b: 'patient', c: 'ultra', d: 'ultra' }, seed).standings).toHaveLength(4);
    } finally {
      FRIENDS.on = false;
    }
    expect(playMatch({ a: 'exploiter', b: 'ultra', c: 'ultra' }, 3, 1).standings).toHaveLength(3);
  }, 240_000);

  it('is deterministic with habits: the same state and habits give the same action', () => {
    const seats: Record<string, Seat> = { a: 'patient', b: 'ultra', c: 'counter', d: 'ultra' };
    const rng = seeded(91);
    let state = createMatch({ players: Object.keys(seats) }, rng);
    let habits: UltraHabits = {};
    const seen: { state: MatchState; actor: string; action: Action; habits: UltraHabits }[] = [];
    for (let step = 0; step < 400 && state.phase === 'play'; step++) {
      const actor = state.turn!;
      const action = seatAction(state, actor, seats, undefined, 91, habits)!;
      if (seats[actor] === 'ultra') seen.push({ state, actor, action, habits });
      else habits = observeHabits(habits, state, action, ['a', 'c']);
      const result = applyAction(state, action);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    expect(seen.length).toBeGreaterThan(20);
    expect(Object.keys(habits).length).toBeGreaterThan(0);
    for (const entry of [...seen].reverse()) {
      expect(seatAction(entry.state, entry.actor, seats, undefined, 91, entry.habits)).toEqual(entry.action);
    }
  });

  it('holds its own against patient and card-counting humans, two against two', async () => {
    // A fair table would give the bots half the matches and a human the first place in half the rounds.
    for (const kind of ['patient', 'counter'] as const) {
      await breathe();
      const t = tally([kind, 'ultra', kind, 'ultra'], 60, 11);
      const rounds = t.round.ultra.reduce((x, y) => x + y, 0) / 2;
      const humanFirst = 1 - t.round.ultra[0]! / rounds;
      console.log(`two ${kind} humans against two bots: bots win ${t.winner.ultra}/${t.matches} matches, a human finishes ${(100 * humanFirst).toFixed(1)}% of the rounds first`);
      // Measured over 1,000 matches: about 90% and under 20%.
      expect(t.winner.ultra / t.matches).toBeGreaterThan(0.75);
      expect(humanFirst).toBeLessThan(0.32);
    }
    // One human against three bots stays what it was.
    await breathe();
    const lone = tally(['patient', 'ultra', 'ultra', 'ultra'], 60, 12);
    expect(lone.winner.patient / lone.matches).toBeLessThan(0.08);
  }, 240_000);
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
      const result = applyAction(state, chooseFairAction(state, state.turn!)!);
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
      const result = applyAction(state, chooseFairAction(state, state.pendingGives[0]!.from)!);
      if (!result.ok) throw new Error(result.error);
      state = result.state;
    }
    expect(Object.values(viewFor(state, 'a').seen).every((n) => n === 0)).toBe(true);
  });
});
