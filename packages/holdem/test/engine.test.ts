import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  applyAction,
  createMatch,
  legalActions,
  potsOf,
  seededRng,
  standings,
  startHand,
  timeoutAction,
  viewFor,
  type GameEvent,
} from '../src/index';
import { Table } from './helpers';

const DRY = 'D2 C7 D9 C4 S3';

describe('setup', () => {
  it('creates a match with equal stacks and checks its input', () => {
    const state = createMatch({}, ['a', 'b', 'c'], seededRng(1));
    expect(state.phase).toBe('waiting');
    expect(state.seats.map((s) => s.stack)).toEqual([1500, 1500, 1500]);
    expect(state.settings).toEqual(DEFAULT_SETTINGS);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    expect(() => createMatch({}, ['a'], seededRng(1))).toThrow();
    expect(() => createMatch({}, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], seededRng(1))).toThrow();
    expect(() => createMatch({}, ['a', 'a'], seededRng(1))).toThrow();
    expect(() => createMatch({ startingStack: 0 }, ['a', 'b'], seededRng(1))).toThrow();
    expect(() => createMatch({ levels: [] }, ['a', 'b'], seededRng(1))).toThrow();
    expect(() => createMatch({ levels: [{ small: 30, big: 20 }] }, ['a', 'b'], seededRng(1))).toThrow();
    expect(createMatch({}, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], seededRng(1)).seats).toHaveLength(8);
  });

  it('deals two cards each from a full deck, one at a time from the left of the button', () => {
    const t = new Table({ stacks: [1000, 1000, 1000, 1000], button: 1 }).deal();
    const hand = t.state.hand!;
    expect(hand.seats.every((hs) => hs!.hole.length === 2)).toBe(true);
    expect(hand.deck).toHaveLength(52 - 8);
    const all = [...hand.deck, ...hand.seats.flatMap((hs) => hs!.hole)].map((c) => c.id);
    expect(new Set(all).size).toBe(52);
    expect(t.of('handStarted')[0]!.players).toEqual(['c', 'd', 'a', 'b']);
    expect(t.of('holeDealt')[0]!.players).toEqual(['c', 'd', 'a', 'b']);
  });

  it('burns a card before the flop, the turn and the river', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    const top = [...t.state.hand!.deck].reverse();
    t.checkDown();
    const hand = t.state.hand!;
    expect(hand.burned.map((c) => c.id)).toEqual([top[0]!.id, top[4]!.id, top[6]!.id]);
    expect(hand.board.map((c) => c.id)).toEqual([top[1]!, top[2]!, top[3]!, top[5]!, top[7]!].map((c) => c.id));
    expect(t.of('street').map((e) => [e.street, e.cards.length, e.board.length])).toEqual([
      ['flop', 3, 3],
      ['turn', 1, 4],
      ['river', 1, 5],
    ]);
  });
});

describe('betting order', () => {
  it('starts left of the big blind before the flop and left of the button after it', () => {
    const t = new Table({ stacks: [1000, 1000, 1000, 1000], button: 0 }).deal();
    expect(t.of('blindPosted')).toEqual([
      { type: 'blindPosted', player: 'b', kind: 'small', amount: 10, allIn: false },
      { type: 'blindPosted', player: 'c', kind: 'big', amount: 20, allIn: false },
    ]);
    expect(t.turn).toBe('d');
    t.act('d', 'call');
    expect(t.turn).toBe('a');
    t.act('a', 'call');
    expect(t.legal('b').callAmount).toBe(10);
    t.act('b', 'call');
    // Nobody raised: the big blind has the option.
    expect(t.turn).toBe('c');
    expect(t.state.hand!.street).toBe('preflop');
    const option = t.legal('c');
    expect(option).toMatchObject({ canCheck: true, canCall: false, callAmount: 0, canRaise: true, minRaiseTo: 40, maxRaiseTo: 1000 });
    t.act('c', 'check');
    expect(t.state.hand!.street).toBe('flop');
    expect(t.turn).toBe('b');
    t.act('b', 'check').act('c', 'check').act('d', 'check');
    expect(t.turn).toBe('a');
  });

  it('lets the big blind raise the option and gives everybody another turn', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    t.act('a', 'call').act('b', 'call').act('c', 'raise', 80);
    expect(t.state.hand!.street).toBe('preflop');
    expect(t.turn).toBe('a');
    expect(t.legal('a')).toMatchObject({ callAmount: 60, canRaise: true, minRaiseTo: 140 });
    t.act('a', 'call').act('b', 'fold');
    expect(t.state.hand!.street).toBe('flop');
  });

  it('heads-up: the button posts the small blind, acts first before the flop and last after it', () => {
    const t = new Table({ stacks: [1000, 1000], button: 0 }).deal();
    expect(t.state).toMatchObject({ button: 0, sbSeat: 0, bbSeat: 1 });
    expect(t.of('blindPosted').map((e) => [e.player, e.kind])).toEqual([
      ['a', 'small'],
      ['b', 'big'],
    ]);
    expect(t.turn).toBe('a');
    t.act('a', 'call');
    expect(t.turn).toBe('b');
    t.act('b', 'check');
    expect(t.state.hand!.street).toBe('flop');
    expect(t.turn).toBe('b');
    t.act('b', 'check');
    expect(t.turn).toBe('a');
    // The next hand swaps the blinds.
    t.act('a', 'bet', 20).act('b', 'fold').deal();
    expect(t.state).toMatchObject({ button: 1, sbSeat: 1, bbSeat: 0 });
    expect(t.turn).toBe('b');
  });

  it('skips folded and all-in players', () => {
    const t = new Table({ stacks: [1000, 1000, 50, 1000], button: 0 }).deal();
    t.act('d', 'fold').act('a', 'raise', 100).act('b', 'call').act('c', 'allIn');
    expect(t.of('action').at(-1)).toMatchObject({ player: 'c', action: 'call', amount: 30, to: 50, allIn: true });
    expect(t.state.hand!.street).toBe('flop');
    expect(t.turn).toBe('b');
    t.act('b', 'check');
    expect(t.turn).toBe('a');
  });
});

describe('bet sizes', () => {
  it('needs a raise as big as the last bet or raise', () => {
    const t = new Table({ stacks: [1000, 1000, 1000, 1000], button: 0 }).deal();
    expect(t.legal('d')).toMatchObject({ callAmount: 20, canBet: false, canRaise: true, minRaiseTo: 40, maxRaiseTo: 1000 });
    expect(t.refuse('d', 'raise', 39)).toBe('raiseTooSmall');
    expect(t.refuse('d', 'bet', 40)).toBe('cannotBet');
    expect(t.refuse('d', 'check')).toBe('cannotCheck');
    t.act('d', 'raise', 40);
    expect(t.legal('a').minRaiseTo).toBe(60);
    t.act('a', 'raise', 100);
    // The raise was 60 on top, so the next one goes to at least 160.
    expect(t.legal('b')).toMatchObject({ callAmount: 90, minRaiseTo: 160 });
    expect(t.refuse('b', 'raise', 159)).toBe('raiseTooSmall');
    expect(t.refuse('b', 'raise', 1001)).toBe('notEnoughChips');
    expect(t.refuse('b', 'raise', 160.5)).toBe('badAmount');
    t.act('b', 'raise', 160);
    expect(t.legal('c')).toMatchObject({ callAmount: 140, minRaiseTo: 220 });
  });

  it('needs a bet of at least the big blind and resets the raise size on each street', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    t.act('a', 'raise', 200).act('b', 'call').act('c', 'call');
    expect(t.turn).toBe('b');
    expect(t.legal('b')).toMatchObject({ canCheck: true, canBet: true, minBet: 20, canRaise: false, maxRaiseTo: 800, pot: 600 });
    expect(t.refuse('b', 'bet', 19)).toBe('betTooSmall');
    expect(t.refuse('b', 'raise', 40)).toBe('cannotRaise');
    expect(t.refuse('b', 'call')).toBe('nothingToCall');
    t.act('b', 'bet', 50);
    expect(t.legal('c')).toMatchObject({ callAmount: 50, minRaiseTo: 100 });
    t.act('c', 'raise', 300);
    expect(t.legal('a')).toMatchObject({ callAmount: 300, minRaiseTo: 550 });
  });

  it('lets a stack below the minimum go all-in for less', () => {
    const t = new Table({ stacks: [1000, 1000, 35], button: 0 }).deal();
    t.act('a', 'call').act('b', 'call').act('c', 'check');
    t.act('b', 'check');
    expect(t.legal('c')).toMatchObject({ canBet: true, minBet: 15, maxRaiseTo: 15 });
    t.act('c', 'bet', 15);
    expect(t.of('action').at(-1)).toMatchObject({ action: 'bet', to: 15, allIn: true });
    // The short bet does not shrink the raise: it still goes a full big blind on top.
    expect(t.legal('a')).toMatchObject({ callAmount: 15, minRaiseTo: 35 });
  });

  it('a short all-in does not reopen the betting for players who have acted', () => {
    // Button d, small blind a, big blind b with 125 behind after the blind.
    const t = new Table({ stacks: [1000, 145, 1000, 1000], button: 3 }).deal();
    t.act('c', 'call').act('d', 'call').act('a', 'call').act('b', 'check');
    expect(t.turn).toBe('a');
    t.act('a', 'bet', 100).act('b', 'allIn');
    expect(t.of('action').at(-1)).toMatchObject({ player: 'b', action: 'raise', to: 125, allIn: true });
    // c has not acted yet: free to raise, by a full 100 on top of 125.
    expect(t.legal('c')).toMatchObject({ callAmount: 125, canRaise: true, minRaiseTo: 225 });
    t.act('c', 'call').act('d', 'fold');
    // a already acted and faces only 25 more: call or fold.
    expect(t.turn).toBe('a');
    expect(t.legal('a')).toMatchObject({ callAmount: 25, canCall: true, canRaise: false, canAllIn: false, minRaiseTo: 0, maxRaiseTo: 0 });
    expect(t.refuse('a', 'raise', 400)).toBe('cannotRaise');
    expect(t.refuse('a', 'allIn')).toBe('cannotRaise');
    t.act('a', 'call');
    expect(t.state.hand!.street).toBe('turn');
    expect(t.turn).toBe('a');
  });

  it('a full raise after a short all-in reopens the betting', () => {
    const t = new Table({ stacks: [1000, 145, 1000, 1000], button: 3 }).deal();
    t.act('c', 'call').act('d', 'call').act('a', 'call').act('b', 'check');
    t.act('a', 'bet', 100).act('b', 'allIn').act('c', 'raise', 225).act('d', 'fold');
    expect(t.legal('a')).toMatchObject({ callAmount: 125, canRaise: true, minRaiseTo: 325 });
  });

  it('two short all-ins that add up to a full raise reopen the betting for the first bettor only', () => {
    const t = new Table({ stacks: [1000, 145, 1000, 220], button: 3 }).deal();
    t.act('c', 'call').act('d', 'call').act('a', 'call').act('b', 'check');
    t.act('a', 'bet', 100).act('b', 'allIn').act('c', 'call').act('d', 'allIn');
    expect(t.of('action').at(-1)).toMatchObject({ player: 'd', action: 'raise', to: 200, allIn: true });
    // a bet 100 and now faces 200: a full raise.
    expect(t.legal('a')).toMatchObject({ callAmount: 100, canRaise: true, minRaiseTo: 300 });
    t.act('a', 'call');
    // c called 125 and faces 75 more: less than a full raise.
    expect(t.legal('c')).toMatchObject({ callAmount: 75, canRaise: false });
    t.act('c', 'call');
    expect(t.state.hand!.street).toBe('turn');
  });
});

describe('short blinds', () => {
  it('a big blind that cannot cover posts what it has; the bet to call stays a full big blind', () => {
    const t = new Table({ stacks: [1000, 1000, 15, 1000], button: 0 }).deal();
    expect(t.of('blindPosted')[1]).toEqual({ type: 'blindPosted', player: 'c', kind: 'big', amount: 15, allIn: true });
    expect(t.legal('d')).toMatchObject({ callAmount: 20, minRaiseTo: 40 });
    t.act('d', 'call').act('a', 'fold');
    expect(t.legal('b').callAmount).toBe(10);
    t.act('b', 'call');
    expect(t.state.hand!.street).toBe('flop');
    expect(potsOf(t.state)).toEqual([
      { amount: 45, eligible: ['b', 'c', 'd'] },
      { amount: 10, eligible: ['b', 'd'] },
    ]);
  });

  it('a small blind that cannot cover is all-in', () => {
    const t = new Table({ stacks: [1000, 5, 1000], button: 0 }).deal();
    expect(t.of('blindPosted')[0]).toEqual({ type: 'blindPosted', player: 'b', kind: 'small', amount: 5, allIn: true });
    expect(t.turn).toBe('a');
    t.act('a', 'fold');
    // The big blind has nobody left to bet against: its extra 15 come back and the board is run out.
    expect(t.state.phase).toBe('handEnd');
    expect(t.of('uncalledReturned')).toEqual([{ type: 'uncalledReturned', player: 'c', amount: 15 }]);
    expect(t.state.lastHand!.pots).toHaveLength(1);
    expect(t.state.lastHand!.pots[0]!.amount).toBe(10);
  });

  it('heads-up against a short big blind the call is the real size', () => {
    const t = new Table({ stacks: [1000, 15], button: 0 }).deal({ a: 'SA HA', b: 'DJ C10' }, DRY);
    expect(t.legal('a')).toMatchObject({ callAmount: 5, canRaise: false, canAllIn: false });
    t.act('a', 'call');
    expect(t.state.phase).toBe('matchEnd');
    expect(t.stacks()).toEqual([1015, 0]);
    expect(t.of('uncalledReturned')).toEqual([]);
  });

  it('heads-up with a short small blind the hand plays itself', () => {
    const t = new Table({ stacks: [5, 1000], button: 0 }).deal();
    expect(t.state.phase === 'handEnd' || t.state.phase === 'matchEnd').toBe(true);
    expect(t.of('uncalledReturned')).toEqual([{ type: 'uncalledReturned', player: 'b', amount: 15 }]);
    expect(t.of('runout')).toHaveLength(1);
    expect(t.of('street')).toHaveLength(3);
    expect(t.stacks().reduce((x, y) => x + y)).toBe(1005);
    expect(t.state.lastHand!.pots[0]!.amount).toBe(10);
  });
});

describe('pots', () => {
  it('builds side pots for three all-ins of different sizes and keeps folded money in', () => {
    // Button c, small blind d, big blind e.
    const t = new Table({ stacks: [100, 300, 600, 1000, 1000], button: 2 });
    t.deal({ a: 'SA HA', b: 'SK HK', c: 'SQ HQ', d: 'SJ HJ' }, DRY);
    t.act('a', 'allIn').act('b', 'allIn').act('c', 'allIn');
    expect(t.legal('d')).toMatchObject({ callAmount: 590, canRaise: true });
    expect(potsOf(t.state)).toEqual([
      { amount: 330, eligible: ['a', 'b', 'c', 'd', 'e'] },
      { amount: 400, eligible: ['b', 'c', 'd', 'e'] },
      { amount: 300, eligible: ['c', 'd', 'e'] },
    ]);
    t.act('d', 'call').act('e', 'fold');
    expect(t.state.phase).toBe('handEnd');
    expect(t.state.lastHand!.pots).toEqual([
      { amount: 420, eligible: ['a', 'b', 'c', 'd'], winners: [{ player: 'a', amount: 420 }] },
      { amount: 600, eligible: ['b', 'c', 'd'], winners: [{ player: 'b', amount: 600 }] },
      { amount: 600, eligible: ['c', 'd'], winners: [{ player: 'c', amount: 600 }] },
    ]);
    expect(t.stacks()).toEqual([420, 600, 600, 400, 980]);
    expect(t.state.lastHand!.net).toEqual({ a: 320, b: 300, c: 0, d: -600, e: -20 });
    // With a player all-in every hand is tabled.
    expect(t.of('shown').map((e) => e.player).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(t.of('mucked')).toEqual([]);
  });

  it('builds side pots for four all-ins and ranks players who bust together by their starting chips', () => {
    const t = new Table({ stacks: [100, 300, 600, 1000, 2000], button: 2 });
    t.deal({ c: 'SA HA', a: 'SK HK', e: 'SQ HQ', b: 'SJ HJ', d: 'S10 H10' }, DRY);
    t.act('a', 'allIn').act('b', 'allIn').act('c', 'allIn').act('d', 'allIn').act('e', 'call');
    expect(t.state.lastHand!.pots).toEqual([
      { amount: 500, eligible: ['a', 'b', 'c', 'd', 'e'], winners: [{ player: 'c', amount: 500 }] },
      { amount: 800, eligible: ['b', 'c', 'd', 'e'], winners: [{ player: 'c', amount: 800 }] },
      { amount: 900, eligible: ['c', 'd', 'e'], winners: [{ player: 'c', amount: 900 }] },
      { amount: 800, eligible: ['d', 'e'], winners: [{ player: 'e', amount: 800 }] },
    ]);
    expect(t.stacks()).toEqual([0, 0, 2200, 0, 1800]);
    // Fewer chips at the start of the hand means the lower place.
    expect(t.of('busted')).toEqual([
      { type: 'busted', player: 'a', place: 5 },
      { type: 'busted', player: 'b', place: 4 },
      { type: 'busted', player: 'd', place: 3 },
    ]);
    expect(t.state.bustOrder).toEqual(['a', 'b', 'd']);
    expect(standings(t.state)).toEqual(['c', 'e', 'd', 'b', 'a']);
    expect(t.state.seats.map((s) => s.out)).toEqual([true, true, false, true, false]);
  });

  it('gives a side pot to the second best hand when the best one is all-in for less', () => {
    const t = new Table({ stacks: [200, 1000, 1000], button: 0 });
    t.deal({ a: 'SA HA', b: 'SK HK', c: 'SQ HQ' }, DRY);
    t.act('a', 'allIn').act('b', 'call').act('c', 'call');
    t.act('b', 'bet', 300).act('c', 'call');
    t.checkDown();
    expect(t.state.lastHand!.pots.map((p) => [p.amount, p.winners])).toEqual([
      [600, [{ player: 'a', amount: 600 }]],
      [600, [{ player: 'b', amount: 600 }]],
    ]);
    expect(t.stacks()).toEqual([600, 1100, 500]);
  });

  it('returns an uncalled bet when everybody folds', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    t.act('a', 'raise', 60).act('b', 'fold').act('c', 'fold');
    expect(t.of('uncalledReturned')).toEqual([{ type: 'uncalledReturned', player: 'a', amount: 40 }]);
    expect(t.of('potAwarded')).toEqual([{ type: 'potAwarded', index: 0, amount: 50, winners: [{ player: 'a', amount: 50 }] }]);
    expect(t.stacks()).toEqual([1030, 990, 980]);
    // Nobody has to show.
    expect(t.of('shown')).toEqual([]);
    expect(t.state.lastHand!.shown).toEqual([]);
    expect(viewFor(t.state, 'b').seats[0]!.hole).toBeNull();
  });

  it('returns the part of an all-in that a shorter stack cannot call', () => {
    const t = new Table({ stacks: [1000, 300], button: 0 }).deal({ a: 'SA HA', b: 'DJ C10' }, DRY);
    t.act('a', 'allIn');
    expect(t.legal('b')).toMatchObject({ callAmount: 280, callIsAllIn: true, canRaise: false, canAllIn: true });
    t.act('b', 'allIn');
    expect(t.of('action').at(-1)).toMatchObject({ player: 'b', action: 'call', amount: 280, allIn: true });
    expect(t.of('uncalledReturned')).toEqual([{ type: 'uncalledReturned', player: 'a', amount: 700 }]);
    expect(t.state.lastHand!.pots).toEqual([{ amount: 600, eligible: ['a', 'b'], winners: [{ player: 'a', amount: 600 }] }]);
    expect(t.stacks()).toEqual([1300, 0]);
  });

  it('splits a tied pot and gives the odd chip to the first winner left of the button', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0, settings: { levels: [{ small: 5, big: 15 }] } });
    t.deal({}, 'S10 SJ SQ SK SA');
    t.act('a', 'call').act('b', 'fold').act('c', 'check').checkDown();
    expect(t.state.lastHand!.pots).toEqual([
      {
        amount: 35,
        eligible: ['a', 'c'],
        winners: [
          { player: 'c', amount: 18 },
          { player: 'a', amount: 17 },
        ],
      },
    ]);
    expect(t.stacks()).toEqual([1002, 995, 1003]);
  });

  it('hands out several odd chips one at a time in seat order', () => {
    const t = new Table({ stacks: [1000, 1000, 1000, 1000], button: 1, settings: { levels: [{ small: 5, big: 15 }] } });
    // Button b, small blind c, big blind d. The small blind folds, three players tie for 50.
    t.deal({}, 'S10 SJ SQ SK SA');
    t.act('a', 'call').act('b', 'call').act('c', 'fold').act('d', 'check').checkDown();
    expect(t.state.lastHand!.pots[0]!.winners).toEqual([
      { player: 'd', amount: 17 },
      { player: 'a', amount: 17 },
      { player: 'b', amount: 16 },
    ]);
  });
});

describe('showdown', () => {
  function river(holes: Record<string, string>, autoMuck = true) {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0, settings: { autoMuck } }).deal(holes, DRY);
    t.act('a', 'call').act('b', 'fold').act('c', 'check');
    t.act('c', 'check').act('a', 'check').act('c', 'check').act('a', 'check');
    return t;
  }
  const order = (t: Table) => t.log.filter((e) => e.type === 'shown' || e.type === 'mucked').map((e) => [e.type, (e as { player: string }).player]);

  it('the last aggressor on the river shows first and a beaten caller mucks', () => {
    const t = river({ a: 'SA HA', c: 'SK HK' });
    t.act('c', 'check').act('a', 'bet', 40).act('c', 'call');
    expect(order(t)).toEqual([
      ['shown', 'a'],
      ['mucked', 'c'],
    ]);
    expect(t.state.lastHand!.shown.map((s) => s.player)).toEqual(['a']);
    expect(t.state.lastHand!.shown[0]!.hand!.name).toBe('Pair of aces');
    expect(t.state.lastHand!.mucked).toEqual(['c']);
    // The mucked hand stays hidden from everybody else.
    expect(viewFor(t.state, 'a').seats[2]).toMatchObject({ hole: null, mucked: true, shown: false });
    expect(viewFor(t.state, null).seats[2]!.hole).toBeNull();
    expect(viewFor(t.state, 'c').seats[2]!.hole).toHaveLength(2);
    expect(JSON.stringify(t.log)).not.toContain('"SK"');
  });

  it('a caller who wins shows after the aggressor', () => {
    const t = river({ a: 'SK HK', c: 'SA HA' });
    t.act('c', 'check').act('a', 'bet', 40).act('c', 'call');
    expect(order(t)).toEqual([
      ['shown', 'a'],
      ['shown', 'c'],
    ]);
    expect(t.stack('c')).toBe(1070);
  });

  it('without a bet on the river the first seat left of the button shows first', () => {
    const loserFirst = river({ a: 'SA HA', c: 'SK HK' });
    loserFirst.act('c', 'check').act('a', 'check');
    expect(order(loserFirst)).toEqual([
      ['shown', 'c'],
      ['shown', 'a'],
    ]);
    const winnerFirst = river({ a: 'SK HK', c: 'SA HA' });
    winnerFirst.act('c', 'check').act('a', 'check');
    expect(order(winnerFirst)).toEqual([
      ['shown', 'c'],
      ['mucked', 'a'],
    ]);
  });

  it('a bet on an earlier street does not decide who shows first', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal({ a: 'SK HK', c: 'SA HA' }, DRY);
    t.act('a', 'raise', 60).act('b', 'fold').act('c', 'call').checkDown();
    expect(order(t)).toEqual([
      ['shown', 'c'],
      ['mucked', 'a'],
    ]);
  });

  it('shows every hand when auto muck is off, and tied hands always', () => {
    const t = river({ a: 'SA HA', c: 'SK HK' }, false);
    t.act('c', 'check').act('a', 'bet', 40).act('c', 'call');
    expect(order(t)).toEqual([
      ['shown', 'a'],
      ['shown', 'c'],
    ]);
    const tie = river({ a: 'SA HK', c: 'DA CK' });
    tie.act('c', 'check').act('a', 'bet', 40).act('c', 'call');
    expect(order(tie)).toEqual([
      ['shown', 'a'],
      ['shown', 'c'],
    ]);
    expect(tie.stacks()).toEqual([1005, 990, 1005]);
  });

  it('turns the hands face up and runs out the board when everybody is all-in', () => {
    const t = new Table({ stacks: [500, 1000, 1000], button: 0 }).deal({ a: 'SA HA', c: 'SK HK' }, DRY);
    t.act('a', 'allIn').act('b', 'fold');
    expect(viewFor(t.state, 'c').seats[0]!.hole).toBeNull();
    t.act('c', 'call');
    expect(t.events.map((e) => e.type)).toEqual([
      'action',
      'runout',
      'street',
      'street',
      'street',
      'shown',
      'shown',
      'potAwarded',
      'handEnded',
    ]);
    const runout = t.of('runout')[0]!;
    expect(runout.hands).toEqual([
      { player: 'c', cards: t.state.hand!.seats[2]!.hole },
      { player: 'a', cards: t.state.hand!.seats[0]!.hole },
    ]);
    expect(t.state.hand!.runout).toBe(true);
    expect(viewFor(t.state, null).seats.map((s) => s.hole?.length ?? 0)).toEqual([2, 0, 2]);
    expect(t.stacks()).toEqual([1010, 990, 500]);
  });

  it('runs out the board when only one player has chips left', () => {
    const t = new Table({ stacks: [300, 1000, 1000], button: 0 }).deal({ a: 'SA HA', b: 'SK HK', c: 'SQ HQ' }, DRY);
    t.act('a', 'call').act('b', 'call').act('c', 'check');
    t.act('b', 'bet', 100).act('c', 'fold').act('a', 'allIn');
    expect(t.legal('b')).toMatchObject({ callAmount: 180, canRaise: false });
    t.act('b', 'call');
    expect(t.of('runout')).toHaveLength(1);
    expect(t.of('street').map((e) => e.street)).toEqual(['flop', 'turn', 'river']);
    expect(t.stacks()).toEqual([620, 700, 980]);
  });
});

describe('button and blinds across busts', () => {
  const positions = (t: Table) => [t.state.button, t.state.sbSeat, t.state.bbSeat];
  const blinds = (t: Table) => t.of('blindPosted').map((e) => [e.player, e.kind]);
  function foldAround(t: Table) {
    while (t.state.phase === 'betting') t.act(t.turn!, timeoutAction(t.state, t.turn!)!);
  }

  it('moves button and blinds one seat on a full table', () => {
    const t = new Table({ stacks: [1000, 1000, 1000, 1000], button: 0 }).deal();
    expect(positions(t)).toEqual([0, 1, 2]);
    foldAround(t);
    t.deal();
    expect(positions(t)).toEqual([1, 2, 3]);
    foldAround(t);
    t.deal();
    expect(positions(t)).toEqual([2, 3, 0]);
  });

  it('dead button: the small blind busts, the button stops at the empty seat', () => {
    const t = new Table({ stacks: [1000, 200, 1000, 1000], button: 0 }).bust('b', 'a');
    expect(t.state.seats[1]!.out).toBe(true);
    t.deal();
    // The big blind moved one seat on, last hand's big blind posts the small blind.
    expect(positions(t)).toEqual([1, 2, 3]);
    expect(blinds(t)).toEqual([
      ['c', 'small'],
      ['d', 'big'],
    ]);
    expect(t.turn).toBe('a');
    t.act('a', 'call').act('c', 'call').act('d', 'check');
    // After the flop the first live seat left of the dead button starts.
    expect(t.turn).toBe('c');
    t.act('c', 'bet', 20).act('d', 'fold').act('a', 'fold');
    t.deal();
    expect(positions(t)).toEqual([2, 3, 0]);
    expect(blinds(t)).toEqual([
      ['d', 'small'],
      ['a', 'big'],
    ]);
  });

  it('dead small blind: the big blind busts, nobody posts the small blind in the next hand', () => {
    const t = new Table({ stacks: [1000, 1000, 200, 1000], button: 0 }).bust('c', 'a');
    expect(t.state.seats[2]!.out).toBe(true);
    t.deal();
    expect(positions(t)).toEqual([1, 2, 3]);
    expect(blinds(t)).toEqual([['d', 'big']]);
    expect(t.turn).toBe('a');
    foldAround(t);
    expect(t.stack('d')).toBe(1000);
    // Then the button is dead: it sits on the empty seat.
    t.deal();
    expect(positions(t)).toEqual([2, 3, 0]);
    expect(blinds(t)).toEqual([
      ['d', 'small'],
      ['a', 'big'],
    ]);
    expect(t.turn).toBe('b');
    foldAround(t);
    t.deal();
    expect(positions(t)).toEqual([3, 0, 1]);
  });

  it('nobody skips or repeats the big blind when small and big blind bust together', () => {
    const t = new Table({ stacks: [3000, 200, 200, 1000, 1000], button: 0 });
    t.deal({ a: 'SA HA', b: 'D7 C2', c: 'D8 C3' }, 'SK H9 D4 C10 SJ');
    t.act('d', 'fold').act('e', 'fold').act('a', 'call').act('b', 'allIn').act('c', 'allIn').act('a', 'call');
    expect(t.state.seats.map((s) => s.out)).toEqual([false, true, true, false, false]);
    t.deal();
    expect(positions(t)).toEqual([1, 2, 3]);
    expect(blinds(t)).toEqual([['d', 'big']]);
    foldAround(t);
    t.deal();
    expect(positions(t)).toEqual([2, 3, 4]);
    expect(blinds(t)).toEqual([
      ['d', 'small'],
      ['e', 'big'],
    ]);
  });

  it('going heads-up nobody is big blind twice in a row', () => {
    // The big blind busts: the blind moves on to the next player.
    const one = new Table({ stacks: [1000, 1000, 200], button: 0 }).bust('c', 'a').deal();
    expect(positions(one)).toEqual([1, 1, 0]);
    expect(one.turn).toBe('b');
    // The small blind busts: last hand's big blind now has the button and the small blind.
    const two = new Table({ stacks: [1000, 200, 1000], button: 0 }).bust('b', 'a').deal();
    expect(positions(two)).toEqual([2, 2, 0]);
    // The button busts.
    const three = new Table({ stacks: [200, 1000, 1000], button: 0 }).bust('a', 'b').deal();
    expect(positions(three)).toEqual([2, 2, 1]);
    expect(blinds(three)).toEqual([
      ['c', 'small'],
      ['b', 'big'],
    ]);
  });
});

describe('tournament flow', () => {
  it('raises the blinds after a fixed number of hands and stays on the last level', () => {
    const levels = [
      { small: 10, big: 20 },
      { small: 20, big: 40 },
      { small: 50, big: 100 },
    ];
    const t = new Table({ stacks: [5000, 5000, 5000], button: 0, settings: { levels, handsPerLevel: 2 } });
    const seen: number[] = [];
    for (let handNo = 1; handNo <= 8; handNo++) {
      t.deal();
      seen.push(t.state.hand!.blinds.big);
      const view = viewFor(t.state, 'a');
      expect(view.blinds).toEqual(t.state.hand!.blinds);
      if (handNo === 1) expect(view).toMatchObject({ level: 0, handsLeftOnLevel: 2, nextBlinds: { small: 20, big: 40 } });
      if (handNo === 2) expect(view.handsLeftOnLevel).toBe(1);
      if (handNo === 3) {
        expect(t.of('levelUp')).toEqual([{ type: 'levelUp', level: 1, blinds: { small: 20, big: 40 } }]);
        expect(t.events[0]!.type).toBe('levelUp');
      } else if (handNo !== 5) {
        expect(t.of('levelUp')).toEqual([]);
      }
      if (handNo === 6) expect(view).toMatchObject({ level: 2, handsLeftOnLevel: 0, nextBlinds: null });
      while (t.state.phase === 'betting') t.act(t.turn!, timeoutAction(t.state, t.turn!)!);
    }
    expect(seen).toEqual([20, 20, 40, 40, 100, 100, 100, 100]);
  });

  it('ends the match when one player holds all chips', () => {
    const t = new Table({ stacks: [1000, 200, 300], button: 0 }).bust('b', 'a');
    expect(t.state.phase).toBe('handEnd');
    expect(t.state.seats[1]).toMatchObject({ out: true, place: 3 });
    expect(standings(t.state)).toEqual(['a', 'c', 'b']);
    t.bust('c', 'a');
    expect(t.state.phase).toBe('matchEnd');
    expect(t.state.standings).toEqual(['a', 'c', 'b']);
    expect(t.events.slice(-3).map((e) => e.type)).toEqual(['handEnded', 'busted', 'matchEnded']);
    expect(t.state.seats.map((s) => s.place)).toEqual([1, 3, 2]);
    expect(t.stacks()).toEqual([1500, 0, 0]);
    expect(startHand(t.state, seededRng(1))).toEqual({ ok: false, error: 'wrongPhase' });
    const view = viewFor(t.state, 'b');
    expect(view).toMatchObject({ phase: 'matchEnd', standings: ['a', 'c', 'b'], legal: null, turn: null });
  });

  it('orders equal stacks that bust together by seat from the left of the button', () => {
    const t = new Table({ stacks: [1000, 200, 200], button: 0 });
    t.deal({ a: 'SA HA', b: 'D7 C2', c: 'D8 C3' }, 'SK H9 D4 C10 SJ');
    t.act('a', 'call').act('b', 'allIn').act('c', 'call').act('a', 'call');
    expect(t.state.standings).toEqual(['a', 'c', 'b']);
  });

  it('posts a big blind ante as dead money in the main pot', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0, settings: { bigBlindAnte: true } }).deal();
    expect(t.of('blindPosted').map((e) => [e.player, e.kind, e.amount])).toEqual([
      ['b', 'small', 10],
      ['c', 'big', 20],
      ['c', 'ante', 20],
    ]);
    expect(viewFor(t.state, 'a')).toMatchObject({ pot: 50, currentBet: 20 });
    expect(t.legal('a')).toMatchObject({ callAmount: 20, minRaiseTo: 40, pot: 50 });
    t.act('a', 'fold').act('b', 'fold');
    expect(t.stacks()).toEqual([1000, 990, 1010]);

    // The blind comes first, the ante from what is left; a short stack can still win the whole main pot.
    const short = new Table({ stacks: [1000, 1000, 30], button: 0, settings: { bigBlindAnte: true } });
    short.deal({ c: 'SA HA', a: 'SK HK' }, DRY);
    expect(short.of('blindPosted').at(-1)).toEqual({ type: 'blindPosted', player: 'c', kind: 'ante', amount: 10, allIn: true });
    short.act('a', 'call').act('b', 'fold');
    expect(short.state.lastHand!.pots).toEqual([{ amount: 60, eligible: ['a', 'c'], winners: [{ player: 'c', amount: 60 }] }]);
    expect(short.stacks()).toEqual([980, 990, 60]);
  });

  it('checks for an absent player when possible and folds otherwise', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    expect(timeoutAction(t.state, 'a')).toEqual({ type: 'fold' });
    expect(timeoutAction(t.state, 'b')).toBeNull();
    t.act('a', 'call').act('b', 'call');
    expect(timeoutAction(t.state, 'c')).toEqual({ type: 'check' });
    t.act('c', 'check');
    expect(timeoutAction(t.state, 'b')).toEqual({ type: 'check' });
    t.act('b', 'bet', 40);
    expect(timeoutAction(t.state, 'c')).toEqual({ type: 'fold' });
  });
});

describe('errors', () => {
  it('refuses actions out of turn, from outside the hand and in the wrong phase', () => {
    const waiting = createMatch({}, ['a', 'b', 'c'], seededRng(3));
    expect(applyAction(waiting, 'a', { type: 'fold' })).toEqual({ ok: false, error: 'wrongPhase' });
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    expect(startHand(t.state, seededRng(1))).toEqual({ ok: false, error: 'wrongPhase' });
    expect(t.refuse('b', 'call')).toBe('notYourTurn');
    expect(t.refuse('nobody', 'call')).toBe('notInHand');
    expect(legalActions(t.state, 'b')).toBeNull();
    expect(legalActions(t.state, 'nobody')).toBeNull();
    t.act('a', 'fold');
    expect(t.refuse('a', 'call')).toBe('notInHand');
    const before = JSON.stringify(t.state);
    expect(t.refuse('b', 'raise', 5)).toBe('raiseTooSmall');
    expect(t.refuse('b', 'raise', -40)).toBe('badAmount');
    expect(t.refuse('b', 'raise', Number.NaN)).toBe('badAmount');
    expect(JSON.stringify(t.state)).toBe(before);
    t.act('b', 'fold');
    expect(t.refuse('c', 'check')).toBe('wrongPhase');
  });

  it('does not change the state it is given', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal();
    const frozen = JSON.stringify(t.state);
    const res = applyAction(t.state, 'a', { type: 'raise', amount: 100 });
    expect(res.ok).toBe(true);
    expect(JSON.stringify(t.state)).toBe(frozen);
  });
});

describe('views', () => {
  it('shows a player their own cards and hand, and nobody the deck', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal({ a: 'SA HA', b: 'SK HK' }, DRY);
    t.act('a', 'call').act('b', 'call').act('c', 'check');
    const a = viewFor(t.state, 'a');
    expect(a.you).toBe('a');
    expect(a.hole.map((c) => c.id)).toEqual(['SA', 'HA']);
    expect(a.seats.map((s) => s.hole?.map((c) => c.id) ?? null)).toEqual([['SA', 'HA'], null, null]);
    expect(a.yourHand).toMatchObject({ category: 'pair', name: 'Pair of aces' });
    expect(a).toMatchObject({ street: 'flop', pot: 60, turn: 'b', legal: null, button: 0, sbSeat: 1, bbSeat: 2 });
    expect(a.board.map((c) => c.id)).toEqual(['D2', 'C7', 'D9']);
    expect(a.seats[1]).toMatchObject({ id: 'b', seat: 1, stack: 980, inHand: true, folded: false, bet: 0, total: 20, last: null });
    const b = viewFor(t.state, 'b');
    expect(b.legal).toMatchObject({ canCheck: true, canBet: true, minBet: 20, maxRaiseTo: 980 });
    expect(b.legal).toEqual(legalActions(t.state, 'b'));
    const text = JSON.stringify(a);
    expect(text).not.toContain('"SK"');
    expect(text).not.toContain('deck');
    expect(text).not.toContain('burned');
    const spectator = viewFor(t.state, null);
    expect(spectator.you).toBeNull();
    expect(spectator.hole).toEqual([]);
    expect(spectator.seats.every((s) => s.hole === null)).toBe(true);
    expect(viewFor(t.state, 'stranger')).toEqual(spectator);
  });

  it('gives a player who is out the public view', () => {
    const t = new Table({ stacks: [1000, 200, 1000], button: 0 }).bust('b', 'a').deal();
    const out = viewFor(t.state, 'b');
    expect(out.you).toBe('b');
    expect(out.hole).toEqual([]);
    expect(out.legal).toBeNull();
    expect(out.seats[1]).toMatchObject({ out: true, place: 3, inHand: false, hole: null });
    expect({ ...out, you: null }).toEqual(viewFor(t.state, null));
  });

  it('keeps every event free of hidden cards', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal({ a: 'SA HA', b: 'SK HK', c: 'SQ HQ' }, DRY);
    t.act('a', 'raise', 60).act('b', 'call').act('c', 'fold').act('b', 'check').act('a', 'bet', 100).act('b', 'fold');
    const text = JSON.stringify(t.log satisfies GameEvent[]);
    for (const hidden of ['SA', 'HA', 'SK', 'HK', 'SQ', 'HQ']) expect(text).not.toContain(`"${hidden}"`);
  });
});
