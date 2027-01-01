import {
  JOKER_RANK,
  analyzeSet,
  applyAction,
  buildDeck,
  chooseFairAction,
  chooseUltraAction,
  isJoker,
  isWheel,
  legalPlays,
  observeHabits,
  strength,
  type Action,
  type Card,
  type MatchState,
  type PlayerId,
  type UltraHabits,
} from '../src/index';

/**
 * Stand-ins for human players of different styles, for the simulation only. `patient` and
 * `counter` use what a person at the table can know: their own hand, the pile, the cards played
 * openly and everybody's card count. `oracle` sees every hand: nobody plays that well, it is the
 * ceiling the computer players are measured against.
 */
export type HumanStyle = 'fair' | 'patient' | 'counter' | 'oracle' | 'exploiter';

export function chooseHumanAction(
  style: HumanStyle,
  state: MatchState,
  player: PlayerId,
  bots: PlayerId[] = [],
  habits: UltraHabits = {},
): Action | null {
  if (style === 'fair') return chooseFairAction(state, player);
  if (style === 'oracle') return chooseOracleAction(state, player);
  if (style === 'exploiter') return chooseExploiterAction(state, player, bots, habits);
  // What goes back in the exchange is the fair stand-in's choice: weak lone cards, sets kept.
  if (state.phase === 'exchange') return chooseFairAction(state, player);
  if (state.phase !== 'play' || state.turn !== player) return null;
  const cards = style === 'patient' ? patientPlay(state, player) : counterPlay(state, player);
  return cards ? { type: 'play', player, cardIds: cards.map((c) => c.id) } : { type: 'pass', player };
}

/**
 * The strongest opponent there could be: a selfish player with open cards. It searches its own
 * moves over the true hands (the machinery of the computer players, as a team of one) and wants
 * nothing but its own place.
 */
export function chooseOracleAction(state: MatchState, player: PlayerId): Action | null {
  return chooseUltraAction(state, player, { bots: [player], humans: state.players.filter((p) => p !== player) });
}

/**
 * Not a person either: it tries every one of its moves against the computer players as they
 * really play (their actual decisions, not a model of them), finishing the round patiently, and
 * keeps the move that ends best for it. Slow; it exists to find the lines that beat the bots.
 */
export function chooseExploiterAction(state: MatchState, player: PlayerId, bots: PlayerId[], known: UltraHabits = {}): Action | null {
  if (state.phase !== 'play') return chooseFairAction(state, player);
  if (state.turn !== player) return null;
  const humans = state.players.filter((p) => !bots.includes(p));
  const options: Action[] = legalPlays(state, player).map((cards) => ({ type: 'play', player, cardIds: cards.map((c) => c.id) }));
  if (state.pile) options.push({ type: 'pass', player });
  const own = chooseHumanAction('patient', state, player)!;
  if (options.length <= 1) return own;
  const same = (a: Action, b: Action) => JSON.stringify(a) === JSON.stringify(b);
  let best = own;
  let bestValue = -1e9;
  for (const option of [own, ...options.filter((o) => !same(o, own))]) {
    let value = -1e9;
    for (const style of ['patient', 'fair'] as const) {
      // The bots keep learning from what they see, in the trial as at the table.
      let habits = observeHabits(known, state, option, humans);
      let s = applyAction(state, option);
      for (let step = 0; step < 400 && s.ok && s.state.phase === 'play'; step++) {
        const actor = s.state.turn!;
        const action = bots.includes(actor)
          ? chooseUltraAction(s.state, actor, { bots, humans, habits })
          : chooseHumanAction(actor === player ? style : 'fair', s.state, actor);
        if (!bots.includes(actor)) habits = observeHabits(habits, s.state, action!, humans);
        s = applyAction(s.state, action!);
      }
      if (!s.ok) throw new Error(s.error);
      const end = s.state;
      const place = end.placement!.indexOf(player);
      const top = Math.max(...end.players.filter((p) => p !== player).map((p) => end.scores[p]!));
      const v = (end.phase === 'matchEnd' && end.scores[player]! >= top && (end.scores[player]! > top || place === 0) ? 1000 : 0) - 10 * place + (end.scores[player]! - top);
      if (v > value) value = v;
    }
    if (value > bestValue) {
      bestValue = value;
      best = option;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// What a player at the table knows

interface Group {
  rank: number;
  cards: Card[];
}

interface Table {
  full: Card[];
  /** The hand without the Wheel. */
  hand: Card[];
  wheel: Card[] | null;
  plays: Card[][];
  groups: Group[];
  jokers: Card[];
  rev: boolean;
  topNatural: number;
  maxOpponent: number;
  minOpponent: number;
  /** Jokers nobody has shown yet and that are not in the own hand. */
  jokersOut: number;
  control: (count: number, rank: number, flipped?: boolean) => boolean;
  losers: (rest: Card[], flipped?: boolean) => number;
  without: (cards: Card[]) => Card[];
  power: (cards: Card[]) => number;
  whole: (cards: Card[]) => boolean;
  flips: (cards: Card[]) => boolean;
  /** After this play the rest of the hand goes out and nobody can stop it. */
  wins: (cards: Card[]) => boolean;
}

const rankOf = (cards: Card[]): number => cards.find((c) => !isJoker(c))?.rank ?? JOKER_RANK;
const jokersIn = (cards: Card[]): number => cards.filter(isJoker).length;

function groupsOf(hand: Card[]): { groups: Group[]; jokers: Card[] } {
  const byRank = new Map<number, Card[]>();
  const jokers: Card[] = [];
  for (const c of hand) {
    if (isJoker(c)) jokers.push(c);
    else byRank.set(c.rank, [...(byRank.get(c.rank) ?? []), c]);
  }
  return { groups: [...byRank].map(([rank, cards]) => ({ rank, cards })), jokers };
}

function look(state: MatchState, player: PlayerId): Table {
  const full = state.hands[player] ?? [];
  const legal = legalPlays(state, player);
  const wheel = legal.find((cards) => isWheel(cards[0]!)) ?? null;
  const plays = legal.filter((cards) => cards !== wheel);
  const hand = full.filter((c) => !isWheel(c));
  const rev = state.revolution;

  const known = new Set<string>([...(state.seen ?? []), ...full.map((c) => c.id)]);
  const byRank = new Map<number, number>();
  let jokersOut = 0;
  let spadeThree = false;
  for (const c of buildDeck(state.rules.jokers)) {
    if (known.has(c.id)) continue;
    if (isJoker(c)) jokersOut += 1;
    else byRank.set(c.rank, (byRank.get(c.rank) ?? 0) + 1);
    if (c.id === 'S3') spadeThree = true;
  }
  const others = state.players
    .filter((p) => p !== player)
    .map((p) => state.hands[p]?.length ?? 0)
    .filter((n) => n > 0);
  const maxOpponent = Math.max(0, ...others);
  const minOpponent = Math.min(99, ...others);

  const control = (count: number, rank: number, flipped = false): boolean => {
    const order = flipped ? !rev : rev;
    if (state.rules.eightStop && rank === 8) return true;
    if (count > maxOpponent) return true;
    if (rank === JOKER_RANK) return count > 1 || !(state.rules.spadeThreeBeatsJoker && spadeThree);
    if (jokersOut >= count) return false;
    const mine = strength(rank, order);
    for (const [r, n] of byRank) if (strength(r, order) > mine && n + jokersOut >= count) return false;
    return true;
  };
  const losers = (rest: Card[], flipped = false): number => {
    const g = groupsOf(rest);
    let open = g.groups.filter((x) => !control(x.cards.length, x.rank, flipped)).length;
    if (g.jokers.length > 0 && !control(g.jokers.length, JOKER_RANK, flipped)) open += 1;
    return open;
  };
  const without = (cards: Card[]) => {
    const ids = new Set(cards.map((c) => c.id));
    return hand.filter((c) => !ids.has(c.id));
  };
  const { groups, jokers } = groupsOf(hand);
  const groupSize = (rank: number) => groups.find((g) => g.rank === rank)?.cards.length ?? 0;
  const flips = (cards: Card[]) => state.rules.revolution && cards.length === 4;
  const wins = (cards: Card[]) => {
    const flipped = flips(cards);
    if (!control(cards.length, rankOf(cards), flipped)) return false;
    const rest = without(cards);
    if (groupsOf(rest).groups.some((g) => g.cards.length === 4)) return false;
    return losers(rest, flipped) <= (wheel ? 2 : 1);
  };
  return {
    full,
    hand,
    wheel,
    plays,
    groups,
    jokers,
    rev,
    topNatural: rev ? 3 : 15,
    maxOpponent,
    minOpponent,
    jokersOut,
    control,
    losers,
    without,
    power: (cards) => strength(rankOf(cards), rev),
    whole: (cards) => jokersIn(cards) === 0 && groupSize(rankOf(cards)) === cards.length,
    flips,
    wins,
  };
}

/** The moves every sensible player makes: going out, and a way out nobody can stop. */
function forced(state: MatchState, t: Table): Card[] | null {
  const goingOut = t.plays.find((cards) => cards.length === t.full.length);
  if (goingOut) return goingOut;
  if (t.wheel && (t.hand.length === 0 || analyzeSet(t.hand))) return t.wheel;
  const sure = t.plays.filter(t.wins).sort((a, b) => b.length - a.length)[0];
  if (sure) return sure;
  const noQuad = !t.groups.some((g) => g.cards.length === 4);
  if (t.wheel && noQuad && t.losers(t.hand) <= 1) return t.wheel;
  if (state.pile) {
    const killer = t.plays.find((cards) => cards.length === 1 && cards[0]!.id === 'S3' && state.pile!.rank === JOKER_RANK);
    if (killer) return killer;
  }
  return null;
}

/** Cards a careful player does not let go of early: jokers, the top rank, 8s, the joker killer. */
function prized(state: MatchState, t: Table, cards: Card[]): boolean {
  if (jokersIn(cards) > 0) return true;
  const rank = rankOf(cards);
  if (rank === t.topNatural) return true;
  if (rank === 8 && state.rules.eightStop) return true;
  return cards.some((c) => c.id === 'S3') && t.jokersOut > 0 && state.rules.spadeThreeBeatsJoker;
}

const byPower = (t: Table) => (a: Card[], b: Card[]) => t.power(a) - t.power(b) || a.length - b.length;

/** Leads everybody agrees on: the weakest whole group, never a four by accident, bigger sets under pressure. */
function quietLead(state: MatchState, t: Table): Card[] {
  const order = byPower(t);
  const natural = t.plays.filter((cards) => t.whole(cards) && !t.flips(cards));
  const plain = natural.filter((cards) => !prized(state, t, cards)).sort(order);
  if (t.minOpponent <= 2) {
    // Somebody is about to go out: no trick they can take with their last cards.
    const safe = plain.filter((cards) => cards.length > t.minOpponent);
    if (safe[0]) return safe[0];
    const strong = [...natural].sort(order);
    if (strong.length > 0) return strong[strong.length - 1]!;
  }
  if (plain[0]) return plain[0];
  // Only prized cards are left: 8s keep the lead, then the top rank, the jokers last.
  const eights = natural.find((cards) => rankOf(cards) === 8 && state.rules.eightStop);
  if (eights) return eights;
  const rest = [...natural].sort(order)[0];
  if (rest) return rest;
  const noFlip = t.plays.filter((cards) => !t.flips(cards) && jokersIn(cards) === 0).sort((a, b) => order(a, b) || b.length - a.length)[0];
  return noFlip ?? [...t.plays].sort((a, b) => jokersIn(a) - jokersIn(b) || order(a, b))[0]!;
}

// ---------------------------------------------------------------------------
// patient: sits on its control cards until they win the round

function patientPlay(state: MatchState, player: PlayerId): Card[] | null {
  const t = look(state, player);
  if (t.plays.length === 0 && !t.wheel) return null;
  const must = forced(state, t);
  if (must) return must;
  const pile = state.pile;
  if (!pile) return quietLead(state, t);

  const order = byPower(t);
  // A cheap whole group on the pile costs nothing.
  const cheap = t.plays.filter((cards) => t.whole(cards) && !prized(state, t, cards) && !t.flips(cards)).sort(order);
  if (cheap[0]) return cheap[0];

  const ownerCards = state.hands[pile.by]?.length ?? 0;
  const threat = ownerCards > 0 && ownerCards <= 2;
  // Strong cards leave the hand only late, or to stop somebody who is about to go out.
  const late = t.hand.length <= 4;
  if (!threat && !late) return null;
  const strong = t.plays.filter((cards) => !t.flips(cards)).sort((a, b) => jokersIn(a) - jokersIn(b) || order(a, b));
  return strong[0] ?? (threat ? t.wheel : null);
}

// ---------------------------------------------------------------------------
// counter: plans the hand as leads, takes a trick only when that brings it closer to going out

function counterPlay(state: MatchState, player: PlayerId): Card[] | null {
  const t = look(state, player);
  if (t.plays.length === 0 && !t.wheel) return null;
  const must = forced(state, t);
  if (must) return must;
  const pile = state.pile;
  if (!pile) return quietLead(state, t);

  const order = byPower(t);
  // Winners take a trick when they are played; losers have to be led or slipped onto a pile.
  const winner = (g: Group) => t.control(g.cards.length, g.rank) || g.rank === t.topNatural;
  const losers = t.groups.filter((g) => !winner(g)).length;
  const winners = t.groups.filter(winner).length + t.jokers.length + (t.wheel ? 1 : 0);

  // Slipping a losing group onto the pile is one lead less to find.
  const slip = t.plays.filter((cards) => t.whole(cards) && !prized(state, t, cards) && !t.flips(cards)).sort(order);
  if (slip[0]) return slip[0];

  const ownerCards = state.hands[pile.by]?.length ?? 0;
  const threat = ownerCards > 0 && ownerCards <= 2;
  // A top card buys one lead. It is spent when the leads in hand cover every loser, not before.
  const covered = winners > losers || (winners === losers && losers <= 1);
  if (!covered && !threat) return null;
  const holds = (cards: Card[]) => t.control(cards.length, rankOf(cards));
  const takes = t.plays
    .filter((cards) => !t.flips(cards) && (t.whole(cards) || jokersIn(cards) === cards.length || threat))
    .sort((a, b) => Number(holds(b)) - Number(holds(a)) || jokersIn(a) - jokersIn(b) || order(a, b));
  const take = takes.find(holds) ?? (threat ? takes[0] : undefined);
  if (take) return take;
  // The top rank still loses to a joker somebody holds: play it once the hand is short.
  const top = takes.find((cards) => rankOf(cards) === t.topNatural && t.hand.length <= 6);
  if (top) return top;
  return covered || threat ? (t.plays.length === 0 || threat ? t.wheel : null) : null;
}
