import { buildDeck, isJoker, isWheel, shuffle, sortHand, strength } from './cards';
import {
  DEFAULT_RULES,
  JOKER_RANK,
  WHEEL_RANK,
  wheelCount,
  type Action,
  type Card,
  type ErrorCode,
  type GameEvent,
  type MatchState,
  type Pile,
  type PlayerId,
  type PlayerView,
  type Result,
  type Rng,
  type Rules,
  type Title,
} from './types';

// Available in Node, browsers and Workers; declared here so the engine needs no platform typings.
declare function structuredClone<T>(value: T): T;

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 5;

// ---------------------------------------------------------------------------
// Sets and comparison
// ---------------------------------------------------------------------------

/**
 * Returns count and rank of a set, or null if the cards do not form one. Jokers are wild.
 * A Wheel only ever stands alone.
 */
export function analyzeSet(cards: Card[]): { count: number; rank: number } | null {
  if (cards.length < 1 || cards.length > 4) return null;
  if (cards.some(isWheel)) return cards.length === 1 ? { count: 1, rank: WHEEL_RANK } : null;
  const naturals = cards.filter((c) => !isJoker(c));
  if (naturals.length === 0) return { count: cards.length, rank: JOKER_RANK };
  const rank = naturals[0]!.rank;
  if (naturals.some((c) => c.rank !== rank)) return null;
  return { count: cards.length, rank };
}

function isSpadeThree(cards: Card[]): boolean {
  return cards.length === 1 && cards[0]!.id === 'S3';
}

function beatsJokerWithSpadeThree(cards: Card[], pile: Pile, rules: Rules): boolean {
  return (
    rules.spadeThreeBeatsJoker && pile.count === 1 && pile.rank === JOKER_RANK && isSpadeThree(cards)
  );
}

export function beats(cards: Card[], pile: Pile, revolution: boolean, rules: Rules): boolean {
  const set = analyzeSet(cards);
  if (!set) return false;
  // A lone Wheel goes on any pile; nothing follows it because the trick is over.
  if (set.rank === WHEEL_RANK) return true;
  if (set.count !== pile.count || pile.rank === WHEEL_RANK) return false;
  if (beatsJokerWithSpadeThree(cards, pile, rules)) return true;
  return strength(set.rank, revolution) > strength(pile.rank, revolution);
}

// ---------------------------------------------------------------------------
// Titles, standings
// ---------------------------------------------------------------------------

export function titlesFor(placement: PlayerId[]): Record<PlayerId, Title> {
  const n = placement.length;
  const out: Record<PlayerId, Title> = {};
  placement.forEach((p, i) => {
    if (i === 0) out[p] = 'tycoon';
    else if (i === n - 1) out[p] = 'beggar';
    else if (n >= 4 && i === 1) out[p] = 'rich';
    else if (n >= 4 && i === n - 2) out[p] = 'poor';
    else out[p] = 'commoner';
  });
  return out;
}

/** Match standings: by score, ties broken by the most recent round. */
export function standings(state: MatchState): PlayerId[] {
  const last = state.history[state.history.length - 1] ?? state.players;
  return [...state.players].sort(
    (a, b) => state.scores[b]! - state.scores[a]! || last.indexOf(a) - last.indexOf(b),
  );
}

// ---------------------------------------------------------------------------
// Turn order helpers
// ---------------------------------------------------------------------------

function isActive(state: MatchState, player: PlayerId): boolean {
  return !state.finished.includes(player) && state.bankrupt !== player;
}

function activePlayers(state: MatchState): PlayerId[] {
  return state.players.filter((p) => isActive(state, p));
}

function nextActive(state: MatchState, after: PlayerId): PlayerId {
  const n = state.players.length;
  const start = state.players.indexOf(after);
  for (let step = 1; step <= n; step++) {
    const candidate = state.players[(start + step) % n]!;
    if (isActive(state, candidate)) return candidate;
  }
  return after;
}

// ---------------------------------------------------------------------------
// Match and round setup
// ---------------------------------------------------------------------------

export function createMatch(
  config: { players: PlayerId[]; rules?: Partial<Rules> },
  rng: Rng,
): MatchState {
  const { players } = config;
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new Error(`Tycoon needs ${MIN_PLAYERS}-${MAX_PLAYERS} players`);
  }
  if (new Set(players).size !== players.length) throw new Error('Duplicate player ids');
  const wheels = config.rules?.wheels ?? DEFAULT_RULES.wheels;
  if (!Number.isInteger(wheels) || wheels < 0 || wheels > 2) throw new Error('Rules allow 0-2 Wheels');
  const state: MatchState = {
    rules: { ...DEFAULT_RULES, ...config.rules },
    players: [...players],
    round: 1,
    phase: 'play',
    hands: {},
    turn: null,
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
  };
  deal(state, rng);
  return state;
}

/** Starts the next round after `roundEnd`. Returns the same error shape as `applyAction`. */
export function startNextRound(prev: MatchState, rng: Rng): Result {
  if (prev.phase !== 'roundEnd') return { ok: false, error: 'wrongPhase' };
  const state = structuredClone(prev);
  state.prevPlacement = state.placement;
  state.round += 1;
  const events: GameEvent[] = [];
  deal(state, rng, events);
  return { ok: true, state, events };
}

/** The cards a lower title has to hand over, strongest first. Wheels never change hands. */
function strongestFirst(hand: Card[]): Card[] {
  return hand.filter((c) => !isWheel(c)).sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id));
}

function moveCards(state: MatchState, from: PlayerId, to: PlayerId, cards: Card[]): void {
  const ids = new Set(cards.map((c) => c.id));
  state.hands[from] = state.hands[from]!.filter((c) => !ids.has(c.id));
  state.hands[to] = sortHand([...state.hands[to]!, ...cards]);
}

/**
 * Nobody is dealt more than one Wheel: a surplus Wheel is swapped for a random ordinary card
 * (no Wheel, no joker) of a hand without one. Draws from the rng only when a swap is needed.
 */
function spreadWheels(hands: Card[][], rng: Rng): void {
  for (const hand of hands) {
    while (hand.filter(isWheel).length > 1) {
      const targets = hands.filter((h) => !h.some(isWheel) && h.some((c) => !isJoker(c)));
      if (targets.length === 0) return;
      const target = targets[Math.floor(rng() * targets.length)]!;
      const ordinary = target.filter((c) => !isJoker(c));
      const swap = ordinary[Math.floor(rng() * ordinary.length)]!;
      const wheel = hand.filter(isWheel)[1]!;
      hand[hand.indexOf(wheel)] = swap;
      target[target.indexOf(swap)] = wheel;
    }
  }
}

function deal(state: MatchState, rng: Rng, events: GameEvent[] = []): void {
  const n = state.players.length;
  const deck = shuffle(buildDeck(state.rules.jokers, wheelCount(state.rules)), rng);
  const hands: Card[][] = state.players.map(() => []);
  const offset = (state.round - 1) % n;
  deck.forEach((c, i) => hands[(i + offset) % n]!.push(c));
  spreadWheels(hands, rng);
  state.hands = Object.fromEntries(state.players.map((p, i) => [p, sortHand(hands[i]!)]));
  state.pile = null;
  state.passCount = 0;
  state.revolution = false;
  state.finished = [];
  state.bankrupt = null;
  state.placement = null;
  state.pendingGives = [];
  state.seen = [];

  const prev = state.prevPlacement;
  if (!prev) {
    // First round: whoever holds the 3 of diamonds leads.
    const lead = state.players.find((p) => state.hands[p]!.some((c) => c.id === 'D3'));
    state.turn = lead ?? state.players[0]!;
    state.phase = 'play';
    events.push({ type: 'playStarted', lead: state.turn });
    return;
  }

  const beggar = prev[n - 1]!;
  if (!state.rules.exchange) {
    state.turn = beggar;
    state.phase = 'play';
    events.push({ type: 'playStarted', lead: beggar });
    return;
  }

  // The lower titles hand over their strongest cards automatically;
  // the higher titles then choose what to give back.
  const pairs: { high: PlayerId; low: PlayerId; count: number }[] = [
    { high: prev[0]!, low: beggar, count: 2 },
  ];
  if (n >= 4) pairs.push({ high: prev[1]!, low: prev[n - 2]!, count: 1 });
  for (const { high, low, count } of pairs) {
    moveCards(state, low, high, strongestFirst(state.hands[low]!).slice(0, count));
    events.push({ type: 'gave', from: low, to: high, count });
    state.pendingGives.push({ from: high, to: low, count });
  }
  state.turn = null;
  state.phase = 'exchange';
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const fail = (error: ErrorCode): Result => ({ ok: false, error });

export function applyAction(prev: MatchState, action: Action): Result {
  const state = structuredClone(prev);
  const events: GameEvent[] = [];
  const error =
    action.type === 'give'
      ? give(state, action.player, action.cardIds, events)
      : action.type === 'pass'
        ? pass(state, action.player, events)
        : play(state, action.player, action.cardIds, events);
  return error ? fail(error) : { ok: true, state, events };
}

function pickFromHand(state: MatchState, player: PlayerId, cardIds: string[]): Card[] | null {
  if (new Set(cardIds).size !== cardIds.length) return null;
  const hand = state.hands[player] ?? [];
  const cards: Card[] = [];
  for (const id of cardIds) {
    const found = hand.find((c) => c.id === id);
    if (!found) return null;
    cards.push(found);
  }
  return cards;
}

function give(
  state: MatchState,
  player: PlayerId,
  cardIds: string[],
  events: GameEvent[],
): ErrorCode | null {
  if (state.phase !== 'exchange') return 'wrongPhase';
  const pending = state.pendingGives.find((g) => g.from === player);
  if (!pending) return 'nothingToGive';
  const cards = pickFromHand(state, player, cardIds);
  if (!cards) return 'cardNotInHand';
  if (cards.length !== pending.count) return 'wrongCount';
  if (cards.some(isWheel)) return 'wheelNotTradable';

  moveCards(state, player, pending.to, cards);
  state.pendingGives = state.pendingGives.filter((g) => g !== pending);
  events.push({ type: 'gave', from: player, to: pending.to, count: pending.count });

  if (state.pendingGives.length === 0) {
    const prev = state.prevPlacement!;
    state.turn = prev[prev.length - 1]!;
    state.phase = 'play';
    events.push({ type: 'playStarted', lead: state.turn });
  }
  return null;
}

function pass(state: MatchState, player: PlayerId, events: GameEvent[]): ErrorCode | null {
  if (state.phase !== 'play') return 'wrongPhase';
  if (state.turn !== player) return 'notYourTurn';
  const pile = state.pile;
  if (!pile) return 'cannotPassOnLead';

  state.passCount += 1;
  events.push({ type: 'passed', player });

  const ownerActive = isActive(state, pile.by);
  const needed = activePlayers(state).length - (ownerActive ? 1 : 0);
  if (state.passCount >= needed) {
    const lead = ownerActive ? pile.by : nextActive(state, pile.by);
    clearTrick(state, lead);
    events.push({ type: 'trickCleared', reason: 'allPassed', lead });
  } else {
    state.turn = nextActive(state, player);
  }
  return null;
}

function clearTrick(state: MatchState, lead: PlayerId): void {
  state.pile = null;
  state.passCount = 0;
  state.turn = lead;
}

function play(
  state: MatchState,
  player: PlayerId,
  cardIds: string[],
  events: GameEvent[],
): ErrorCode | null {
  if (state.phase !== 'play') return 'wrongPhase';
  if (state.turn !== player) return 'notYourTurn';
  const cards = pickFromHand(state, player, cardIds);
  if (!cards) return 'cardNotInHand';
  const set = analyzeSet(cards);
  if (!set) return 'invalidSet';

  const { rules } = state;
  const previous = state.pile;
  let spadeThree = false;
  const wheel = set.rank === WHEEL_RANK;
  if (previous && !wheel) {
    if (set.count !== previous.count) return 'wrongCount';
    if (!beats(cards, previous, state.revolution, rules)) return 'tooWeak';
    spadeThree = beatsJokerWithSpadeThree(cards, previous, rules);
  }

  const ids = new Set(cardIds);
  state.hands[player] = state.hands[player]!.filter((c) => !ids.has(c.id));
  state.pile = { cards, count: set.count, rank: set.rank, by: player };
  state.passCount = 0;
  state.seen = [...(state.seen ?? []), ...cardIds];
  events.push({ type: 'played', player, cards });
  if (wheel) events.push({ type: 'wheelStop', player });

  if (rules.revolution && set.count === 4) {
    state.revolution = !state.revolution;
    events.push({ type: 'revolution', active: state.revolution });
  }

  if (state.hands[player]!.length === 0) {
    state.finished.push(player);
    events.push({ type: 'finished', player, place: state.finished.length });

    const formerTycoon = state.prevPlacement?.[0];
    if (
      rules.bankruptcy &&
      state.finished.length === 1 &&
      formerTycoon !== undefined &&
      formerTycoon !== player
    ) {
      state.bankrupt = formerTycoon;
      // The discarded hand is out of the round; counting it as seen keeps deckCounts - seen equal to the cards still held.
      state.seen = [...(state.seen ?? []), ...state.hands[formerTycoon]!.map((c) => c.id)];
      state.hands[formerTycoon] = [];
      events.push({ type: 'bankrupt', player: formerTycoon });
    }

    const remaining = activePlayers(state);
    if (remaining.length <= 1) {
      endRound(state, remaining, events);
      return null;
    }
  }

  const eightStop = rules.eightStop && set.rank === 8;
  if (wheel || eightStop || spadeThree) {
    const lead = isActive(state, player) ? player : nextActive(state, player);
    clearTrick(state, lead);
    const reason = wheel ? 'wheelStop' : eightStop ? 'eightStop' : 'spadeThree';
    events.push({ type: 'trickCleared', reason, lead });
  } else {
    state.turn = nextActive(state, player);
  }
  return null;
}

function endRound(state: MatchState, remaining: PlayerId[], events: GameEvent[]): void {
  const placement = [...state.finished, ...remaining];
  if (state.bankrupt) placement.push(state.bankrupt);
  const n = placement.length;
  placement.forEach((p, i) => {
    state.scores[p] = state.scores[p]! + (n - 1 - i);
  });
  state.placement = placement;
  state.history.push(placement);
  state.pile = null;
  state.passCount = 0;
  state.turn = null;
  events.push({ type: 'roundEnded', placement });
  if (state.round >= state.rules.rounds) {
    state.phase = 'matchEnd';
    events.push({ type: 'matchEnded', standings: standings(state) });
  } else {
    state.phase = 'roundEnd';
  }
}

// ---------------------------------------------------------------------------
// Legal plays and per-player view
// ---------------------------------------------------------------------------

/**
 * All distinct plays for the player whose turn it is. Cards of the same rank are
 * interchangeable, so one representative per rank and size is returned.
 */
export function legalPlays(state: MatchState, player: PlayerId): Card[][] {
  if (state.phase !== 'play' || state.turn !== player) return [];
  const hand = state.hands[player] ?? [];
  const jokers = hand.filter(isJoker);
  const byRank = new Map<number, Card[]>();
  for (const c of hand) {
    if (isJoker(c) || isWheel(c)) continue;
    const group = byRank.get(c.rank) ?? [];
    // Keep the 3 of spades for last so it is not spent as an ordinary 3.
    if (c.id === 'S3') group.push(c);
    else group.unshift(c);
    byRank.set(c.rank, group);
  }

  const pile = state.pile;
  const counts = pile ? [pile.count] : [1, 2, 3, 4];
  const plays: Card[][] = [];
  for (const count of counts) {
    for (const group of byRank.values()) {
      const wild = Math.max(0, count - group.length);
      if (wild > jokers.length) continue;
      plays.push([...group.slice(0, count - wild), ...jokers.slice(0, wild)]);
    }
    if (count <= jokers.length) plays.push(jokers.slice(0, count));
  }
  const spadeThree = hand.find((c) => c.id === 'S3');
  if (spadeThree && pile && pile.count === 1) plays.push([spadeThree]);
  // The Wheel goes alone, on a lead and on any pile.
  const wheel = hand.find(isWheel);
  if (wheel) plays.push([wheel]);

  const seen = new Set<string>();
  return plays.filter((cards) => {
    const key = cards
      .map((c) => c.id)
      .sort()
      .join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return !pile || beats(cards, pile, state.revolution, state.rules);
  });
}

/** What one player is allowed to see: their own hand, only card counts of the others. */
export function viewFor(state: MatchState, you: PlayerId): PlayerView {
  const titles = state.prevPlacement ? titlesFor(state.prevPlacement) : null;
  const order = state.placement ?? state.finished;
  const pending = state.pendingGives.find((g) => g.from === you);
  return {
    you,
    rules: state.rules,
    round: state.round,
    phase: state.phase,
    turn: state.turn,
    hand: state.hands[you] ?? [],
    players: state.players.map((id) => {
      const index = order.indexOf(id);
      return {
        id,
        cardCount: state.hands[id]?.length ?? 0,
        title: titles?.[id] ?? null,
        place: index >= 0 ? index + 1 : null,
        bankrupt: state.bankrupt === id,
        score: state.scores[id] ?? 0,
      };
    }),
    pile: state.pile,
    revolution: state.revolution,
    yourGive: pending ? { to: pending.to, count: pending.count } : null,
    waitingForGives: state.pendingGives.map((g) => g.from),
    placement: state.placement,
    seen: seenCounts(state),
    deckCounts: deckCounts(state.rules),
  };
}

/** Cards per rank in the deck (3..15, 16 = joker, 17 = Wheel). */
export function deckCounts(rules: Rules): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const c of buildDeck(rules.jokers, wheelCount(rules))) counts[c.rank] = (counts[c.rank] ?? 0) + 1;
  counts[JOKER_RANK] ??= 0;
  counts[WHEEL_RANK] ??= 0;
  return counts;
}

/** Cards played openly this round per rank; every rank of the deck is present, starting at 0. */
export function seenCounts(state: MatchState): Record<number, number> {
  const rankById = new Map(
    buildDeck(state.rules.jokers, wheelCount(state.rules)).map((c) => [c.id, c.rank]),
  );
  const counts: Record<number, number> = {};
  for (const rank of new Set(rankById.values())) counts[rank] = 0;
  counts[JOKER_RANK] ??= 0;
  counts[WHEEL_RANK] ??= 0;
  for (const id of state.seen ?? []) {
    const rank = rankById.get(id);
    if (rank !== undefined) counts[rank] = (counts[rank] ?? 0) + 1;
  }
  return counts;
}
