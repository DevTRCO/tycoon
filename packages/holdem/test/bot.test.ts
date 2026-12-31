import { describe, expect, it } from 'vitest';
import {
  BOT_STYLES,
  applyAction,
  botStyleFor,
  cards,
  chooseAction,
  createMatch,
  estimateEquity,
  legalActions,
  preflopScore,
  seededRng,
  startHand,
  viewFor,
  type Action,
  type BotStyle,
  type MatchState,
  type PlayerView,
} from '../src/index';
import { IDS, Table } from './helpers';

type Policy = (view: PlayerView, seed: number) => Action;

function play(seed: number, policies: Policy[], onDecision?: (ms: number) => void): MatchState {
  const rng = seededRng(seed);
  let state = createMatch({}, IDS.slice(0, policies.length), rng);
  const total = state.seats.length * state.settings.startingStack;
  while (state.phase !== 'matchEnd') {
    const started = startHand(state, rng);
    if (!started.ok) throw new Error(started.error);
    state = started.state;
    while (state.phase === 'betting') {
      const seat = state.hand!.turn!;
      const id = state.seats[seat]!.id;
      const view = viewFor(state, id);
      const t0 = performance.now();
      const action = policies[seat]!(view, seed * 7919 + state.handNo);
      onDecision?.(performance.now() - t0);
      const res = applyAction(state, id, action);
      if (!res.ok) throw new Error(`${id} ${JSON.stringify(action)}: ${res.error} ${JSON.stringify(legalActions(state, id))}`);
      state = res.state;
    }
    expect(state.seats.reduce((x, s) => x + s.stack, 0)).toBe(total);
    if (state.handNo > 2000) throw new Error('the match does not end');
  }
  return state;
}

const bot =
  (style: BotStyle): Policy =>
  (view, seed) =>
    chooseAction(view, seed, style);

/** Calls everything, never bets. */
const station: Policy = (view) => (view.legal!.canCheck ? { type: 'check' } : { type: 'call' });
/** Random legal actions. */
const dice: Policy = (view, seed) => {
  const legal = view.legal!;
  const r = seededRng(seed * 31 + view.pot + view.board.length)();
  if (r < 0.25) return legal.canCheck ? { type: 'check' } : { type: 'fold' };
  if (r < 0.7) return legal.canCheck ? { type: 'check' } : { type: 'call' };
  if (r < 0.95 && legal.canBet) return { type: 'bet', amount: legal.minBet };
  if (r < 0.95 && legal.canRaise) return { type: 'raise', amount: legal.minRaiseTo };
  return legal.canAllIn ? { type: 'allIn' } : legal.canCheck ? { type: 'check' } : { type: 'call' };
};

/** A view with chosen hole cards for the player on turn. */
function spot(t: Table, hole: string): PlayerView {
  const id = t.turn!;
  t.state.hand!.seats[t.state.hand!.turn!]!.hole = cards(hole);
  return viewFor(t.state, id);
}

describe('computer player', () => {
  it('always acts legally, at every table size, quickly', () => {
    let decisions = 0;
    let time = 0;
    let slowest = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const seats = 2 + (seed % 7);
      const policies = Array.from({ length: seats }, (_, i) => bot(BOT_STYLES[(i + seed) % 3]!));
      const end = play(seed, policies, (ms) => {
        decisions += 1;
        time += ms;
        slowest = Math.max(slowest, ms);
      });
      expect(end.standings).toHaveLength(seats);
    }
    expect(decisions).toBeGreaterThan(10000);
    // The budget is 3 ms a decision on average.
    expect(time / decisions).toBeLessThan(3);
    expect(slowest).toBeLessThan(100);
  }, 60_000);

  it('is deterministic for a view, seed and style', () => {
    const t = new Table({ stacks: [1500, 1500, 1500, 1500], button: 0 }).deal({ d: 'SA HK' }, 'DA C7 D9 C4 S3');
    t.act('d', 'raise', 60).act('a', 'call').act('b', 'fold').act('c', 'call').act('c', 'check');
    const view = viewFor(t.state, 'd');
    const picks = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const one = chooseAction(view, seed, 'tricky');
      expect(chooseAction(JSON.parse(JSON.stringify(view)) as PlayerView, seed, 'tricky')).toEqual(one);
      picks.add(JSON.stringify(one));
    }
    // Different seeds vary the play.
    expect(picks.size).toBeGreaterThan(1);
  });

  it('decides from its own view alone', () => {
    const t = new Table({ stacks: [1500, 1500, 1500], button: 0 }).deal({ a: 'SQ HQ', b: 'SA HA', c: 'D7 C2' }, 'DQ C8 D3 C4 S9');
    t.act('a', 'raise', 60).act('b', 'call').act('c', 'fold').act('b', 'bet', 80);
    const view = viewFor(t.state, 'a');
    const pick = chooseAction(view, 5, 'tight');
    // The same spot with other hidden cards: the opponent's hand and the cards to come.
    const other = new Table({ stacks: [1500, 1500, 1500], button: 0 }).deal({ a: 'SQ HQ', b: 'S2 H5', c: 'DK CK' }, 'DQ C8 D3 SJ S10');
    other.act('a', 'raise', 60).act('b', 'call').act('c', 'fold').act('b', 'bet', 80);
    expect(viewFor(other.state, 'a')).toEqual(view);
    expect(chooseAction(viewFor(other.state, 'a'), 5, 'tight')).toEqual(pick);
    // Nothing in the view tells it more than a player at the table knows.
    expect(view.seats.filter((s) => s.hole !== null).map((s) => s.id)).toEqual(['a']);
    // A spectator view or a view off turn gives nothing to act on.
    expect(chooseAction(viewFor(t.state, null), 5)).toEqual({ type: 'fold' });
    expect(chooseAction(viewFor(t.state, 'b'), 5)).toEqual({ type: 'fold' });
  });

  it('scores starting hands in a sensible order', () => {
    const score = (text: string) => preflopScore(cards(text));
    expect(score('SA HA')).toBe(20);
    expect(score('SK HK')).toBe(16);
    expect(score('SA SK')).toBe(12);
    expect(score('SA HK')).toBe(10);
    expect(score('S7 H2')).toBeLessThan(1);
    expect(score('S10 S9')).toBeGreaterThan(score('S10 H9'));
    expect(score('S5 H5')).toBeGreaterThan(score('S9 H4'));
  });

  it('estimates equity against random hands', () => {
    const eq = (hole: string, board: string, opponents: number) => estimateEquity(cards(hole), cards(board), opponents, 6000, seededRng(9));
    expect(eq('SA HA', '', 1)).toBeGreaterThan(0.82);
    expect(eq('SA HA', '', 1)).toBeLessThan(0.88);
    expect(eq('S7 H2', '', 1)).toBeGreaterThan(0.3);
    expect(eq('S7 H2', '', 1)).toBeLessThan(0.39);
    expect(eq('SA HA', '', 7)).toBeLessThan(0.45);
    expect(eq('SA SK', 'SQ SJ S10', 3)).toBe(1);
    // Playing the board: always a tie.
    expect(eq('D2 C3', 'SA SK SQ SJ S10', 1)).toBeCloseTo(0.5, 5);
    expect(eq('D2 C3', 'SA SK SQ SJ S10', 2)).toBeCloseTo(1 / 3, 5);
    expect(eq('D2 C7', 'SA HA DK CK S9', 1)).toBeLessThan(0.25);
  });

  it('plays strong hands and folds weak ones before the flop', () => {
    for (const style of BOT_STYLES) {
      let raises = 0;
      for (let seed = 0; seed < 25; seed++) {
        const t = new Table({ stacks: Array(8).fill(1500), button: 0 }).deal();
        // First to act at a full table.
        // Kings always play: a raise, or now and then a call to trap.
        const strong = chooseAction(spot(t, 'SK HK'), seed, style);
        expect(['raise', 'call']).toContain(strong.type);
        if (strong.type === 'raise') raises += 1;
        expect(chooseAction(spot(t, 'SA HJ'), seed, style).type).toBe(style === 'tight' ? 'fold' : 'raise');
        expect(chooseAction(spot(t, 'S7 H2'), seed, style)).toEqual({ type: 'fold' });
        expect(chooseAction(spot(t, 'S9 H4'), seed, style)).toEqual({ type: 'fold' });
        // Facing a raise and a reraise.
        t.act('d', 'raise', 60).act('e', 'raise', 200);
        expect(chooseAction(spot(t, 'S10 H9'), seed, style)).toEqual({ type: 'fold' });
        expect(chooseAction(spot(t, 'SA HA'), seed, style).type).not.toBe('fold');
      }
      expect(raises).toBeGreaterThan(12);
    }
  });

  it('checks the big blind instead of folding for free', () => {
    const t = new Table({ stacks: [1500, 1500, 1500], button: 0 }).deal();
    t.act('a', 'call').act('b', 'call');
    for (const style of BOT_STYLES) expect(chooseAction(spot(t, 'S7 H2'), 3, style)).toEqual({ type: 'check' });
  });

  it('pushes or folds with a short stack', () => {
    for (const style of BOT_STYLES) {
      // Eight big blinds on the button, folded to.
      const t = new Table({ stacks: [160, 1500, 1500, 1500], button: 0 }).deal();
      t.act('d', 'fold');
      expect(t.turn).toBe('a');
      expect(chooseAction(spot(t, 'SA HQ'), 1, style)).toEqual({ type: 'allIn' });
      expect(chooseAction(spot(t, 'S8 H8'), 1, style)).toEqual({ type: 'allIn' });
      expect(chooseAction(spot(t, 'S8 H3'), 1, style)).toEqual({ type: 'fold' });
      // Facing an all-in.
      const u = new Table({ stacks: [1500, 1500, 1500, 160], button: 0 }).deal();
      u.act('d', 'allIn');
      expect(chooseAction(spot(u, 'SA HA'), 1, style).type).not.toBe('fold');
      expect(chooseAction(spot(u, 'S8 H3'), 1, style)).toEqual({ type: 'fold' });
    }
  });

  it('bets the nuts and lets go of nothing after the flop', () => {
    for (const style of BOT_STYLES) {
      let folds = 0;
      let continues = 0;
      for (let seed = 0; seed < 40; seed++) {
        const t = new Table({ stacks: [1500, 1500], button: 0 }).deal({}, 'SA SK SQ D7 C2');
        t.act('a', 'raise', 60).act('b', 'call').act('b', 'check').act('a', 'check').act('b', 'check').act('a', 'check');
        t.act('b', 'bet', 120);
        // Royal flush against a bet: never a fold.
        if (chooseAction(spot(t, 'SJ S10'), seed, style).type !== 'fold') continues += 1;
        // Eight high against a pot sized bet on the river.
        if (chooseAction(spot(t, 'H8 H3'), seed, style).type === 'fold') folds += 1;
      }
      expect(continues).toBe(40);
      expect(folds).toBeGreaterThan(30);
    }
  });

  it('beats players who only call or act at random', () => {
    let againstStations = 0;
    let againstDice = 0;
    const matches = 60;
    for (let seed = 1; seed <= matches; seed++) {
      const style = BOT_STYLES[seed % 3]!;
      const hero = seed % 4;
      const table = (others: Policy) => Array.from({ length: 4 }, (_, i) => (i === hero ? bot(style) : others));
      if (play(seed, table(station)).standings![0] === IDS[hero]) againstStations += 1;
      if (play(seed + 1000, table(dice)).standings![0] === IDS[hero]) againstDice += 1;
    }
    // One seat in four: an even player wins a quarter.
    expect(againstStations / matches).toBeGreaterThan(0.4);
    expect(againstDice / matches).toBeGreaterThan(0.4);
  }, 60_000);

  it('gives every seat a stable style', () => {
    expect(BOT_STYLES).toContain(botStyleFor('bot-1'));
    expect(botStyleFor('bot-1')).toBe(botStyleFor('bot-1'));
    expect(new Set(['bot-1', 'bot-2', 'bot-3', 'bot-4', 'bot-5', 'bot-6', 'bot-7'].map(botStyleFor)).size).toBeGreaterThan(1);
  });
});
