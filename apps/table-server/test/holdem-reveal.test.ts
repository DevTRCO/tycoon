/** Pacing of an all-in runout: what the table shows between the all-in and the result. */
import { describe, expect, it } from 'vitest';
import { applyAction, createMatch, seededRng, startHand, viewFor, type GameEvent, type MatchState } from '@tycoon/holdem';
import { planReveal, stagedState } from '../src/holdem-reveal';

type Step = { before: MatchState; state: MatchState; events: GameEvent[] };

/** Plays with everybody going all-in whenever they can until a step runs a board out. */
function untilRunout(seed: number, seats: string[], settings = {}): Step {
  const rng = seededRng(seed);
  let state = createMatch(settings, seats, rng);
  for (let guard = 0; guard < 500; guard++) {
    const before = state;
    let result;
    if (state.phase !== 'betting') result = startHand(state, rng);
    else {
      const actor = state.seats[state.hand!.turn!]!.id;
      const legal = viewFor(state, actor).legal!;
      result = applyAction(state, actor, { type: legal.canAllIn ? 'allIn' : legal.canCall ? 'call' : 'check' });
    }
    if (!result.ok) throw new Error(result.error);
    state = result.state;
    if (result.events.some((e) => e.type === 'runout')) return { before, state, events: result.events };
  }
  throw new Error('no runout');
}

describe('planReveal', () => {
  it('is null for a step without a runout', () => {
    const rng = seededRng(1);
    const started = startHand(createMatch({}, ['a', 'b', 'c'], rng), rng);
    if (!started.ok) throw new Error(started.error);
    expect(planReveal(started.state, started.events, null)).toBeNull();
  });

  it('cuts a preflop all-in into hands up, flop, turn, river and the result, losing no event', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { before, state, events } = untilRunout(seed, ['a', 'b', 'c', 'd']);
      const reveal = planReveal(state, events, before.lastHand)!;
      expect(reveal.step).toBe(0);
      expect([...reveal.stages.flatMap((s) => s.events), ...reveal.tail]).toEqual(events);
      expect(reveal.stages[0]!.events.at(-1)!.type).toBe('runout');
      expect(reveal.stages.slice(1).every((s) => s.events.length === 1 && s.events[0]!.type === 'street')).toBe(true);
      expect(reveal.stages.at(-1)!.board).toBe(5);
      expect(reveal.stages.map((s) => s.board)).toEqual([0, 3, 4, 5].slice(4 - reveal.stages.length));
      expect(reveal.tail.some((e) => e.type === 'handEnded')).toBe(true);
      expect(reveal.tail.every((e) => e.type !== 'street' && e.type !== 'runout')).toBe(true);
      expect(reveal.lastHand).toBe(before.lastHand);
    }
  });
});

describe('stagedState', () => {
  it('shows the table before the result: chips in the middle, nobody out, no winner', () => {
    for (let seed = 1; seed <= 40; seed++) {
      for (const settings of [{}, { bigBlindAnte: true, startingStack: 1000 }]) {
        const { before, state, events } = untilRunout(seed, ['a', 'b', 'c', 'd', 'e'], settings);
        const reveal = planReveal(state, events, before.lastHand)!;
        const chips = before.seats.reduce((n, s) => n + s.stack, 0) + (before.phase === 'betting' ? viewFor(before, null).pot : 0);
        const dealtIn = state.hand!.seats.flatMap((hs, i) => (hs ? [state.seats[i]!.id] : []));
        const tabled = new Set(events.flatMap((e) => (e.type === 'runout' ? e.hands.map((h) => h.player) : [])));
        for (const stage of reveal.stages) {
          const staged = stagedState(state, stage.board, reveal.lastHand);
          const view = viewFor(staged, 'a');
          expect(view.phase).toBe('betting');
          expect(view.runout).toBe(true);
          expect(view.turn).toBeNull();
          expect(view.legal).toBeNull();
          expect(view.board).toEqual(state.hand!.board.slice(0, stage.board));
          expect(view.street).toBe(['preflop', '', '', 'flop', 'turn', 'river'][stage.board]);
          expect(view.standings).toBeNull();
          expect(view.lastHand).toBe(before.lastHand);
          expect(view.bustOrder).toEqual(before.bustOrder);
          // Every chip is either in a stack or in the middle, as before the step.
          expect(view.seats.reduce((n, s) => n + s.stack, 0) + view.pot).toBe(chips);
          expect(view.pots.reduce((n, p) => n + p.amount, 0)).toBe(view.pot);
          for (const seat of view.seats) {
            expect(seat.stack).toBeGreaterThanOrEqual(0);
            expect(seat.bet).toBe(0);
            if (dealtIn.includes(seat.id)) expect(seat).toMatchObject({ out: false, place: null });
            // Face up: the hands that were turned over, and your own. Folded hands stay hidden.
            expect(seat.hole !== null).toBe(tabled.has(seat.id) || (seat.id === 'a' && dealtIn.includes('a')));
          }
          if (view.hole.length === 2 && stage.board >= 3) expect(view.yourHand).not.toBeNull();
        }
        // The input is left alone and still holds the result.
        expect(state.phase === 'handEnd' || state.phase === 'matchEnd').toBe(true);
        expect(state.lastHand!.handNo).toBe(state.handNo);
      }
    }
  });
});
