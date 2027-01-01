/**
 * Independent rules audit. Everything in the "reference" section is a second implementation that
 * shares no code with the engine: hand ranking by brute force over the 21 five card subsets, pots
 * from chip layers, uncalled bets, showdown order, button and blind movement, and the betting
 * limits. Random matches are played through the engine and compared with it step by step.
 */
import { describe, expect, it } from 'vitest';
import {
  applyAction,
  botStyleFor,
  BOT_STYLES,
  buildDeck,
  cards,
  chooseAction,
  compareHands,
  createMatch,
  evaluate,
  legalActions,
  seededRng,
  shuffle,
  startHand,
  timeoutAction,
  viewFor,
  type Action,
  type Card,
  type GameEvent,
  type LegalActions,
  type MatchState,
  type PlayerView,
  type Rng,
} from '../src/index';
import { seat, Table } from './helpers';

// ---------------------------------------------------------------------------
// Reference: hand ranking
// ---------------------------------------------------------------------------

/** Score of exactly five cards as a list compared from the left: [category, tie breakers...]. */
function score5(five: readonly Card[]): number[] {
  const ranks = five.map((c) => c.rank).sort((a, b) => b - a);
  const flush = five.every((c) => c.suit === five[0]!.suit);
  const distinct = [...new Set(ranks)];
  let straightTop = 0;
  if (distinct.length === 5) {
    if (ranks[0]! - ranks[4]! === 4) straightTop = ranks[0]!;
    else if (ranks.join(',') === '14,5,4,3,2') straightTop = 5;
  }
  // Ranks grouped: more copies first, then higher rank.
  const groups = distinct
    .map((r) => ({ r, n: ranks.filter((x) => x === r).length }))
    .sort((a, b) => b.n - a.n || b.r - a.r);
  const shape = groups.map((g) => g.n).join('');
  const byGroup = groups.map((g) => g.r);
  if (flush && straightTop) return [8, straightTop];
  if (shape === '41') return [7, ...byGroup];
  if (shape === '32') return [6, ...byGroup];
  if (flush) return [5, ...ranks];
  if (straightTop) return [4, straightTop];
  if (shape === '311') return [3, ...byGroup];
  if (shape === '221') return [2, ...byGroup];
  if (shape === '2111') return [1, ...byGroup];
  return [0, ...ranks];
}

function compareScores(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function subsets5(hand: readonly Card[]): Card[][] {
  const out: Card[][] = [];
  const n = hand.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) out.push([hand[a]!, hand[b]!, hand[c]!, hand[d]!, hand[e]!]);
  return out;
}

/** Best of all five card subsets. */
function refScore(hand: readonly Card[]): number[] {
  let best: number[] | null = null;
  for (const five of subsets5(hand)) {
    const s = score5(five);
    if (!best || compareScores(s, best) > 0) best = s;
  }
  return best!;
}

/** One number per score so hands can be ranked with Math.max. */
function refValue(hand: readonly Card[]): number {
  return refScore(hand).reduce((acc, n, i) => acc + n * 15 ** (5 - i), 0);
}

const CATEGORY_NAMES = ['highCard', 'pair', 'twoPair', 'threeOfAKind', 'straight', 'flush', 'fullHouse', 'fourOfAKind', 'straightFlush'];

// ---------------------------------------------------------------------------
// Reference: pots
// ---------------------------------------------------------------------------

interface RefPlayer {
  id: string;
  /** Chips put in during the hand, before any uncalled bet is returned, without an ante. */
  gross: number;
  folded: boolean;
  /** Hand strength; only read for players who did not fold. */
  value: number;
}

interface RefPot {
  amount: number;
  eligible: string[];
  winners: { player: string; amount: number }[];
}

/** The part of the single highest contribution that no other player matched. */
function refUncalled(players: RefPlayer[]): { id: string; amount: number } | null {
  const sorted = [...players].sort((a, b) => b.gross - a.gross);
  const top = sorted[0]!;
  const second = sorted[1]?.gross ?? 0;
  if (top.folded || top.gross === second) return null;
  return { id: top.id, amount: top.gross - second };
}

/**
 * Pots from chip layers. `order` lists the player ids clockwise from the left of the button.
 * Every chip of every player sits in one layer; a layer belongs to the players who did not fold
 * and paid for it. Layers with the same owners are one pot.
 */
function refPots(players: RefPlayer[], ante: number, order: string[]): RefPot[] {
  const refund = refUncalled(players);
  const paid = new Map(players.map((p) => [p.id, p.gross - (refund && refund.id === p.id ? refund.amount : 0)]));
  const levels = [...new Set([...paid.values()])].filter((v) => v > 0).sort((a, b) => a - b);
  const pots: { amount: number; eligible: string[] }[] = [];
  let prev = 0;
  for (const level of levels) {
    const payers = players.filter((p) => paid.get(p.id)! >= level);
    const amount = payers.length * (level - prev);
    const eligible = payers.filter((p) => !p.folded).map((p) => p.id);
    const last = pots[pots.length - 1];
    if (last && (eligible.length === 0 || eligible.join() === last.eligible.join())) last.amount += amount;
    else if (eligible.length === 0) pots.push({ amount, eligible: players.filter((p) => !p.folded).map((p) => p.id) });
    else pots.push({ amount, eligible });
    prev = level;
  }
  if (pots.length === 0 && ante > 0) pots.push({ amount: 0, eligible: players.filter((p) => !p.folded).map((p) => p.id) });
  if (pots.length > 0) pots[0]!.amount += ante;
  const byId = new Map(players.map((p) => [p.id, p]));
  return pots.map((pot) => {
    const best = Math.max(...pot.eligible.map((id) => byId.get(id)!.value));
    const winners = order.filter((id) => pot.eligible.includes(id) && byId.get(id)!.value === best);
    const payout = new Map(winners.map((id) => [id, 0]));
    // One chip at a time, round and round from the left of the button: the plainest way to split.
    const share = Math.floor(pot.amount / winners.length);
    for (const id of winners) payout.set(id, share);
    let left = pot.amount - share * winners.length;
    for (let k = 0; left > 0; k++, left--) payout.set(winners[k % winners.length]!, payout.get(winners[k % winners.length]!)! + 1);
    return { amount: pot.amount, eligible: pot.eligible, winners: winners.map((id) => ({ player: id, amount: payout.get(id)! })) };
  });
}

// ---------------------------------------------------------------------------
// Reference: one hand followed through its events
// ---------------------------------------------------------------------------

interface HandTrack {
  handNo: number;
  button: number;
  sbSeat: number | null;
  bbSeat: number;
  bb: number;
  dealt: string[];
  startStack: Map<string, number>;
  gross: Map<string, number>;
  ante: number;
  antePayer: string | null;
  folded: Set<string>;
  street: 'preflop' | 'flop' | 'turn' | 'river';
  /** Betting model of the current street. */
  bet: Map<string, number>;
  maxBet: number;
  fullRaise: number;
  actedAt: Map<string, number>;
  riverAggressor: string | null;
  revealed: Set<string>;
  runout: boolean;
  returned: Map<string, number>;
  showOrder: { player: string; shown: boolean }[];
}

function newTrack(before: MatchState, events: GameEvent[]): HandTrack {
  const start = events.find((e) => e.type === 'handStarted');
  if (!start || start.type !== 'handStarted') throw new Error('no handStarted');
  return {
    handNo: start.handNo,
    button: start.button,
    sbSeat: start.sbSeat,
    bbSeat: start.bbSeat,
    bb: start.blinds.big,
    dealt: start.players,
    startStack: new Map(before.seats.map((s) => [s.id, s.stack])),
    gross: new Map(start.players.map((p) => [p, 0])),
    ante: 0,
    antePayer: null,
    folded: new Set(),
    street: 'preflop',
    bet: new Map(start.players.map((p) => [p, 0])),
    maxBet: start.blinds.big,
    fullRaise: start.blinds.big,
    actedAt: new Map(),
    riverAggressor: null,
    revealed: new Set(),
    runout: false,
    returned: new Map(),
    showOrder: [],
  };
}

function feed(t: HandTrack, events: GameEvent[]): void {
  for (const e of events) {
    switch (e.type) {
      case 'blindPosted':
        if (e.kind === 'ante') {
          t.ante += e.amount;
          t.antePayer = e.player;
        } else {
          t.gross.set(e.player, t.gross.get(e.player)! + e.amount);
          t.bet.set(e.player, e.amount);
        }
        break;
      case 'action':
        t.gross.set(e.player, t.gross.get(e.player)! + e.amount);
        t.bet.set(e.player, e.to);
        if (e.action === 'fold') t.folded.add(e.player);
        if (e.action === 'bet' || e.action === 'raise') {
          const size = e.to - t.maxBet;
          if (size >= t.fullRaise) t.fullRaise = size;
          t.maxBet = e.to;
          t.actedAt.set(e.player, e.to);
          if (t.street === 'river') t.riverAggressor = e.player;
        } else {
          t.actedAt.set(e.player, t.maxBet);
        }
        break;
      case 'street':
        t.street = e.street;
        for (const p of t.dealt) t.bet.set(p, 0);
        t.maxBet = 0;
        t.fullRaise = t.bb;
        t.actedAt.clear();
        break;
      case 'uncalledReturned':
        t.returned.set(e.player, (t.returned.get(e.player) ?? 0) + e.amount);
        break;
      case 'runout':
        t.runout = true;
        for (const h of e.hands) t.revealed.add(h.player);
        break;
      case 'shown':
        t.revealed.add(e.player);
        t.showOrder.push({ player: e.player, shown: true });
        break;
      case 'mucked':
        t.showOrder.push({ player: e.player, shown: false });
        break;
      default:
        break;
    }
  }
}

/** What the player on turn may do, from the event model alone. */
function refLegal(t: HandTrack, state: MatchState, player: string): Omit<LegalActions, 'pot' | 'canFold'> {
  const stackOf = (id: string) => state.seats.find((s) => s.id === id)!.stack;
  const live = t.dealt.filter((p) => !t.folded.has(p));
  const others = live.filter((p) => p !== player);
  const stack = stackOf(player);
  const bet = t.bet.get(player)!;
  const max = bet + stack;
  // Nobody pays more than the richest opponent could ever match.
  const reach = Math.max(...others.map((p) => t.bet.get(p)! + stackOf(p)));
  const call = Math.min(stack, Math.max(0, Math.min(t.maxBet, reach) - bet));
  const answer = others.some((p) => stackOf(p) > 0);
  const acted = t.actedAt.get(player);
  const facesFullRaise = acted === undefined || t.maxBet - acted >= t.fullRaise;
  const canBet = t.maxBet === 0 && stack > 0 && answer;
  const canRaise = t.maxBet > 0 && max > t.maxBet && answer && facesFullRaise;
  const callIsAllIn = call > 0 && call === stack;
  return {
    canCheck: call === 0,
    canCall: call > 0,
    callAmount: call,
    callIsAllIn,
    canBet,
    minBet: canBet ? Math.min(t.bb, max) : 0,
    canRaise,
    minRaiseTo: canRaise ? Math.min(t.maxBet + t.fullRaise, max) : 0,
    maxRaiseTo: canBet || canRaise ? max : 0,
    canAllIn: callIsAllIn || canBet || canRaise,
    currentBet: t.maxBet,
    bet,
  };
}

// ---------------------------------------------------------------------------
// The audited match: random play, every step compared with the reference
// ---------------------------------------------------------------------------

interface Tally {
  hands: number;
  showdowns: number;
  sidePots: number;
  splits: number;
  oddChips: number;
  refunds: number;
  mucks: number;
  runouts: number;
  deadButtons: number;
  deadSmalls: number;
  headsUpHands: number;
  blindAllIns: number;
  deadMoneyPots: number;
  multiBusts: number;
  matches: number;
}

function newTally(): Tally {
  return {
    hands: 0,
    showdowns: 0,
    sidePots: 0,
    splits: 0,
    oddChips: 0,
    refunds: 0,
    mucks: 0,
    runouts: 0,
    deadButtons: 0,
    deadSmalls: 0,
    headsUpHands: 0,
    blindAllIns: 0,
    deadMoneyPots: 0,
    multiBusts: 0,
    matches: 0,
  };
}

function must(cond: boolean, message: string, context: unknown): asserts cond {
  if (!cond) throw new Error(`${message}\n${JSON.stringify(context)}`);
}

function nextLiveSeat(state: MatchState, from: number): number {
  const n = state.seats.length;
  for (let k = 1; k <= n; k++) if (!state.seats[(from + k) % n]!.out) return (from + k) % n;
  throw new Error('nobody left');
}

/** Button and blinds of the new hand against the dead button rule, from the hand before. */
function checkPositions(before: MatchState, after: MatchState, tally: Tally): void {
  const live = before.seats.map((s, i) => (s.out ? -1 : i)).filter((i) => i >= 0);
  const bb = after.bbSeat!;
  must(!before.seats[bb]!.out, 'big blind on an empty seat', after);
  if (before.bbSeat !== null) {
    // The big blind moves exactly one live seat forward, always.
    must(bb === nextLiveSeat(before, before.bbSeat), 'big blind did not move one live seat forward', { before, after });
  }
  if (live.length === 2) {
    const other = live.find((i) => i !== bb)!;
    must(after.sbSeat === other && after.button === other, 'heads-up: the button must post the small blind', after);
    tally.headsUpHands++;
  } else if (before.bbSeat !== null) {
    must(after.sbSeat === before.bbSeat, 'small blind must sit where the big blind was', { before, after });
    must(after.button === before.sbSeat, 'button must sit where the small blind was', { before, after });
    if (before.seats[after.button]!.out) tally.deadButtons++;
    if (before.seats[after.sbSeat!]!.out) tally.deadSmalls++;
  } else {
    must(after.sbSeat === nextLiveSeat(before, after.button) && bb === nextLiveSeat(before, after.sbSeat!), 'first hand blinds', after);
  }
}

function firstWithChips(state: MatchState, t: HandTrack, afterSeat: number): number | null {
  const n = state.seats.length;
  for (let k = 1; k <= n; k++) {
    const i = (afterSeat + k) % n;
    const s = state.seats[i]!;
    if (t.dealt.includes(s.id) && !t.folded.has(s.id) && s.stack > 0) return i;
  }
  return null;
}

/** Card ids anywhere in a value. */
function cardIdsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) cardIdsIn(v, out);
  else if (typeof value === 'object' && value !== null) {
    const o = value as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.rank === 'number' && typeof o.suit === 'string') out.push(o.id);
    else for (const v of Object.values(o)) cardIdsIn(v, out);
  }
  return out;
}

/** No view may hold a card its owner cannot know. */
function checkViews(state: MatchState, t: HandTrack, only?: number): void {
  const hand = state.hand!;
  const board = new Set(hand.board.map((c) => c.id));
  const viewers = [...state.seats.map((s) => s.id), null];
  for (const viewer of only === undefined ? viewers : [viewers[only % viewers.length]!]) {
    const view = viewFor(state, viewer);
    if (state.phase === 'betting') {
      must(view.pots.reduce((a, pot) => a + pot.amount, 0) === view.pot, 'pots do not add up to the pot', view);
      must((view.legal !== null) === (viewer !== null && view.turn === viewer), 'legal actions only for the player on turn', view);
      for (const vs of view.seats) if (vs.inHand && !vs.folded) must(vs.allIn === (vs.stack === 0), 'all-in flag', view);
    }
    must(!('deck' in view) && !JSON.stringify(view).includes('"burned"') && !JSON.stringify(view).includes('"deck"'), 'deck in a view', view);
    const allowed = new Set(board);
    state.seats.forEach((s, i) => {
      const hs = hand.seats[i];
      if (hs && (s.id === viewer || t.revealed.has(s.id))) for (const c of hs.hole) allowed.add(c.id);
    });
    // The result of the hand before may still be in the view; its cards were public then.
    const current = { ...view, lastHand: view.lastHand && view.lastHand.handNo === state.handNo ? view.lastHand : null };
    for (const id of cardIdsIn(current)) must(allowed.has(id), `view of ${viewer} holds hidden card ${id}`, view);
    for (const vs of view.seats) {
      if (vs.hole && vs.id !== viewer) must(t.revealed.has(vs.id), `hole cards of ${vs.id} leaked to ${viewer}`, view);
    }
  }
}

function checkHandEnd(state: MatchState, t: HandTrack, autoMuck: boolean, tally: Tally): void {
  const hand = state.hand!;
  const result = state.lastHand!;
  const n = state.seats.length;
  const order: string[] = [];
  for (let k = 1; k <= n; k++) {
    const id = state.seats[(t.button + k) % n]!.id;
    if (t.dealt.includes(id)) order.push(id);
  }
  const live = order.filter((id) => !t.folded.has(id));
  const showdown = live.length > 1;
  if (showdown) must(hand.board.length === 5, 'showdown without a full board', state);
  const players: RefPlayer[] = t.dealt.map((id) => {
    const seatIndex = state.seats.findIndex((s) => s.id === id);
    const folded = t.folded.has(id);
    return {
      id,
      gross: t.gross.get(id)!,
      folded,
      value: showdown && !folded ? refValue([...hand.seats[seatIndex]!.hole, ...hand.board]) : 0,
    };
  });

  // Uncalled bet.
  const refund = refUncalled(players);
  const returned = [...t.returned.entries()];
  if (refund) {
    must(returned.length === 1 && returned[0]![0] === refund.id && returned[0]![1] === refund.amount, 'uncalled bet', { refund, returned, state });
    tally.refunds++;
  } else {
    must(returned.length === 0, 'chips returned although every bet was matched', { returned, state });
  }

  // Pots and stacks.
  const pots = refPots(players, t.ante, order);
  const won = new Map<string, number>();
  for (const pot of pots) for (const w of pot.winners) won.set(w.player, (won.get(w.player) ?? 0) + w.amount);
  for (const p of players) {
    const expected =
      t.startStack.get(p.id)! - p.gross - (t.antePayer === p.id ? t.ante : 0) + (refund && refund.id === p.id ? refund.amount : 0) + (won.get(p.id) ?? 0);
    const actual = state.seats.find((s) => s.id === p.id)!.stack;
    must(actual === expected, `stack of ${p.id}: engine ${actual}, reference ${expected}`, { pots, result, state });
    must(result.net[p.id] === expected - t.startStack.get(p.id)!, `net of ${p.id}`, result);
  }
  if (showdown) {
    tally.showdowns++;
    must(result.pots.length === pots.length, 'number of pots', { pots, engine: result.pots, state });
    pots.forEach((pot, i) => {
      const got = result.pots[i]!;
      must(got.amount === pot.amount, `pot ${i} amount`, { pots, engine: result.pots });
      must([...got.eligible].sort().join() === [...pot.eligible].sort().join(), `pot ${i} eligible`, { pots, engine: result.pots });
      must(JSON.stringify(got.winners) === JSON.stringify(pot.winners), `pot ${i} winners`, { pots, engine: result.pots });
      if (pot.winners.length > 1) tally.splits++;
      if (pot.amount % pot.winners.length !== 0) tally.oddChips++;
    });
    if (pots.length > 1) tally.sidePots++;
    const topLive = Math.max(...players.filter((p) => !p.folded).map((p) => p.gross));
    if (players.some((p) => p.folded && p.gross > Math.min(...players.filter((q) => !q.folded).map((q) => q.gross)))) tally.deadMoneyPots++;
    must(topLive > 0, 'showdown for nothing', state);

    // Who shows, in which order.
    const first = !t.runout && t.riverAggressor !== null && live.includes(t.riverAggressor) ? t.riverAggressor : live[0]!;
    const at = live.indexOf(first);
    const showOrder = [...live.slice(at), ...live.slice(0, at)];
    const paidOf = (id: string) => t.gross.get(id)! - (refund && refund.id === id ? refund.amount : 0) + (t.antePayer === id ? t.ante : 0);
    const somebodyAllIn = live.some((id) => t.startStack.get(id)! - paidOf(id) === 0);
    const allShow = t.runout || !autoMuck || somebodyAllIn;
    const winners = new Set(pots.flatMap((p) => p.winners.map((w) => w.player)));
    const byId = new Map(players.map((p) => [p.id, p]));
    let best = -1;
    const expected = showOrder.map((id) => {
      const value = byId.get(id)!.value;
      const shown = allShow || best < 0 || value >= best || winners.has(id);
      if (shown) best = Math.max(best, value);
      return { player: id, shown };
    });
    must(JSON.stringify(t.showOrder) === JSON.stringify(expected), 'showdown order or muck', { expected, got: t.showOrder, state });
    must(expected.filter((e) => !e.shown).map((e) => e.player).join() === result.mucked.join(), 'mucked list', result);
    must(result.shown.map((s) => s.player).join() === expected.filter((e) => e.shown).map((e) => e.player).join(), 'shown list', result);
    for (const s of result.shown) {
      const seatIndex = state.seats.findIndex((x) => x.id === s.player);
      must(s.cards.map((c) => c.id).join() === hand.seats[seatIndex]!.hole.map((c) => c.id).join(), 'shown cards', result);
      must(s.hand !== null && CATEGORY_NAMES[refScore([...s.cards, ...hand.board])[0]!] === (s.hand.category === 'royalFlush' ? 'straightFlush' : s.hand.category), 'category', s);
    }
    tally.mucks += result.mucked.length;
    if (t.runout) tally.runouts++;
  } else {
    must(result.shown.length === 0 && result.mucked.length === 0 && t.showOrder.length === 0, 'a hand won by a fold shows nothing', result);
    must(t.revealed.size === 0, 'cards revealed in a hand won by a fold', result);
  }

  // Busts: no chips left means out, the smaller starting stack takes the lower place.
  const bustedNow = t.dealt.filter((id) => state.seats.find((s) => s.id === id)!.stack === 0);
  must(result.busted.length === bustedNow.length, 'busted list', result);
  const liveAfter = state.seats.filter((s) => !s.out).length;
  result.busted.forEach((b, i) => {
    must(b.place === liveAfter + bustedNow.length - i, 'place of a busted player', result);
    if (i > 0) must(t.startStack.get(result.busted[i - 1]!.player)! <= t.startStack.get(b.player)!, 'bust order by starting chips', result);
    const s = state.seats.find((x) => x.id === b.player)!;
    must(s.out && s.place === b.place, 'busted seat not marked out', state);
  });
  if (bustedNow.length > 1) tally.multiBusts++;
  for (const s of state.seats) must(s.out === (s.stack === 0), 'out must mean no chips', state);
  must((liveAfter === 1) === (state.phase === 'matchEnd'), 'match end', state);
  if (state.phase === 'matchEnd') {
    const stand = state.standings!;
    must(stand.length === n && new Set(stand).size === n, 'standings list everybody once', state);
    stand.forEach((id, i) => must(state.seats.find((s) => s.id === id)!.place === i + 1, 'standings follow places', state));
  }
}

/** Fixes the cards of a freshly dealt hand so that ties and split pots are common. */
function rigTies(state: MatchState, rng: Rng): void {
  const hand = state.hand!;
  const r = rng();
  if (r > 0.3) return;
  const dealtSeats = hand.seats.map((hs, i) => (hs ? i : -1)).filter((i) => i >= 0);
  let board: Card[];
  const holes = new Map<number, Card[]>();
  if (r < 0.12) {
    // A straight on the board that no hole card improves: everybody plays the board.
    board = cards('SA HK DQ CJ S10');
  } else if (r < 0.22) {
    // Two players hold the same ranks.
    board = cards('S2 H7 D9 CJ S4');
    const [x, y] = shuffle(dealtSeats, rng);
    holes.set(x!, cards('SA HK'));
    if (y !== undefined) holes.set(y, cards('DA CK'));
  } else {
    // Three players with the same pair and kicker, when there are three.
    board = cards('SQ HQ D3 C8 S5');
    const [x, y, z] = shuffle(dealtSeats, rng);
    holes.set(x!, cards('SA H9'));
    if (y !== undefined) holes.set(y, cards('DA C9'));
    if (z !== undefined) holes.set(z, cards('CA D9'));
  }
  const taken = new Set([...board, ...[...holes.values()].flat()].map((c) => c.id));
  const low = r < 0.12;
  // Low cards first for the board case, so nobody makes a flush or a higher straight by accident.
  const free = shuffle(buildDeck().filter((c) => !taken.has(c.id)), rng).sort((a, b) => (low ? b.rank - a.rank : 0));
  for (const i of dealtSeats) hand.seats[i]!.hole = holes.get(i) ?? [free.pop()!, free.pop()!];
  const rest = [free.pop()!, board[0]!, board[1]!, board[2]!, free.pop()!, board[3]!, free.pop()!, board[4]!];
  hand.deck = [...free, ...rest.reverse()];
}

function wildAction(legal: LegalActions, rng: Rng, temper: number): Action {
  const r = rng();
  const passive: Action = legal.canCheck ? { type: 'check' } : { type: 'call' };
  if (r < 0.12) return { type: 'fold' };
  if (r < 0.12 + 0.2 * temper && legal.canAllIn) return { type: 'allIn' };
  if (r < 0.6) return passive;
  if (legal.canBet || legal.canRaise) {
    const min = legal.canBet ? legal.minBet : legal.minRaiseTo;
    const span = legal.maxRaiseTo - min;
    const amount = rng() < 0.5 ? min : min + Math.floor(rng() ** 3 * (span + 1));
    return { type: legal.canBet ? 'bet' : 'raise', amount: Math.min(legal.maxRaiseTo, amount) };
  }
  return passive;
}

function auditMatch(seed: number, tally: Tally): void {
  const rng = seededRng(seed * 7919 + 13);
  const seats = 2 + Math.floor(rng() * 7);
  const shape = rng();
  const deep = shape >= 0.7;
  const stacks = Array.from({ length: seats }, () => {
    if (shape < 0.2) return 300;
    if (shape < 0.4) return 1 + Math.floor(rng() * 60);
    if (!deep) return 1 + Math.floor(rng() ** 2 * 900);
    return 400 + Math.floor(rng() * 1200);
  });
  const autoMuck = rng() < 0.8;
  const ante = rng() < 0.3;
  let state = seat({
    stacks,
    button: Math.floor(rng() * seats),
    settings: {
      levels: [
        { small: 5, big: 10 },
        { small: 15, big: 25 },
        { small: 25, big: 50 },
        { small: 75, big: 150 },
      ],
      handsPerLevel: 3,
      autoMuck,
      bigBlindAnte: ante,
    },
    seed,
  });
  const total = stacks.reduce((a, b) => a + b, 0);
  // Deep stacks with few all-ins reach river bets, mucks and side pot betting.
  const temper = deep ? rng() * 0.15 : rng();
  tally.matches++;

  for (let guard = 0; guard < 3000 && state.phase !== 'matchEnd'; guard++) {
    const before = state;
    const started = startHand(state, rng);
    must(started.ok, 'startHand refused', state);
    if (!started.ok) return;
    state = started.state;
    tally.hands++;
    const t = newTrack(before, started.events);
    checkPositions(before, state, tally);
    // The level of the hand: three hands a level, the last level stays.
    const level = Math.min(3, Math.floor((state.handNo - 1) / 3));
    must(state.level === level && state.hand!.blinds.big === state.settings.levels[level]!.big, 'blind level', state);
    // Dealt in: everybody with chips and nobody else, two cards each.
    before.seats.forEach((s, i) => {
      const hs = state.hand!.seats[i];
      must((hs !== null) === s.stack > 0, 'dealt in must mean chips', state);
      if (hs) must(hs.hole.length === 2, 'two hole cards', state);
    });
    // Blinds: what the level asks or all the player has.
    for (const e of started.events) {
      if (e.type !== 'blindPosted') continue;
      const had = t.startStack.get(e.player)!;
      const asked = e.kind === 'small' ? state.hand!.blinds.small : state.hand!.blinds.big;
      if (e.kind === 'ante') {
        must(ante && e.player === state.seats[state.bbSeat!]!.id && e.amount === Math.min(asked, had - Math.min(asked, had)), 'ante', e);
      } else {
        must(e.amount === Math.min(asked, had), 'blind amount', e);
        must(e.player === state.seats[e.kind === 'small' ? state.sbSeat! : state.bbSeat!]!.id, 'blind payer', e);
        if (e.allIn) tally.blindAllIns++;
      }
      const paidBefore = e.kind === 'ante' ? Math.min(asked, had) : 0;
      must(e.allIn === (had - paidBefore - e.amount === 0), 'all-in flag of a blind', e);
    }
    const blindKinds = started.events.filter((e) => e.type === 'blindPosted').map((e) => (e.type === 'blindPosted' ? e.kind : ''));
    const sbLive = state.sbSeat !== null && !before.seats[state.sbSeat]!.out;
    must(blindKinds.filter((k) => k === 'small').length === (sbLive ? 1 : 0) && blindKinds.filter((k) => k === 'big').length === 1, 'blinds posted', started.events);
    feed(t, started.events);
    // Only a rigged deal when the hand is still open, so the events seen so far stay true.
    if (state.phase === 'betting' && !t.runout) rigTies(state, rng);

    let streetSeen = 'preflop';
    let expectFirst: number | null = firstWithChips(state, t, state.bbSeat!);
    for (let steps = 0; state.phase === 'betting'; steps++) {
      must(steps < 400, 'hand does not end', state);
      const hand = state.hand!;
      must(hand.turn !== null, 'betting without a player on turn', state);
      const turnSeat = hand.turn!;
      const id = state.seats[turnSeat]!.id;
      if (hand.street !== streetSeen) {
        streetSeen = hand.street;
        expectFirst = firstWithChips(state, t, t.button);
      }
      if (expectFirst !== null) {
        must(turnSeat === expectFirst, `first to act on the ${hand.street}: seat ${turnSeat}, expected ${expectFirst}`, state);
        expectFirst = null;
      }
      const legal = legalActions(state, id);
      must(legal !== null, 'no legal actions for the player on turn', state);
      const { pot, canFold, ...rest } = legal!;
      const ref = refLegal(t, state, id);
      must(JSON.stringify(rest) === JSON.stringify(ref), `legal actions of ${id}`, { engine: rest, ref, state });
      must(canFold, 'fold must be legal', legal);
      must(pot === [...t.gross.values()].reduce((a, b) => a + b, 0) + t.ante, 'pot size', { legal, state });
      // Nobody is asked when there is nothing to decide.
      must(ref.callAmount > 0 || ref.canBet || ref.canRaise || t.dealt.some((p) => p !== id && !t.folded.has(p) && state.seats.find((s) => s.id === p)!.stack > 0), 'asked without a decision', state);
      // Everybody else gets "not your turn".
      for (const s of state.seats) if (s.id !== id) must(legalActions(state, s.id) === null && timeoutAction(state, s.id) === null, 'two players on turn', state);
      // One viewer a step, taking turns; everybody when the hand is over.
      checkViews(state, t, steps + tally.hands);

      // Illegal amounts are refused.
      if (ref.canRaise && ref.minRaiseTo < ref.maxRaiseTo && ref.minRaiseTo - 1 > ref.currentBet) {
        const bad = applyAction(state, id, { type: 'raise', amount: ref.minRaiseTo - 1 });
        must(!bad.ok && bad.error === 'raiseTooSmall', 'raise below the minimum accepted', state);
      }
      if (!ref.canRaise && ref.currentBet > 0) {
        const bad = applyAction(state, id, { type: 'raise', amount: ref.currentBet + t.fullRaise });
        must(!bad.ok, 'raise accepted although the betting is not open', state);
      }
      if (!ref.canCheck) must(!applyAction(state, id, { type: 'check' }).ok, 'check accepted facing a bet', state);

      const action = wildAction(legal!, rng, temper);
      const res = applyAction(state, id, action);
      must(res.ok, `legal action refused: ${JSON.stringify(action)} ${res.ok ? '' : res.error}`, { legal, state });
      if (!res.ok) return;
      state = res.state;
      feed(t, res.events);
      must(state.seats.reduce((a, s) => a + s.stack, 0) + (state.phase === 'betting' ? [...t.gross.values()].reduce((a, b) => a + b, 0) + t.ante - [...t.returned.values()].reduce((a, b) => a + b, 0) : 0) === total, 'chips appeared or vanished', state);
      for (const s of state.seats) must(s.stack >= 0, 'negative stack', state);
    }
    checkViews(state, t);
    checkHandEnd(state, t, autoMuck, tally);
  }
  must(state.phase === 'matchEnd', 'match did not end', state);
}

describe('audit: hand ranking against brute force', () => {
  it('orders 30,000 random pairs of seven card hands like the 21 subset reference', () => {
    const rng = seededRng(20240);
    const deck = buildDeck();
    const seen = new Set<number>();
    for (let i = 0; i < 30000; i++) {
      const d = shuffle(deck, rng);
      const board = d.slice(0, 5);
      const a = [...d.slice(5, 7), ...board];
      const b = [...d.slice(7, 9), ...board];
      const want = Math.sign(compareScores(refScore(a), refScore(b)));
      expect(Math.sign(compareHands(a, b))).toBe(want);
      const rank = evaluate(a);
      const ref = refScore(a);
      seen.add(ref[0]!);
      expect(rank.category === 'royalFlush' ? 'straightFlush' : rank.category).toBe(CATEGORY_NAMES[ref[0]!]);
      // The five cards named are five of the seven and are that best hand.
      expect(rank.cards).toHaveLength(5);
      expect(new Set(rank.cards.map((c) => c.id)).size).toBe(5);
      expect(rank.cards.every((c) => a.some((x) => x.id === c.id))).toBe(true);
      expect(compareScores(score5(rank.cards), ref)).toBe(0);
    }
    expect(seen.size).toBeGreaterThanOrEqual(8);
  }, 120_000);

  it('orders hands drawn from a short deck, where the big hands are common', () => {
    const rng = seededRng(77);
    // Four suits of nine to ace plus the low cards of one suit: flushes, full houses, wheels, straight flushes.
    const deck = buildDeck().filter((c) => c.rank >= 9 || c.suit === 'S' || c.rank <= 3);
    const seen = new Map<number, number>();
    for (let i = 0; i < 20000; i++) {
      const d = shuffle(deck, rng);
      const size = 5 + Math.floor(rng() * 3);
      const a = d.slice(0, size);
      const b = d.slice(size, size * 2);
      expect(Math.sign(compareHands(a, b))).toBe(Math.sign(compareScores(refScore(a), refScore(b))));
      seen.set(refScore(a)[0]!, (seen.get(refScore(a)[0]!) ?? 0) + 1);
    }
    for (let cat = 0; cat <= 8; cat++) expect(seen.get(cat) ?? 0).toBeGreaterThan(0);
  }, 120_000);

  it('settles the classic close calls', () => {
    const win = (a: string, b: string, board: string) => Math.sign(compareHands([...cards(a), ...cards(board)], [...cards(b), ...cards(board)]));
    // Two pair: the fifth card decides.
    expect(win('SA H3', 'DK C3', 'SQ HQ D8 C8 S2')).toBe(1);
    // Two pair on the board and a third pair in the hand: the higher two pair plays, kicker from the rest.
    expect(win('S7 H7', 'DA C2', 'SQ HQ D8 C8 S3')).toBe(-1);
    // A higher pair in the hand replaces the lower pair of the board.
    expect(win('S9 H9', 'DA C2', 'SQ HQ D8 C8 S3')).toBe(1);
    // Counterfeited: both play queens and eights with the board ace.
    expect(win('S7 H7', 'D5 C5', 'SQ HQ D8 C8 SA')).toBe(0);
    // Flush decided by the fifth card.
    expect(win('S3 D2', 'S2 D3', 'SA SK SQ S9 H4')).toBe(1);
    // The flush on the board plays for both when no hole card beats its lowest card.
    expect(win('S2 D9', 'H9 C9', 'SA SK SQ S9 S4')).toBe(0);
    // Wheel loses to the six high straight, beats three aces.
    expect(win('SA H7', 'D6 C7', 'S2 H3 D4 C5 SK')).toBe(-1);
    expect(win('S4 H5', 'DA CA', 'SA H2 D3 C9 SK')).toBe(1);
    // No wrap around: queen king ace two three is ace high.
    expect(evaluate(cards('SQ HK DA C2 S3 H7 D9')).category).toBe('highCard');
    // Suits never decide.
    expect(win('SA SK', 'HA HK', 'D2 D7 C9 CJ D4')).toBe(0);
    // Full house: three of a kind first, and two sets make the best full house.
    expect(win('S3 H3', 'DA CA', 'D3 SK HK DK C2')).toBe(-1);
    expect(evaluate(cards('S3 H3 D3 SK HK DK C2')).ranks).toEqual([13, 3]);
    // Quads on the board: the kicker decides, the board kicker can play.
    expect(win('SA H2', 'DK C3', 'S9 H9 D9 C9 S4')).toBe(1);
    expect(win('S3 H2', 'D5 C3', 'S9 H9 D9 C9 SA')).toBe(0);
    // Straight flush beats quads; the higher straight flush wins.
    expect(win('S9 S8', 'DK CK', 'S7 S6 S5 HK SK')).toBe(1);
    expect(win('S9 S8', 'S4 S3', 'S7 S6 S5 HK DK')).toBe(1);
    // Steel wheel is the lowest straight flush.
    expect(win('SA S2', 'S6 S7', 'S3 S4 S5 HK DK')).toBe(-1);
  });
});

describe('audit: reference pots', () => {
  const p = (id: string, gross: number, value: number, folded = false): RefPlayer => ({ id, gross, value, folded });

  it('the reference itself gives the textbook answers', () => {
    // Three all-ins of 100, 300, 500; the shortest wins the main pot, the middle the side pot.
    const pots = refPots([p('a', 100, 9), p('b', 300, 5), p('c', 500, 1)], 0, ['a', 'b', 'c']);
    expect(pots.map((x) => x.amount)).toEqual([300, 400]);
    expect(pots[0]!.winners).toEqual([{ player: 'a', amount: 300 }]);
    expect(pots[1]!.winners).toEqual([{ player: 'b', amount: 400 }]);
    expect(refUncalled([p('a', 100, 9), p('b', 300, 5), p('c', 500, 1)])).toEqual({ id: 'c', amount: 200 });
    // Odd chips left of the button first.
    const split = refPots([p('a', 5, 3), p('b', 5, 3), p('c', 5, 3, true)], 0, ['b', 'c', 'a']);
    expect(split[0]!.winners).toEqual([{ player: 'b', amount: 8 }, { player: 'a', amount: 7 }]);
  });
});

describe('audit: random matches against the reference', () => {
  it('agree on legal actions, positions, pots, uncalled bets, showdown and places', () => {
    const tally = newTally();
    for (let seed = 1; seed <= 2600; seed++) auditMatch(seed, tally);
    // The run must have reached the hard cases often enough to mean something.
    expect(tally.hands).toBeGreaterThan(15000);
    expect(tally.showdowns).toBeGreaterThan(10000);
    expect(tally.sidePots).toBeGreaterThan(3500);
    expect(tally.splits).toBeGreaterThan(3500);
    expect(tally.oddChips).toBeGreaterThan(600);
    expect(tally.refunds).toBeGreaterThan(8000);
    expect(tally.mucks).toBeGreaterThan(200);
    expect(tally.runouts).toBeGreaterThan(8000);
    expect(tally.deadButtons).toBeGreaterThan(800);
    expect(tally.deadSmalls).toBeGreaterThan(500);
    expect(tally.headsUpHands).toBeGreaterThan(8000);
    expect(tally.blindAllIns).toBeGreaterThan(1200);
    expect(tally.deadMoneyPots).toBeGreaterThan(1000);
    expect(tally.multiBusts).toBeGreaterThan(1500);
  }, 120_000);
});

describe('audit: betting rules on fixed hands', () => {
  it('the minimum raise is the largest full bet or raise of the round (600, to 1,600, to 3,600, then at least 5,600)', () => {
    const t = new Table({ stacks: [20000, 20000, 20000, 20000], button: 0 }).deal();
    t.act('d', 'call').act('a', 'call').act('b', 'call').act('c', 'check');
    expect(t.turn).toBe('b');
    t.act('b', 'bet', 600).act('c', 'raise', 1600).act('d', 'raise', 3600);
    expect(t.legal('a').minRaiseTo).toBe(5600);
    expect(t.refuse('a', 'raise', 5599)).toBe('raiseTooSmall');
    t.act('a', 'raise', 5600);
    // The raise was 2,000 again, so the next one is to 7,600.
    expect(t.legal('b').minRaiseTo).toBe(7600);
  });

  /** Five players, a acts first after the flop; b has 125 and d has 200 left after the flop is dealt. */
  function fiveWay(): Table {
    const t = new Table({ stacks: [5000, 145, 5000, 220, 5000], button: 4 }).deal();
    t.act('c', 'call').act('d', 'call').act('e', 'call').act('a', 'call').act('b', 'check');
    expect(t.state.hand!.street).toBe('flop');
    expect(t.turn).toBe('a');
    t.act('a', 'bet', 100).act('b', 'allIn');
    // b's 125 is no full raise, yet c has not acted: c may call 125 or raise to at least 225.
    expect(t.legal('c')).toMatchObject({ callAmount: 125, canRaise: true, minRaiseTo: 225 });
    t.act('c', 'call').act('d', 'allIn').act('e', 'call');
    return t;
  }

  it('two short all-ins that add up to a full raise reopen the betting for the first bettor, not for the caller between them', () => {
    const t = fiveWay();
    // a bet 100 and now faces 200: a full raise of 100 in total.
    expect(t.turn).toBe('a');
    expect(t.legal('a')).toMatchObject({ callAmount: 100, canRaise: true, minRaiseTo: 300 });
    t.act('a', 'call');
    // c called 125 and faces 75 more: call or fold only.
    expect(t.turn).toBe('c');
    expect(t.legal('c')).toMatchObject({ callAmount: 75, canRaise: false, canAllIn: false, minRaiseTo: 0, maxRaiseTo: 0 });
    expect(t.refuse('c', 'raise', 400)).toBe('cannotRaise');
    expect(t.refuse('c', 'allIn')).toBe('cannotRaise');
    t.act('c', 'call');
    expect(t.state.hand!.street).toBe('turn');
  });

  it('a real raise by the first bettor gives the caller between the all-ins the right to raise again', () => {
    const t = fiveWay();
    t.act('a', 'raise', 300);
    expect(t.turn).toBe('c');
    expect(t.legal('c')).toMatchObject({ callAmount: 175, canRaise: true, minRaiseTo: 400 });
    t.act('c', 'raise', 400);
    // e called 200 and faces a full raise as well.
    expect(t.legal('e')).toMatchObject({ callAmount: 200, canRaise: true, minRaiseTo: 500 });
  });

  it('a short all-in bet does not let a player who checked raise', () => {
    const t = new Table({ stacks: [1000, 1000, 35], button: 0 }).deal();
    t.act('a', 'call').act('b', 'call').act('c', 'check');
    t.act('b', 'check').act('c', 'allIn');
    expect(t.events[0]).toMatchObject({ action: 'bet', to: 15, allIn: true });
    // a has not acted: the smallest raise adds a full bet to the 15.
    expect(t.legal('a')).toMatchObject({ callAmount: 15, canRaise: true, minRaiseTo: 35 });
    t.act('a', 'call');
    expect(t.legal('b')).toMatchObject({ callAmount: 15, canRaise: false });
    expect(t.refuse('b', 'raise', 100)).toBe('cannotRaise');
  });

  it('the big blind keeps the option after limps and after a short all-in over the blind', () => {
    const t = new Table({ stacks: [1000, 1000, 1000, 30], button: 0 }).deal();
    // d is all-in for 30 over a blind of 20, a calls, b folds: c has not acted and may raise.
    t.act('d', 'allIn').act('a', 'call').act('b', 'fold');
    expect(t.turn).toBe('c');
    expect(t.legal('c')).toMatchObject({ callAmount: 10, canRaise: true, minRaiseTo: 50 });
    t.act('c', 'raise', 50);
    // That was a full raise for a, who gets to act again.
    expect(t.turn).toBe('a');
    expect(t.legal('a')).toMatchObject({ callAmount: 20, canRaise: true, minRaiseTo: 70 });
  });

  it('no betting when only one player has chips: the call ends the hand in a runout', () => {
    const t = new Table({ stacks: [1000, 80, 60], button: 0 }).deal({ a: 'S2 H7', b: 'SA HA', c: 'DK CK' }, 'S9 H4 D3 C8 SJ');
    t.act('a', 'call').act('b', 'allIn').act('c', 'allIn');
    expect(t.turn).toBe('a');
    // Nobody could answer a raise.
    expect(t.legal('a')).toMatchObject({ callAmount: 60, canRaise: false, canAllIn: false });
    expect(t.refuse('a', 'raise', 200)).toBe('cannotRaise');
    t.act('a', 'call');
    expect(t.state.phase).toBe('handEnd');
    expect(t.of('runout')).toHaveLength(1);
    expect(t.of('street').map((e) => e.street)).toEqual(['flop', 'turn', 'river']);
    // b wins the main pot of 180 and the side pot of 40.
    expect(t.stacks()).toEqual([920, 220, 0]);
  });

  it('a folded player who put in more than an all-in player feeds the side pot, which the all-in player cannot win', () => {
    const t = new Table({ stacks: [60, 1000, 1000], button: 0 }).deal({ a: 'SA HA', b: 'D7 C2', c: 'DK CK' }, 'S9 H4 D3 C8 SJ');
    t.act('a', 'allIn').act('b', 'call').act('c', 'call');
    t.act('b', 'bet', 200).act('c', 'call');
    t.act('b', 'bet', 300).act('c', 'fold');
    expect(t.of('uncalledReturned')).toEqual([{ type: 'uncalledReturned', player: 'b', amount: 300 }]);
    expect(t.state.phase).toBe('handEnd');
    const pots = t.state.lastHand!.pots;
    expect(pots).toEqual([
      { amount: 180, eligible: ['a', 'b'], winners: [{ player: 'a', amount: 180 }] },
      { amount: 400, eligible: ['b'], winners: [{ player: 'b', amount: 400 }] },
    ]);
    expect(t.stacks()).toEqual([180, 1140, 740]);
  });

  it('a mucked hand reaches nobody: no view, no event, no result', () => {
    const t = new Table({ stacks: [1000, 1000, 1000], button: 0 }).deal({ a: 'S2 H7', b: 'SA HA', c: 'DK CK' }, 'S9 H4 D3 C8 SJ');
    t.act('a', 'fold').act('b', 'call').act('c', 'check');
    t.act('b', 'check').act('c', 'check').act('b', 'check').act('c', 'check');
    t.act('b', 'bet', 40).act('c', 'call');
    expect(t.state.lastHand!.mucked).toEqual(['c']);
    const hidden = ['DK', 'CK', 'S2', 'H7'];
    for (const viewer of ['a', 'b', null]) {
      const text = JSON.stringify(viewFor(t.state, viewer));
      for (const id of hidden) if (!(viewer === 'a' && (id === 'S2' || id === 'H7'))) expect(text).not.toContain(`"${id}"`);
    }
    expect(JSON.stringify(viewFor(t.state, 'c'))).toContain('"DK"');
    const text = JSON.stringify(t.log);
    for (const id of hidden) expect(text).not.toContain(`"${id}"`);
  });
});

// ---------------------------------------------------------------------------
// The computer player
// ---------------------------------------------------------------------------

/** Compile time proof: the computer player takes a PlayerView, and a PlayerView has no deck, no burn cards, no state. */
type Forbidden = 'deck' | 'burned' | 'hand' | 'state';
const viewHasNoSecrets: Extract<keyof PlayerView, Forbidden> extends never ? true : false = true;
const botTakesAView: Parameters<typeof chooseAction>[0] extends PlayerView ? (PlayerView extends Parameters<typeof chooseAction>[0] ? true : false) : false = true;

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}

describe('audit: the fair computer player', () => {
  it('is typed on the player view only', () => {
    expect(viewHasNoSecrets && botTakesAView).toBe(true);
  });

  it('acts on a view written by hand, with no match behind it', () => {
    const levels = [{ small: 10, big: 20 }];
    const view: PlayerView = {
      you: 'me',
      settings: { startingStack: 1500, levels, handsPerLevel: 8, bigBlindAnte: false, autoMuck: true },
      phase: 'betting',
      handNo: 1,
      level: 0,
      blinds: levels[0]!,
      nextBlinds: null,
      handsLeftOnLevel: 0,
      button: 0,
      sbSeat: 1,
      bbSeat: 2,
      street: 'preflop',
      board: [],
      pot: 30,
      pots: [{ amount: 30, eligible: ['me', 'x', 'y'] }],
      currentBet: 20,
      turn: 'me',
      seats: [
        { id: 'me', seat: 0, stack: 1500, out: false, place: null, inHand: true, folded: false, allIn: false, bet: 0, total: 0, hole: cards('SA HA'), shown: false, mucked: false, last: null },
        { id: 'x', seat: 1, stack: 1490, out: false, place: null, inHand: true, folded: false, allIn: false, bet: 10, total: 10, hole: null, shown: false, mucked: false, last: null },
        { id: 'y', seat: 2, stack: 1480, out: false, place: null, inHand: true, folded: false, allIn: false, bet: 20, total: 20, hole: null, shown: false, mucked: false, last: null },
      ],
      hole: cards('SA HA'),
      yourHand: null,
      legal: { canFold: true, canCheck: false, canCall: true, callAmount: 20, callIsAllIn: false, canBet: false, minBet: 0, canRaise: true, minRaiseTo: 40, maxRaiseTo: 1500, canAllIn: true, currentBet: 20, bet: 0, pot: 30 },
      runout: false,
      lastHand: null,
      bustOrder: [],
      standings: null,
    };
    freeze(view);
    for (const style of BOT_STYLES) {
      for (let seed = 0; seed < 30; seed++) {
        const action = chooseAction(view, seed, style);
        // Aces are never folded, and whatever it does fits the limits in the view.
        expect(['call', 'raise', 'allIn']).toContain(action.type);
        if (action.type === 'raise') {
          expect(action.amount).toBeGreaterThanOrEqual(40);
          expect(action.amount).toBeLessThanOrEqual(1500);
        }
      }
    }
    const junk: PlayerView = { ...view, hole: cards('D7 C2'), seats: view.seats.map((s) => (s.id === 'me' ? { ...s, hole: cards('D7 C2') } : s)) };
    expect(chooseAction(junk, 1, 'tight')).toEqual({ type: 'fold' });
  });

  it('plays the same when everything it cannot see is different', () => {
    const rng = seededRng(4242);
    let compared = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const seats = 2 + Math.floor(rng() * 7);
      let state = seat({ stacks: Array.from({ length: seats }, () => 200 + Math.floor(rng() * 1500)), button: 0, seed });
      for (let hands = 0; hands < 6 && state.phase !== 'matchEnd'; hands++) {
        const started = startHand(state, rng);
        if (!started.ok) throw new Error(started.error);
        state = started.state;
        while (state.phase === 'betting') {
          const id = state.seats[state.hand!.turn!]!.id;
          const view = viewFor(state, id);
          const pick = chooseAction(freeze(view), seed, botStyleFor(id));
          // The same table with other hidden cards: every other live hand and the rest of the deck are dealt again.
          const twin: MatchState = JSON.parse(JSON.stringify(state));
          const hand = twin.hand!;
          const mine = twin.seats.findIndex((s) => s.id === id);
          const pool: Card[] = [...hand.deck, ...hand.burned];
          hand.seats.forEach((hs, i) => {
            if (hs && i !== mine && !hs.shown) pool.push(...hs.hole);
          });
          const mixed = shuffle(pool, rng);
          hand.seats.forEach((hs, i) => {
            if (hs && i !== mine && !hs.shown) hs.hole = [mixed.pop()!, mixed.pop()!];
          });
          hand.burned = hand.burned.map(() => mixed.pop()!);
          hand.deck = mixed;
          expect(viewFor(twin, id)).toEqual(view);
          expect(chooseAction(viewFor(twin, id), seed, botStyleFor(id))).toEqual(pick);
          compared++;
          const res = applyAction(state, id, pick);
          if (!res.ok) throw new Error(`bot action refused: ${JSON.stringify(pick)} ${res.error}`);
          state = res.state;
        }
      }
    }
    expect(compared).toBeGreaterThan(1500);
  }, 120_000);

  it('always answers with a legal action, in every style, against wild play, within its time budget', () => {
    const rng = seededRng(99);
    let decisions = 0;
    let slowest = 0;
    let spent = 0;
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 150; seed++) {
      const seats = 2 + Math.floor(rng() * 7);
      const tiny = rng() < 0.4;
      let state = seat({
        stacks: Array.from({ length: seats }, () => (tiny ? 1 + Math.floor(rng() * 80) : 100 + Math.floor(rng() * 3000))),
        button: Math.floor(rng() * seats),
        settings: { levels: [{ small: 5, big: 10 }, { small: 15, big: 25 }, { small: 50, big: 100 }, { small: 200, big: 400 }], handsPerLevel: 4, bigBlindAnte: rng() < 0.3 },
        seed,
      });
      // The first seat plays wild so the computer players meet odd bets, short all-ins and closed betting.
      const wild = state.seats[0]!.id;
      for (let hands = 0; hands < 400 && state.phase !== 'matchEnd'; hands++) {
        const started = startHand(state, rng);
        if (!started.ok) throw new Error(started.error);
        state = started.state;
        while (state.phase === 'betting') {
          const id = state.seats[state.hand!.turn!]!.id;
          const view = viewFor(state, id);
          let action: Action;
          if (id === wild) {
            action = wildAction(view.legal!, rng, 0.6);
          } else {
            const style = BOT_STYLES[(seed + decisions) % BOT_STYLES.length]!;
            const t0 = performance.now();
            action = chooseAction(view, seed * 1000 + decisions, style);
            const ms = performance.now() - t0;
            slowest = Math.max(slowest, ms);
            spent += ms;
            decisions++;
            kinds.add(action.type);
            // Legal by the view it was given, before the engine is asked.
            const l = view.legal!;
            if (action.type === 'check') expect(l.canCheck).toBe(true);
            if (action.type === 'call') expect(l.canCall).toBe(true);
            if (action.type === 'allIn') expect(l.canAllIn).toBe(true);
            if (action.type === 'bet') expect(l.canBet && action.amount >= l.minBet && action.amount <= l.maxRaiseTo).toBe(true);
            if (action.type === 'raise') expect(l.canRaise && action.amount >= l.minRaiseTo && action.amount <= l.maxRaiseTo).toBe(true);
            // It never gives up a hand it could see for free.
            if (action.type === 'fold') expect(l.canCheck).toBe(false);
          }
          const res = applyAction(state, id, action);
          if (!res.ok) throw new Error(`refused: ${id} ${JSON.stringify(action)} ${res.error}\n${JSON.stringify(view.legal)}`);
          state = res.state;
        }
      }
    }
    expect(decisions).toBeGreaterThan(8000);
    expect([...kinds].sort()).toEqual(['allIn', 'bet', 'call', 'check', 'fold', 'raise']);
    // A decision is a few milliseconds of work; the limits leave room for a slow machine.
    expect(spent / decisions).toBeLessThan(10);
    expect(slowest).toBeLessThan(250);
  }, 120_000);
});

describe('audit: random source at its limits', () => {
  it('a generator that answers 1 or 0 still deals 52 different cards and puts the button on a seat', () => {
    for (const edge of [1, 0, 0.9999999999999999]) {
      const rng = () => edge;
      const deck = shuffle(buildDeck(), rng);
      expect(deck.every((c) => c !== undefined)).toBe(true);
      expect(new Set(deck.map((c) => c.id)).size).toBe(52);
      const match = createMatch({}, ['a', 'b', 'c'], rng);
      expect(match.button).toBeGreaterThanOrEqual(0);
      expect(match.button).toBeLessThan(3);
      const started = startHand(match, rng);
      expect(started.ok).toBe(true);
      if (!started.ok) continue;
      const hand = started.state.hand!;
      const all = [...hand.deck, ...hand.seats.flatMap((hs) => (hs ? hs.hole : []))];
      expect(new Set(all.map((c) => c.id)).size).toBe(52);
    }
  });
});
