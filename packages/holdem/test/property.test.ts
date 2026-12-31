import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createMatch,
  legalActions,
  seededRng,
  startHand,
  timeoutAction,
  viewFor,
  type Action,
  type GameEvent,
  type LegalActions,
  type MatchState,
  type Rng,
} from '../src/index';
import { IDS } from './helpers';

/** Ids of every card object anywhere inside a value. */
function cardIds(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const v of value) cardIds(v, out);
  } else if (typeof value === 'object' && value !== null) {
    const o = value as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.rank === 'number' && typeof o.suit === 'string') out.push(o.id);
    else for (const v of Object.values(o)) cardIds(v, out);
  }
  return out;
}

function keys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) keys(v, out);
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keys(v, out);
    }
  }
  return out;
}

function randomAction(legal: LegalActions, rng: Rng): Action {
  const r = rng();
  const passive: Action = legal.canCheck ? { type: 'check' } : { type: 'call' };
  if (r < 0.2) return { type: 'fold' };
  if (r < 0.7) return passive;
  if (r < 0.97 && (legal.canBet || legal.canRaise)) {
    const min = legal.canBet ? legal.minBet : legal.minRaiseTo;
    const amount = min + Math.floor(rng() ** 6 * (legal.maxRaiseTo - min + 1));
    return { type: legal.canBet ? 'bet' : 'raise', amount: Math.min(legal.maxRaiseTo, amount) };
  }
  if (legal.canAllIn && r >= 0.97) return { type: 'allIn' };
  return passive;
}

interface Stats {
  hands: number;
  actions: number;
  sidePots: number;
  splits: number;
  runouts: number;
  mucks: number;
  deadButtons: number;
  deadSmallBlinds: number;
  shortAllIns: number;
}

function check(cond: boolean, message: string, state: MatchState): asserts cond {
  if (!cond) throw new Error(`${message}\n${JSON.stringify(state)}`);
}

/** Everything that must hold after every step. */
function invariants(state: MatchState, events: GameEvent[], total: number, rng: Rng, deep: boolean): void {
  const hand = state.hand;
  let inPlay = 0;
  if (hand && state.phase === 'betting') {
    inPlay = hand.ante;
    for (const hs of hand.seats) if (hs) inPlay += hs.total;
  }
  let stacks = 0;
  for (const s of state.seats) {
    check(Number.isSafeInteger(s.stack) && s.stack >= 0, 'negative or broken stack', state);
    check(s.out === (s.stack === 0 && (state.phase !== 'betting' || !hand?.seats[state.seats.indexOf(s)])), 'out flag', state);
    stacks += s.stack;
  }
  check(stacks + inPlay === total, `chips: ${stacks} + ${inPlay} != ${total}`, state);

  // What everybody may see: the board and the hands that were shown.
  const open = new Set<string>();
  if (hand) {
    for (const c of hand.board) open.add(c.id);
    for (const hs of hand.seats) if (hs?.shown) for (const c of hs.hole) open.add(c.id);
  }
  for (const id of cardIds(events)) check(open.has(id), `an event leaks ${id}`, state);

  if (state.phase === 'betting') {
    check(hand !== null && hand.turn !== null, 'nobody on turn', state);
    const hs = hand!.seats[hand!.turn!];
    check(!!hs && !hs.folded && !hs.allIn && state.seats[hand!.turn!]!.stack > 0, 'turn on a seat that cannot act', state);
    if (deep) {
      check(new Set([...hand!.deck, ...hand!.burned, ...hand!.board, ...hand!.seats.flatMap((x) => x?.hole ?? [])].map((c) => c.id)).size === 52, 'deck is not 52 cards', state);
    }
  }
  // The views are checked after every step in every fourth match, the chips and the events in all.
  if (!deep) return;

  // Views: the player on turn, and a spectator or a random seat.
  const viewers: (string | null)[] = [rng() < 0.5 ? null : state.seats[Math.floor(rng() * state.seats.length)]!.id];
  if (hand && state.phase === 'betting') viewers.push(state.seats[hand.turn!]!.id);
  for (const viewer of viewers) {
    const view = viewFor(state, viewer);
    const names = keys(view);
    check(!names.has('deck') && !names.has('burned'), 'a view holds the deck', state);
    const allowed = new Set(open);
    const seat = state.seats.findIndex((s) => s.id === viewer);
    if (hand && seat >= 0) for (const c of hand.seats[seat]?.hole ?? []) allowed.add(c.id);
    const shownNow = view.lastHand && view.lastHand.handNo !== state.handNo ? { ...view, lastHand: null } : view;
    for (const id of cardIds(shownNow)) check(allowed.has(id), `the view of ${viewer} leaks ${id}`, state);
    for (const s of view.seats) {
      const hs = hand?.seats[s.seat];
      if (s.hole !== null) check(s.id === viewer || !!hs?.shown, 'hole cards of another player', state);
    }
    check(view.pot === inPlay, 'pot in view', state);
    check(view.pots.reduce((x, p) => x + p.amount, 0) === inPlay, 'pots do not add up', state);
    if (viewer !== null && state.phase === 'betting' && view.turn === viewer) {
      const legal = view.legal!;
      check(legal !== null, 'no legal actions on turn', state);
      check(legal.canCheck !== legal.canCall, 'check and call', state);
      check(legal.callAmount <= state.seats[seat]!.stack, 'call above stack', state);
      if (legal.canBet) check(legal.minBet >= 1 && legal.minBet <= legal.maxRaiseTo, 'bet range', state);
      if (legal.canRaise) check(legal.minRaiseTo > legal.currentBet && legal.minRaiseTo <= legal.maxRaiseTo, 'raise range', state);
      check(!(legal.canBet && legal.canRaise), 'bet and raise', state);
    } else {
      check(view.legal === null, 'legal actions off turn', state);
    }
  }
}

function playMatch(seed: number, policy: 'random' | 'absent', stats: Stats): { state: MatchState; log: GameEvent[] } {
  const rng = seededRng(seed);
  const dice = seededRng(seed ^ 0x5bd1e995);
  const players = 2 + (seed % 7);
  const settings = {
    startingStack: [1500, 1000, 37, 20000][seed % 4]!,
    handsPerLevel: 1 + (seed % 5),
    bigBlindAnte: seed % 3 === 0,
    autoMuck: seed % 5 !== 0,
  };
  let state = createMatch(settings, IDS.slice(0, players), rng);
  const total = players * settings.startingStack;
  const log: GameEvent[] = [];
  let lastBb: { seat: number; player: string } | null = null;
  const deep = seed % 4 === 0;
  invariants(state, [], total, dice, deep);

  while (state.phase !== 'matchEnd') {
    check(state.handNo < 3000, 'the match does not end', state);
    const liveBefore = state.seats.filter((s) => !s.out).length;
    // The state survives being stored as JSON between hands.
    const started = startHand(deep ? (JSON.parse(JSON.stringify(state)) as MatchState) : state, rng);
    if (!started.ok) throw new Error(started.error);
    state = started.state;
    log.push(...started.events);
    stats.hands += 1;
    invariants(state, started.events, total, dice, deep);

    // Positions.
    const n = state.seats.length;
    const bb = state.bbSeat!;
    const hand = state.hand!;
    check(!!hand.seats[bb], 'big blind on an empty seat', state);
    if (lastBb) {
      check(state.seats[bb]!.id !== lastBb.player, 'big blind twice in a row', state);
      if (liveBefore >= 3) {
        let next: number = lastBb.seat;
        do next = (next + 1) % n;
        while (!hand.seats[next]);
        check(next === bb, 'the big blind skipped a player', state);
        check(state.sbSeat === lastBb.seat, 'small blind is not last hand\'s big blind', state);
      }
    }
    if (liveBefore === 2) check(state.button === state.sbSeat && !!hand.seats[state.button], 'heads-up button', state);
    if (!hand.seats[state.button]) stats.deadButtons += 1;
    if (state.sbSeat !== null && !hand.seats[state.sbSeat]) stats.deadSmallBlinds += 1;
    const posted = started.events.filter((e) => e.type === 'blindPosted');
    check(posted.filter((e) => e.type === 'blindPosted' && e.kind === 'big').length === 1, 'big blind posted once', state);
    lastBb = { seat: bb, player: state.seats[bb]!.id };

    while (state.phase === 'betting') {
      const turn = state.seats[state.hand!.turn!]!.id;
      const legal = legalActions(state, turn)!;
      const action = policy === 'absent' ? timeoutAction(state, turn)! : randomAction(legal, dice);
      // Somebody else cannot act now.
      const other = state.seats[(state.hand!.turn! + 1) % n]!.id;
      check(!applyAction(state, other, action).ok, 'action out of turn accepted', state);
      const res = applyAction(state, turn, action);
      if (!res.ok) throw new Error(`${res.error} for ${JSON.stringify(action)} with ${JSON.stringify(legal)}`);
      state = res.state;
      log.push(...res.events);
      stats.actions += 1;
      const acted = res.events[0]!;
      if (acted.type === 'action' && acted.action === 'raise' && acted.allIn && acted.to - legal.currentBet < state.hand!.lastRaiseSize) {
        stats.shortAllIns += 1;
      }
      invariants(state, res.events, total, dice, deep);
    }

    const result = state.lastHand!;
    check(result.handNo === state.handNo, 'no result for the hand', state);
    check(Object.values(result.net).reduce((x, y) => x + y, 0) === 0, 'net does not add up to zero', state);
    for (const pot of result.pots) {
      check(pot.winners.reduce((x, w) => x + w.amount, 0) === pot.amount, 'pot not paid out in full', state);
      check(pot.winners.every((w) => pot.eligible.includes(w.player)), 'winner not eligible', state);
      const amounts = pot.winners.map((w) => w.amount);
      check(Math.max(...amounts) - Math.min(...amounts) <= 1, 'uneven split', state);
      if (pot.winners.length > 1) stats.splits += 1;
    }
    if (result.pots.length > 1) stats.sidePots += 1;
    if (result.mucked.length > 0) stats.mucks += 1;
    if (state.hand!.runout) stats.runouts += 1;
    for (const winner of result.pots.flatMap((p) => (p.eligible.length > 1 ? p.winners : []))) {
      check(result.shown.some((s) => s.player === winner.player), 'a winner did not show', state);
    }
  }

  const places = state.seats.map((s) => s.place).sort((a, b) => a! - b!);
  check(JSON.stringify(places) === JSON.stringify(state.seats.map((_, i) => i + 1)), 'places are not 1..n', state);
  check([...state.standings!].sort().join() === state.seats.map((s) => s.id).sort().join(), 'standings miss a player', state);
  check(state.seats.find((s) => s.id === state.standings![0])!.stack === total, 'the winner does not hold all chips', state);
  state.standings!.forEach((id, i) => check(state.seats.find((s) => s.id === id)!.place === i + 1, 'standings and places differ', state));
  return { state, log };
}

describe('random matches', () => {
  it('keep every rule of the table over thousands of matches of random legal actions', () => {
    const stats: Stats = { hands: 0, actions: 0, sidePots: 0, splits: 0, runouts: 0, mucks: 0, deadButtons: 0, deadSmallBlinds: 0, shortAllIns: 0 };
    for (let seed = 1; seed <= 2000; seed++) playMatch(seed, 'random', stats);
    // The run really covers the hard cases.
    expect(stats.hands).toBeGreaterThan(15000);
    for (const key of ['sidePots', 'splits', 'runouts', 'mucks', 'deadButtons', 'deadSmallBlinds', 'shortAllIns'] as const) {
      expect(stats[key], key).toBeGreaterThan(100);
    }
  }, 120_000);

  it('end even when nobody ever does more than check or fold', () => {
    const stats: Stats = { hands: 0, actions: 0, sidePots: 0, splits: 0, runouts: 0, mucks: 0, deadButtons: 0, deadSmallBlinds: 0, shortAllIns: 0 };
    for (let seed = 1; seed <= 40; seed++) {
      const { state } = playMatch(seed * 4, 'absent', stats);
      expect(state.phase).toBe('matchEnd');
    }
  }, 120_000);

  it('are the same match again from the same seed', () => {
    const none: Stats = { hands: 0, actions: 0, sidePots: 0, splits: 0, runouts: 0, mucks: 0, deadButtons: 0, deadSmallBlinds: 0, shortAllIns: 0 };
    for (const seed of [7, 88, 1234]) {
      const one = playMatch(seed, 'random', none);
      const two = playMatch(seed, 'random', none);
      expect(two.state).toEqual(one.state);
      expect(two.log).toEqual(one.log);
      expect(playMatch(seed + 1, 'random', none).log).not.toEqual(one.log);
    }
  });
});
