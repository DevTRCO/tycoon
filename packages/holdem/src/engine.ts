import { buildDeck, shuffle } from './cards';
import { evaluate } from './evaluator';
import type {
  Action,
  ActionKind,
  BlindLevel,
  Card,
  ErrorCode,
  GameEvent,
  HandRank,
  HandResult,
  HandSeat,
  HandState,
  LegalActions,
  MatchState,
  PlayerId,
  PlayerView,
  Pot,
  PotResult,
  Result,
  Rng,
  Settings,
} from './types';

/**
 * A copy the engine may change. Cards, settings and the last hand's result are never changed in
 * place, so the copy shares them with the original: treat every state as read-only.
 */
function cloneState(s: MatchState): MatchState {
  const h = s.hand;
  return {
    ...s,
    seats: s.seats.map((x) => ({ ...x })),
    hand: h && {
      ...h,
      deck: [...h.deck],
      burned: [...h.burned],
      board: [...h.board],
      seats: h.seats.map((x) => x && { ...x, hole: [...x.hole] }),
      blinds: { ...h.blinds },
    },
    bustOrder: [...s.bustOrder],
    standings: s.standings && [...s.standings],
  };
}

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;

/** Sixteen levels; with 1,500 chips a seat and eight hands a level a full table is done in roughly 60 to 90 hands. */
export const DEFAULT_LEVELS: BlindLevel[] = [
  { small: 10, big: 20 },
  { small: 15, big: 30 },
  { small: 25, big: 50 },
  { small: 50, big: 100 },
  { small: 75, big: 150 },
  { small: 100, big: 200 },
  { small: 150, big: 300 },
  { small: 200, big: 400 },
  { small: 300, big: 600 },
  { small: 500, big: 1000 },
  { small: 750, big: 1500 },
  { small: 1000, big: 2000 },
  { small: 1500, big: 3000 },
  { small: 2000, big: 4000 },
  { small: 3000, big: 6000 },
  { small: 5000, big: 10000 },
];

export const DEFAULT_SETTINGS: Settings = {
  startingStack: 1500,
  levels: DEFAULT_LEVELS,
  handsPerLevel: 8,
  bigBlindAnte: false,
  autoMuck: true,
};

// ---------------------------------------------------------------------------
// Seat helpers
// ---------------------------------------------------------------------------

function seatOf(state: MatchState, player: PlayerId): number {
  return state.seats.findIndex((s) => s.id === player);
}

function liveSeats(state: MatchState): number[] {
  const out: number[] = [];
  state.seats.forEach((s, i) => {
    if (!s.out) out.push(i);
  });
  return out;
}

/** The next seat clockwise after `from` whose player still has chips in the match. */
function nextLive(state: MatchState, from: number): number {
  const n = state.seats.length;
  for (let step = 1; step <= n; step++) {
    const i = (from + step) % n;
    if (!state.seats[i]!.out) return i;
  }
  return from;
}

/** Seat indexes clockwise, starting with the seat after `from` and ending with `from` itself. */
function clockwiseFrom(state: MatchState, from: number): number[] {
  const n = state.seats.length;
  return Array.from({ length: n }, (_, k) => (from + 1 + k) % n);
}

function inHand(hand: HandState): number[] {
  const out: number[] = [];
  hand.seats.forEach((hs, i) => {
    if (hs && !hs.folded) out.push(i);
  });
  return out;
}

/** Seats that can still put chips in: not folded, not all-in. */
function actors(hand: HandState): number[] {
  return inHand(hand).filter((i) => !hand.seats[i]!.allIn);
}

export function blindsFor(settings: Settings, handNo: number): { level: number; blinds: BlindLevel } {
  const level = Math.min(settings.levels.length - 1, Math.floor(Math.max(0, handNo - 1) / settings.handsPerLevel));
  return { level, blinds: settings.levels[level]! };
}

// ---------------------------------------------------------------------------
// Match setup
// ---------------------------------------------------------------------------

function isChips(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

/**
 * A new match in phase 'waiting'. `seats` is the clockwise seat order. The first button is drawn
 * with `rng`. Call `startHand` to deal.
 */
export function createMatch(settings: Partial<Settings>, seats: PlayerId[], rng: Rng): MatchState {
  if (seats.length < MIN_PLAYERS || seats.length > MAX_PLAYERS) {
    throw new Error(`Hold'em needs ${MIN_PLAYERS}-${MAX_PLAYERS} players`);
  }
  if (new Set(seats).size !== seats.length) throw new Error('Duplicate player ids');
  const full: Settings = { ...DEFAULT_SETTINGS, ...settings };
  if (!isChips(full.startingStack)) throw new Error('Starting stack must be a positive whole number');
  if (!isChips(full.handsPerLevel)) throw new Error('Hands per level must be a positive whole number');
  if (!Array.isArray(full.levels) || full.levels.length === 0) throw new Error('The blind schedule is empty');
  for (const l of full.levels) {
    if (!isChips(l.small) || !isChips(l.big) || l.small > l.big) throw new Error('Bad blind level');
  }
  return {
    settings: { ...full, levels: full.levels.map((l) => ({ small: l.small, big: l.big })) },
    seats: seats.map((id) => ({ id, stack: full.startingStack, out: false, place: null })),
    phase: 'waiting',
    handNo: 0,
    level: 0,
    button: Math.min(seats.length - 1, Math.max(0, Math.floor(rng() * seats.length))),
    sbSeat: null,
    bbSeat: null,
    hand: null,
    lastHand: null,
    bustOrder: [],
    standings: null,
  };
}

/**
 * Moves button and blinds for the next hand (dead button rule): the big blind moves one live seat
 * forward, the small blind position is last hand's big blind seat (dead if that player is out), the
 * button is last hand's small blind position (possibly an empty seat). Heads-up the button posts the
 * small blind, and nobody is big blind twice in a row.
 */
function movePositions(state: MatchState): void {
  const live = liveSeats(state);
  if (state.bbSeat === null) {
    // First hand: the button was drawn in createMatch.
    const button = state.seats[state.button]!.out ? nextLive(state, state.button) : state.button;
    state.button = button;
    if (live.length === 2) {
      state.sbSeat = button;
      state.bbSeat = nextLive(state, button);
    } else {
      state.sbSeat = nextLive(state, button);
      state.bbSeat = nextLive(state, state.sbSeat);
    }
    return;
  }
  const prevBb = state.bbSeat;
  if (live.length === 2) {
    const bb = state.seats[prevBb]!.out ? nextLive(state, prevBb) : live.find((i) => i !== prevBb)!;
    state.bbSeat = bb;
    state.sbSeat = live.find((i) => i !== bb)!;
    state.button = state.sbSeat;
    return;
  }
  state.button = state.sbSeat ?? state.button;
  state.sbSeat = prevBb;
  state.bbSeat = nextLive(state, prevBb);
}

function post(state: MatchState, seat: number, amount: number): number {
  const s = state.seats[seat]!;
  const hs = state.hand!.seats[seat]!;
  const paid = Math.min(amount, s.stack);
  s.stack -= paid;
  hs.bet += paid;
  hs.total += paid;
  if (s.stack === 0) hs.allIn = true;
  return paid;
}

/**
 * Deals the next hand: moves the button, posts the blinds, shuffles with `rng` and deals two cards
 * to every player who has chips. Legal in phase 'waiting' and 'handEnd'.
 */
export function startHand(prev: MatchState, rng: Rng): Result {
  if (prev.phase !== 'waiting' && prev.phase !== 'handEnd') return { ok: false, error: 'wrongPhase' };
  const state = cloneState(prev);
  const events: GameEvent[] = [];

  state.handNo += 1;
  const { level, blinds } = blindsFor(state.settings, state.handNo);
  if (level !== state.level) events.push({ type: 'levelUp', level, blinds: { ...blinds } });
  state.level = level;
  movePositions(state);
  const button = state.button;
  const bbSeat = state.bbSeat!;
  const sbSeat = state.sbSeat;

  const deck = shuffle(buildDeck(), rng);
  const hand: HandState = {
    street: 'preflop',
    deck,
    burned: [],
    board: [],
    seats: state.seats.map((s): HandSeat | null =>
      s.out
        ? null
        : {
            hole: [],
            folded: false,
            allIn: false,
            bet: 0,
            total: 0,
            startStack: s.stack,
            actedAt: null,
            shown: false,
            mucked: false,
            last: null,
          },
    ),
    turn: null,
    currentBet: blinds.big,
    lastRaiseSize: blinds.big,
    aggressor: null,
    ante: 0,
    blinds: { ...blinds },
    runout: false,
  };
  state.hand = hand;

  const order = clockwiseFrom(state, button).filter((i) => hand.seats[i]);
  events.push({
    type: 'handStarted',
    handNo: state.handNo,
    level,
    blinds: { ...blinds },
    button,
    sbSeat,
    bbSeat,
    players: order.map((i) => state.seats[i]!.id),
  });

  if (sbSeat !== null && hand.seats[sbSeat]) {
    const paid = post(state, sbSeat, blinds.small);
    events.push({ type: 'blindPosted', player: state.seats[sbSeat]!.id, kind: 'small', amount: paid, allIn: hand.seats[sbSeat]!.allIn });
  }
  const paidBb = post(state, bbSeat, blinds.big);
  events.push({ type: 'blindPosted', player: state.seats[bbSeat]!.id, kind: 'big', amount: paidBb, allIn: hand.seats[bbSeat]!.allIn });
  if (state.settings.bigBlindAnte && state.seats[bbSeat]!.stack > 0) {
    const s = state.seats[bbSeat]!;
    const ante = Math.min(blinds.big, s.stack);
    s.stack -= ante;
    hand.ante = ante;
    if (s.stack === 0) hand.seats[bbSeat]!.allIn = true;
    events.push({ type: 'blindPosted', player: s.id, kind: 'ante', amount: ante, allIn: hand.seats[bbSeat]!.allIn });
  }

  for (let round = 0; round < 2; round++) {
    for (const i of order) hand.seats[i]!.hole.push(deck.pop()!);
  }
  events.push({ type: 'holeDealt', players: order.map((i) => state.seats[i]!.id) });

  state.phase = 'betting';
  progress(state, bbSeat, events);
  return { ok: true, state, events };
}

// ---------------------------------------------------------------------------
// Betting
// ---------------------------------------------------------------------------

/**
 * Chips this seat has to add to stay in. A call never goes above what any opponent can still
 * match, so a short big blind heads-up is called for its real size.
 */
function toCall(state: MatchState, seat: number): number {
  const hand = state.hand!;
  const hs = hand.seats[seat]!;
  let maxOther = 0;
  for (const i of inHand(hand)) {
    if (i !== seat) maxOther = Math.max(maxOther, hand.seats[i]!.bet + state.seats[i]!.stack);
  }
  const target = Math.min(hand.currentBet, Math.max(hs.bet, maxOther));
  return Math.max(0, Math.min(target - hs.bet, state.seats[seat]!.stack));
}

function needsAction(state: MatchState, seat: number): boolean {
  const hand = state.hand!;
  const hs = hand.seats[seat];
  if (!hs || hs.folded || hs.allIn) return false;
  if (toCall(state, seat) > 0) return true;
  return hs.actedAt === null && actors(hand).length > 1;
}

function potTotal(hand: HandState): number {
  let sum = hand.ante;
  for (const hs of hand.seats) if (hs) sum += hs.total;
  return sum;
}

function legalFor(state: MatchState, seat: number): LegalActions {
  const hand = state.hand!;
  const hs = hand.seats[seat]!;
  const stack = state.seats[seat]!.stack;
  const call = toCall(state, seat);
  const max = hs.bet + stack;
  const others = actors(hand).some((i) => i !== seat);
  const canBet = hand.currentBet === 0 && stack > 0 && others;
  const reopened = hs.actedAt === null || hand.currentBet - hs.actedAt >= hand.lastRaiseSize;
  const canRaise = hand.currentBet > 0 && max > hand.currentBet && others && reopened;
  const callIsAllIn = call > 0 && call === stack;
  return {
    canFold: true,
    canCheck: call === 0,
    canCall: call > 0,
    callAmount: call,
    callIsAllIn,
    canBet,
    minBet: canBet ? Math.min(hand.blinds.big, max) : 0,
    canRaise,
    minRaiseTo: canRaise ? Math.min(hand.currentBet + hand.lastRaiseSize, max) : 0,
    maxRaiseTo: canBet || canRaise ? max : 0,
    canAllIn: callIsAllIn || canBet || canRaise,
    currentBet: hand.currentBet,
    bet: hs.bet,
    pot: potTotal(hand),
  };
}

/** What `player` may do right now, or null when it is not their turn. */
export function legalActions(state: MatchState, player: PlayerId): LegalActions | null {
  const seat = seatOf(state, player);
  if (state.phase !== 'betting' || !state.hand || seat < 0 || state.hand.turn !== seat) return null;
  return legalFor(state, seat);
}

/** The action taken for a player who is away or ran out of time: check when possible, otherwise fold. */
export function timeoutAction(state: MatchState, player: PlayerId): Action | null {
  const legal = legalActions(state, player);
  if (!legal) return null;
  return legal.canCheck ? { type: 'check' } : { type: 'fold' };
}

function fail(error: ErrorCode): Result {
  return { ok: false, error };
}

/**
 * Applies one action of the player on turn and plays on as far as no decision is needed:
 * next street, all-in runout, showdown, pots, busts, match end. The input state is not changed;
 * the new state shares its unchanged parts with it.
 */
export function applyAction(prev: MatchState, player: PlayerId, action: Action): Result {
  if (prev.phase !== 'betting' || !prev.hand) return fail('wrongPhase');
  const seat = seatOf(prev, player);
  const before = seat < 0 ? null : prev.hand.seats[seat];
  if (!before || before.folded) return fail('notInHand');
  if (prev.hand.turn !== seat) return fail('notYourTurn');
  const legal = legalFor(prev, seat);

  let kind: ActionKind;
  /** Bet on this street after the action. */
  let to = before.bet;
  switch (action.type) {
    case 'fold':
      kind = 'fold';
      break;
    case 'check':
      if (!legal.canCheck) return fail('cannotCheck');
      kind = 'check';
      break;
    case 'call':
      if (!legal.canCall) return fail('nothingToCall');
      kind = 'call';
      to = before.bet + legal.callAmount;
      break;
    case 'bet':
    case 'raise': {
      const isBet = action.type === 'bet';
      if (isBet ? !legal.canBet : !legal.canRaise) return fail(isBet ? 'cannotBet' : 'cannotRaise');
      if (!isChips(action.amount)) return fail('badAmount');
      if (action.amount > legal.maxRaiseTo) return fail('notEnoughChips');
      const min = isBet ? legal.minBet : legal.minRaiseTo;
      if (action.amount < min) return fail(isBet ? 'betTooSmall' : 'raiseTooSmall');
      kind = action.type;
      to = action.amount;
      break;
    }
    case 'allIn':
      if (legal.canBet || legal.canRaise) {
        kind = legal.canBet ? 'bet' : 'raise';
        to = legal.maxRaiseTo;
      } else if (legal.callIsAllIn) {
        kind = 'call';
        to = before.bet + legal.callAmount;
      } else {
        return fail(legal.currentBet > 0 ? 'cannotRaise' : 'cannotBet');
      }
      break;
    default:
      return fail('badAmount');
  }

  const state = cloneState(prev);
  const hand = state.hand!;
  const hs = hand.seats[seat]!;
  const s = state.seats[seat]!;
  const events: GameEvent[] = [];
  const added = to - hs.bet;
  s.stack -= added;
  hs.bet = to;
  hs.total += added;
  if (s.stack === 0 && kind !== 'fold') hs.allIn = true;
  hs.last = kind;
  if (kind === 'fold') {
    hs.folded = true;
  } else if (kind === 'bet' || kind === 'raise') {
    const size = to - hand.currentBet;
    // Only a full bet or raise sets the size the next raise has to reach.
    if (size >= hand.lastRaiseSize) hand.lastRaiseSize = size;
    hand.currentBet = to;
    hand.aggressor = seat;
    hs.actedAt = to;
  } else {
    hs.actedAt = hand.currentBet;
  }
  events.push({ type: 'action', player, action: kind, amount: added, to, allIn: hs.allIn });

  progress(state, seat, events);
  return { ok: true, state, events };
}

/** After blinds or an action: finds the next seat to act, or plays on until a decision is needed. */
function progress(state: MatchState, after: number, events: GameEvent[]): void {
  const hand = state.hand!;
  const remaining = inHand(hand);
  if (remaining.length === 1) {
    hand.turn = null;
    returnUncalled(state, events);
    winByFold(state, remaining[0]!, events);
    return;
  }
  const next = clockwiseFrom(state, after).find((i) => needsAction(state, i));
  if (next !== undefined) {
    hand.turn = next;
    return;
  }
  // The betting round is complete.
  hand.turn = null;
  returnUncalled(state, events);
  if (hand.street !== 'river' && actors(hand).length <= 1) {
    hand.runout = true;
    const hands = clockwiseFrom(state, state.button)
      .filter((i) => remaining.includes(i))
      .map((i) => {
        hand.seats[i]!.shown = true;
        return { player: state.seats[i]!.id, cards: [...hand.seats[i]!.hole] };
      });
    events.push({ type: 'runout', hands });
    for (let left = hand.street === 'preflop' ? 3 : hand.street === 'flop' ? 2 : 1; left > 0; left--) dealStreet(state, events);
    showdown(state, events);
    return;
  }
  if (hand.street === 'river') {
    showdown(state, events);
    return;
  }
  dealStreet(state, events);
  hand.turn = clockwiseFrom(state, state.button).find((i) => needsAction(state, i)) ?? null;
}

/** Gives back the part of the highest bet that nobody matched. */
function returnUncalled(state: MatchState, events: GameEvent[]): void {
  const hand = state.hand!;
  let top = -1;
  for (const i of inHand(hand)) {
    if (top < 0 || hand.seats[i]!.bet > hand.seats[top]!.bet) top = i;
  }
  if (top < 0) return;
  let second = 0;
  hand.seats.forEach((hs, i) => {
    if (hs && i !== top) second = Math.max(second, hs.bet);
  });
  const hs = hand.seats[top]!;
  const back = hs.bet - second;
  if (back <= 0) return;
  hs.bet -= back;
  hs.total -= back;
  state.seats[top]!.stack += back;
  // Chips are back in the stack, so the player is no longer all-in. Nobody else can act any more.
  hs.allIn = false;
  events.push({ type: 'uncalledReturned', player: state.seats[top]!.id, amount: back });
}

function dealStreet(state: MatchState, events: GameEvent[]): void {
  const hand = state.hand!;
  const street = hand.street === 'preflop' ? 'flop' : hand.street === 'flop' ? 'turn' : 'river';
  hand.burned.push(hand.deck.pop()!);
  const dealt: Card[] = [];
  for (let i = 0; i < (street === 'flop' ? 3 : 1); i++) dealt.push(hand.deck.pop()!);
  hand.board.push(...dealt);
  hand.street = street;
  hand.currentBet = 0;
  hand.lastRaiseSize = hand.blinds.big;
  hand.aggressor = null;
  for (const hs of hand.seats) {
    if (!hs) continue;
    hs.bet = 0;
    hs.actedAt = null;
    if (!hs.folded) hs.last = null;
  }
  events.push({ type: 'street', street, cards: dealt, board: [...hand.board] });
}

// ---------------------------------------------------------------------------
// Pots and showdown
// ---------------------------------------------------------------------------

/**
 * Main pot and side pots from what every seat has put in. `open` is for a hand still being bet:
 * a player who can still act counts as able to match everything, so only all-in stacks cut a side pot.
 */
function buildPots(state: MatchState, open = false): { amount: number; seats: number[] }[] {
  const hand = state.hand!;
  const live = inHand(hand);
  const top = Math.max(0, ...live.map((i) => hand.seats[i]!.total));
  const reach = (i: number) => (open && !hand.seats[i]!.allIn ? top : hand.seats[i]!.total);
  const levels = [...new Set(live.map(reach))].filter((t) => t > 0).sort((a, b) => a - b);
  const pots: { amount: number; seats: number[] }[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const hs of hand.seats) {
      if (hs) amount += Math.min(hs.total, level) - Math.min(hs.total, prev);
    }
    pots.push({ amount, seats: live.filter((i) => reach(i) >= level) });
    prev = level;
  }
  // Folded chips above the highest live contribution and the ante are dead money.
  let extra = 0;
  for (const hs of hand.seats) if (hs) extra += Math.max(0, hs.total - prev);
  if (pots.length === 0) {
    if (extra + hand.ante > 0) pots.push({ amount: extra + hand.ante, seats: live });
  } else {
    pots[pots.length - 1]!.amount += extra;
    pots[0]!.amount += hand.ante;
  }
  return pots;
}

/**
 * Main pot and side pots as they stand, the bets of the current street included. A side pot appears
 * as soon as a player is all-in for less; players who can still act count as in for every pot.
 */
export function potsOf(state: MatchState): Pot[] {
  if (!state.hand || state.phase !== 'betting') return [];
  return buildPots(state, true).map((p) => ({ amount: p.amount, eligible: p.seats.map((i) => state.seats[i]!.id) }));
}

function winByFold(state: MatchState, winner: number, events: GameEvent[]): void {
  const hand = state.hand!;
  const amount = potTotal(hand);
  const id = state.seats[winner]!.id;
  state.seats[winner]!.stack += amount;
  const pots: PotResult[] = [{ amount, eligible: [id], winners: [{ player: id, amount }] }];
  events.push({ type: 'potAwarded', index: 0, amount, winners: [{ player: id, amount }] });
  finishHand(state, events, pots, [], []);
}

function showdown(state: MatchState, events: GameEvent[]): void {
  const hand = state.hand!;
  const live = inHand(hand);
  const ranks = new Map<number, HandRank>();
  for (const i of live) ranks.set(i, evaluate([...hand.seats[i]!.hole, ...hand.board]));
  const fromButton = clockwiseFrom(state, state.button);
  const pots = buildPots(state);
  const potWinners = pots.map((pot) => {
    const best = Math.max(...pot.seats.map((i) => ranks.get(i)!.value));
    return fromButton.filter((i) => pot.seats.includes(i) && ranks.get(i)!.value === best);
  });
  const winsSomething = new Set(potWinners.flat());

  // The last aggressor of the river shows first, without one the first seat left of the button.
  const first = !hand.runout && hand.aggressor !== null && live.includes(hand.aggressor) ? hand.aggressor : null;
  const fromFirst = first === null ? fromButton : [first, ...clockwiseFrom(state, first)];
  const order = fromFirst.filter((i, k, all) => live.includes(i) && all.indexOf(i) === k);
  // Every hand is tabled once a player is all-in and the betting is over.
  const allShow = hand.runout || !state.settings.autoMuck || live.some((i) => hand.seats[i]!.allIn);
  const shown: HandResult['shown'] = [];
  const mucked: PlayerId[] = [];
  let best = -1;
  for (const i of order) {
    const hs = hand.seats[i]!;
    const rank = ranks.get(i)!;
    const id = state.seats[i]!.id;
    if (allShow || best < 0 || rank.value >= best || winsSomething.has(i)) {
      hs.shown = true;
      best = Math.max(best, rank.value);
      shown.push({ player: id, cards: [...hs.hole], hand: rank });
      events.push({ type: 'shown', player: id, cards: [...hs.hole], hand: rank });
    } else {
      hs.mucked = true;
      mucked.push(id);
      events.push({ type: 'mucked', player: id });
    }
  }

  const results: PotResult[] = pots.map((pot, index) => {
    const winners = potWinners[index]!;
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount - share * winners.length;
    // Odd chips go one at a time to the winners in seat order from the left of the button.
    const paid = winners.map((i) => {
      const amount = share + (odd > 0 ? 1 : 0);
      if (odd > 0) odd -= 1;
      state.seats[i]!.stack += amount;
      return { player: state.seats[i]!.id, amount };
    });
    events.push({ type: 'potAwarded', index, amount: pot.amount, winners: paid });
    return { amount: pot.amount, eligible: pot.seats.map((i) => state.seats[i]!.id), winners: paid };
  });
  finishHand(state, events, results, shown, mucked);
}

function finishHand(
  state: MatchState,
  events: GameEvent[],
  pots: PotResult[],
  shown: HandResult['shown'],
  mucked: PlayerId[],
): void {
  const hand = state.hand!;
  hand.turn = null;
  hand.currentBet = 0;
  const net: Record<PlayerId, number> = {};
  const bustedSeats: number[] = [];
  // Seat order from the left of the button decides between equal starting stacks.
  for (const i of clockwiseFrom(state, state.button)) {
    const hs = hand.seats[i];
    if (!hs) continue;
    hs.bet = 0;
    net[state.seats[i]!.id] = state.seats[i]!.stack - hs.startStack;
    if (state.seats[i]!.stack === 0) bustedSeats.push(i);
  }
  // Out in the same hand: whoever started it with fewer chips takes the lower place.
  bustedSeats.sort((a, b) => hand.seats[a]!.startStack - hand.seats[b]!.startStack);
  let place = liveSeats(state).length;
  const busted: HandResult['busted'] = [];
  for (const i of bustedSeats) {
    const s = state.seats[i]!;
    s.out = true;
    s.place = place;
    state.bustOrder.push(s.id);
    busted.push({ player: s.id, place });
    place -= 1;
  }
  const result: HandResult = { handNo: state.handNo, board: [...hand.board], pots, shown, mucked, net, busted };
  state.lastHand = result;
  events.push({ type: 'handEnded', handNo: state.handNo, result });
  for (const b of busted) events.push({ type: 'busted', player: b.player, place: b.place });

  const left = liveSeats(state);
  if (left.length === 1) {
    state.seats[left[0]!]!.place = 1;
    state.standings = [state.seats[left[0]!]!.id, ...[...state.bustOrder].reverse()];
    state.phase = 'matchEnd';
    events.push({ type: 'matchEnded', standings: [...state.standings] });
  } else {
    state.phase = 'handEnd';
  }
}

/** Standings so far: players still in by chips, then the players who are out, last out first. */
export function standings(state: MatchState): PlayerId[] {
  if (state.standings) return [...state.standings];
  const live = state.seats.filter((s) => !s.out).sort((a, b) => b.stack - a.stack);
  return [...live.map((s) => s.id), ...[...state.bustOrder].reverse()];
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/**
 * What `player` may know. Pass null for a spectator. Hidden: other players' hole cards until they
 * are shown, the deck, the burned cards. A player who is out sees what a spectator sees.
 */
export function viewFor(state: MatchState, player: PlayerId | null): PlayerView {
  const hand = state.hand;
  const you = player !== null && seatOf(state, player) >= 0 ? player : null;
  const yourSeat = you === null ? -1 : seatOf(state, you);
  const yours = hand && yourSeat >= 0 ? hand.seats[yourSeat] : null;
  const { blinds } = blindsFor(state.settings, Math.max(1, state.handNo));
  const betting = state.phase === 'betting' && hand !== null;
  const hole = yours ? yours.hole.map((c) => ({ ...c })) : [];
  const board = hand ? hand.board.map((c) => ({ ...c })) : [];
  return {
    you,
    settings: { ...state.settings, levels: state.settings.levels.map((l) => ({ ...l })) },
    phase: state.phase,
    handNo: state.handNo,
    level: state.level,
    blinds: { ...blinds },
    nextBlinds: state.level + 1 < state.settings.levels.length ? { ...state.settings.levels[state.level + 1]! } : null,
    handsLeftOnLevel:
      state.level + 1 < state.settings.levels.length
        ? (state.level + 1) * state.settings.handsPerLevel - Math.max(1, state.handNo) + 1
        : 0,
    button: state.button,
    sbSeat: state.sbSeat,
    bbSeat: state.bbSeat,
    street: hand ? hand.street : null,
    board,
    pot: betting ? potTotal(hand) : 0,
    pots: potsOf(state),
    currentBet: betting ? hand.currentBet : 0,
    turn: betting && hand.turn !== null ? state.seats[hand.turn]!.id : null,
    seats: state.seats.map((s, i) => {
      const hs = hand ? hand.seats[i] : null;
      const visible = hs ? hs.shown || i === yourSeat : false;
      return {
        id: s.id,
        seat: i,
        stack: s.stack,
        out: s.out,
        place: s.place,
        inHand: !!hs,
        folded: hs ? hs.folded : false,
        allIn: hs ? hs.allIn : false,
        bet: hs ? hs.bet : 0,
        total: hs ? hs.total : 0,
        hole: hs && visible ? hs.hole.map((c) => ({ ...c })) : null,
        shown: hs ? hs.shown : false,
        mucked: hs ? hs.mucked : false,
        last: hs ? hs.last : null,
      };
    }),
    hole,
    yourHand: hole.length === 2 && board.length >= 3 ? evaluate([...hole, ...board]) : null,
    legal: you !== null ? legalActions(state, you) : null,
    runout: hand ? hand.runout : false,
    lastHand: state.lastHand,
    bustOrder: [...state.bustOrder],
    standings: state.standings ? [...state.standings] : null,
  };
}
