import { buildDeck, isJoker, isWheel, strength } from './cards';
import { analyzeSet, legalPlays } from './engine';
import { JOKER_RANK, type Action, type Card, type MatchState, type PlayerId, type Rng } from './types';

export type BotLevel = 'easy' | 'normal' | 'hard';

/**
 * Picks an action for a player the way a bot of the given level would. Uses only what
 * the player could see at the table: its own hand, the pile, the cards played so far
 * and the other players' card counts. Returns null when the player has nothing to do.
 *
 * Deterministic for a given state; pass an rng to make the easy bot's whims random.
 */
export function chooseBotAction(
  state: MatchState,
  player: PlayerId,
  level: BotLevel = 'normal',
  rng?: Rng,
): Action | null {
  const hand = state.hands[player] ?? [];

  if (state.phase === 'exchange') {
    const pending = state.pendingGives.find((g) => g.from === player);
    if (!pending) return null;
    const cards = level === 'hard' ? hardGive(hand, pending.count) : lowest(hand, pending.count);
    return { type: 'give', player, cardIds: cards.map((c) => c.id) };
  }

  if (state.phase !== 'play' || state.turn !== player) return null;
  const legal = legalPlays(state, player);
  if (legal.length === 0) return { type: 'pass', player };
  // The Wheel is a decision of its own: the levels choose among the ordinary plays and
  // say separately when the Wheel goes.
  const wheel = legal.find((cards) => isWheel(cards[0]!)) ?? null;
  const plays = legal.filter((cards) => cards !== wheel);

  const cards =
    level === 'easy'
      ? easyPlay(state, player, plays, wheel, rng)
      : level === 'hard'
        ? hardPlay(state, player, plays, wheel)
        : normalPlay(state, player, plays, wheel);
  return cards ? { type: 'play', player, cardIds: cards.map((c) => c.id) } : { type: 'pass', player };
}

/** Wheels cannot be given away. */
const tradable = (hand: Card[]): Card[] => hand.filter((c) => !isWheel(c));
const lowest = (hand: Card[], count: number): Card[] =>
  tradable(hand).sort((a, b) => a.rank - b.rank).slice(0, count);
const rankOf = (cards: Card[]): number => cards.find((c) => !isJoker(c))?.rank ?? JOKER_RANK;
const jokersIn = (cards: Card[]): number => cards.filter(isJoker).length;

/** Card counts of the opponents who are still playing this round. */
function opponentCounts(state: MatchState, player: PlayerId): number[] {
  return state.players
    .filter((p) => p !== player)
    .map((p) => state.hands[p]?.length ?? 0)
    .filter((n) => n > 0);
}

// ---------------------------------------------------------------------------
// normal: the original heuristic

function normalPlay(state: MatchState, player: PlayerId, plays: Card[][], wheel: Card[] | null): Card[] | null {
  const hand = state.hands[player] ?? [];
  const goingOut = plays.find((cards) => cards.length === hand.length);
  if (goingOut) return goingOut;

  if (wheel) {
    const own = tradable(hand);
    // The Wheel and one last set: take the lead and go out with the next play.
    if (own.length === 0 || analyzeSet(own)) return wheel;
    if (state.pile) {
      const ownerCards = state.hands[state.pile.by]?.length ?? 0;
      const groups = new Set(own.filter((c) => !isJoker(c)).map((c) => c.rank)).size;
      // Whoever holds the trick is about to go out, or two plays from the lead finish the hand.
      const wanted = (ownerCards > 0 && ownerCards <= 2) || groups <= 2;
      if (plays.length === 0) return wanted ? wheel : null;
    }
  }
  if (plays.length === 0) return null;

  const rev = state.revolution;
  // Cheapest first: no jokers, weakest rank; when leading, shed as many cards as possible.
  const cost = (cards: Card[]) => jokersIn(cards) * 100 + strength(rankOf(cards), rev) * 10 - cards.length;
  const best = [...plays].sort((a, b) => cost(a) - cost(b))[0]!;

  if (state.pile) {
    const topNatural = rev ? 3 : 15;
    const premium = jokersIn(best) > 0 || rankOf(best) === topNatural;
    const opponentClose = opponentCounts(state, player).some((n) => n <= 2);
    // Hold strong cards back while there is no pressure.
    if (premium && hand.length > 5 && !opponentClose) return null;
  }
  return best;
}

// ---------------------------------------------------------------------------
// easy: passive and short-sighted, but always legal

/** Small deterministic hash of the visible situation, so the easy bot's whims are reproducible. */
function whim(state: MatchState, player: PlayerId): number {
  const ids = (cards: Card[] | undefined) => (cards ?? []).map((c) => c.id).join('');
  const text = `${state.round}|${player}|${state.passCount}|${ids(state.pile?.cards)}|${ids(state.hands[player])}`;
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function easyPlay(state: MatchState, player: PlayerId, plays: Card[][], wheel: Card[] | null, rng?: Rng): Card[] | null {
  // No plan for the Wheel: out it goes at the first chance.
  if (wheel) return wheel;
  const roll = rng ? rng() : whim(state, player);
  if (!state.pile) {
    // Leads one card at a time, weakest first, and tears its sets apart doing so.
    const singles = plays.filter((cards) => cards.length === 1);
    return [...singles].sort((a, b) => a[0]!.rank - b[0]!.rank)[0] ?? plays[0]!;
  }
  // Often lets the trick go even though it could take it.
  if (roll < 0.4) return null;
  // Otherwise grabs any card that fits: no saving of jokers, twos or sets.
  return plays[Math.min(plays.length - 1, Math.floor(((roll - 0.4) / 0.6) * plays.length))]!;
}

// ---------------------------------------------------------------------------
// hard: counts cards, keeps control cards and sets, plans the way out

interface Group {
  rank: number;
  cards: Card[];
}

function groupsOf(hand: Card[]): { groups: Group[]; jokers: Card[] } {
  const byRank = new Map<number, Card[]>();
  const jokers: Card[] = [];
  for (const c of hand) {
    if (isJoker(c)) jokers.push(c);
    else byRank.set(c.rank, [...(byRank.get(c.rank) ?? []), c]);
  }
  return { groups: [...byRank].map(([rank, cards]) => ({ rank, cards })), jokers };
}

/** What the player has not seen yet: everything outside its hand that was not played openly. */
function unseen(state: MatchState, player: PlayerId) {
  const known = new Set<string>([...(state.seen ?? []), ...(state.hands[player] ?? []).map((c) => c.id)]);
  const byRank = new Map<number, number>();
  let jokers = 0;
  let spadeThree = false;
  for (const c of buildDeck(state.rules.jokers)) {
    if (known.has(c.id)) continue;
    if (isJoker(c)) jokers += 1;
    else byRank.set(c.rank, (byRank.get(c.rank) ?? 0) + 1);
    if (c.id === 'S3') spadeThree = true;
  }
  return { byRank, jokers, spadeThree };
}

type Unseen = ReturnType<typeof unseen>;

/** True if no opponent can possibly answer this play (or it ends the trick by itself). */
function isControl(state: MatchState, pool: Unseen, maxOpponent: number, count: number, rank: number, rev: boolean): boolean {
  if (state.rules.eightStop && rank === 8) return true;
  if (count > maxOpponent) return true;
  if (rank === JOKER_RANK) return count > 1 || !(state.rules.spadeThreeBeatsJoker && pool.spadeThree);
  if (pool.jokers >= count) return false;
  const mine = strength(rank, rev);
  for (const [r, n] of pool.byRank) {
    if (strength(r, rev) > mine && n + pool.jokers >= count) return false;
  }
  return true;
}

/** Average strength of the natural cards, 0 (weakest) to 1. */
function quality(cards: Card[], rev: boolean): number {
  const naturals = cards.filter((c) => !isJoker(c));
  if (naturals.length === 0) return 1;
  return naturals.reduce((sum, c) => sum + (strength(c.rank, rev) - 3) / 12, 0) / naturals.length;
}

function hardGive(all: Card[], count: number): Card[] {
  const hand = tradable(all);
  const { groups, jokers } = groupsOf(hand);
  const size = new Map(groups.map((g) => [g.rank, g.cards.length]));
  // The weakest lone cards go first; pairs and better stay together, as does the joker killer
  // while a joker is out there.
  const keep = (c: Card) =>
    isJoker(c) || c.rank === 8 || c.rank >= 12 || (c.id === 'S3' && jokers.length < 2) ? 2 : size.get(c.rank)! > 1 ? 1 : 0;
  return [...hand].sort((a, b) => keep(a) - keep(b) || a.rank - b.rank || a.id.localeCompare(b.id)).slice(0, count);
}

function hardPlay(state: MatchState, player: PlayerId, plays: Card[][], wheel: Card[] | null): Card[] | null {
  const full = state.hands[player] ?? [];
  const goingOut = plays.find((cards) => cards.length === full.length);
  if (goingOut) return goingOut;
  // Everything below plans with the ordinary cards; the Wheel is one guaranteed lead on top.
  const hand = tradable(full);
  if (wheel && (hand.length === 0 || analyzeSet(hand))) return wheel;

  const rev = state.revolution;
  const pile = state.pile;
  const pool = unseen(state, player);
  const others = opponentCounts(state, player);
  const maxOpponent = Math.max(0, ...others);
  const minOpponent = Math.min(99, ...others);
  const { groups, jokers } = groupsOf(hand);
  const power = (rank: number) => strength(rank, rev);
  const control = (count: number, rank: number, flipped = false) =>
    isControl(state, pool, maxOpponent, count, rank, flipped ? !rev : rev);
  const topNatural = rev ? 3 : 15;
  const groupSize = (rank: number) => groups.find((g) => g.rank === rank)?.cards.length ?? 0;

  /** Groups in `rest` that are not sure to win a trick. With at most one, the hand goes out from the lead. */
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
  const flips = (cards: Card[]) => state.rules.revolution && cards.length === 4;
  /** After this play the rest of the hand goes out without anybody being able to stop it. */
  const wins = (cards: Card[]) => {
    const flipped = flips(cards);
    // The play has to hold the lead, judged by the order that applies once it is on the table.
    if (!control(cards.length, rankOf(cards), flipped)) return false;
    const rest = without(cards);
    // No four of a kind may be left over: playing it would turn the order around again.
    if (groupsOf(rest).groups.some((g) => g.cards.length === 4)) return false;
    // The Wheel takes the lead back once, so it covers one more group that loses its trick.
    return losers(rest, flipped) <= (wheel ? 2 : 1);
  };

  // A sure way out beats everything else.
  const sure = plays.filter(wins).sort((a, b) => b.length - a.length)[0];
  if (sure) return sure;
  // The Wheel takes the lead and the rest of the hand cannot be stopped from there.
  const noQuad = !groups.some((g) => g.cards.length === 4);
  if (wheel && noQuad && losers(hand) <= 1) return wheel;

  const usesJoker = (cards: Card[]) => jokersIn(cards) > 0;
  const whole = (cards: Card[]) => !usesJoker(cards) && groupSize(rankOf(cards)) === cards.length;
  const byPower = (a: Card[], b: Card[]) => power(rankOf(a)) - power(rankOf(b));
  /** A revolution pays off when the cards left over are, on balance, weak ones. */
  const wantsFlip = (cards: Card[]) => {
    const rest = without(cards);
    return rest.length > 0 && quality(rest, !rev) > quality(rest, rev) + 0.08;
  };

  if (!pile) {
    // Revolution on purpose, never by accident.
    const quads = plays.filter((cards) => cards.length === 4 && jokersIn(cards) <= 1);
    const flip = quads.filter(wantsFlip).sort(byPower)[0];
    if (flip) return flip;

    const natural = plays.filter((cards) => whole(cards) && !(flips(cards) && !wantsFlip(cards)));
    const junk = (list: Card[][]) =>
      list.filter((cards) => rankOf(cards) !== 8 && !control(cards.length, rankOf(cards))).sort(byPower);
    if (minOpponent <= 2) {
      // Somebody is about to go out: do not hand them a trick they can take with their last cards.
      const safe = natural.filter((cards) => cards.length > minOpponent);
      const pick = junk(safe)[0] ?? [...safe].sort(byPower)[0];
      if (pick) return pick;
      // Only sets they can match are left: lead the strongest and keep the pressure on.
      const strong = [...natural].sort(byPower);
      const top = strong[strong.length - 1];
      if (top) return top;
    }
    // Get rid of the weakest group that will never win a trick by itself; keep 8s, twos and jokers.
    const weak = junk(natural)[0];
    if (weak) return weak;
    const rest = [...natural].sort(byPower)[0];
    if (rest) return rest;
    // Only an unwanted four of a kind or jokers remain: split the set, then the jokers.
    const noFlip = plays
      .filter((cards) => !flips(cards) && !usesJoker(cards))
      .sort((a, b) => byPower(a, b) || b.length - a.length)[0];
    return noFlip ?? [...plays].sort((a, b) => jokersIn(a) - jokersIn(b) || byPower(a, b))[0]!;
  }

  // ---- answering a pile ----
  // The 3 of spades on a lone joker wins the trick with the weakest card there is.
  const killer = plays.find((cards) => cards.length === 1 && cards[0]!.id === 'S3' && pile.rank === JOKER_RANK);
  if (killer) return killer;

  const ownerCards = state.hands[pile.by]?.length ?? 0;
  const threat = minOpponent <= 2 || (ownerCards > 0 && ownerCards <= 3);
  // Nothing in hand answers this pile and somebody is close to going out: break their control.
  if (wheel && plays.length === 0) return threat ? wheel : null;
  const candidates = plays.filter((cards) => !flips(cards) || wantsFlip(cards) || threat);
  const isPremium = (cards: Card[]) => usesJoker(cards) || rankOf(cards) === topNatural;
  const cheap = candidates.filter((cards) => whole(cards) && !isPremium(cards)).sort(byPower);
  if (cheap[0]) return cheap[0];

  const controls = groups.filter((g) => control(g.cards.length, g.rank)).length + (jokers.length > 0 ? 1 : 0);
  // Strong cards are for taking the lead when it matters: under pressure, late in the round,
  // or when there are enough of them to cover every weak group.
  const spend = threat || hand.length <= 6 || controls >= losers(hand);
  const premium = candidates.filter((cards) => whole(cards) && isPremium(cards)).sort(byPower);
  const breaking = candidates.filter((cards) => !usesJoker(cards) && !whole(cards)).sort(byPower);
  const split = breaking.find((cards) => rankOf(cards) !== topNatural && rankOf(cards) !== 8);
  if (split && (threat || hand.length <= 7 || power(rankOf(split)) >= 11)) return split;
  if (!spend) return null;
  if (premium[0]) return premium[0];
  const wild = candidates.filter(usesJoker).sort((a, b) => jokersIn(a) - jokersIn(b) || byPower(a, b));
  if (threat || hand.length <= 4) return breaking[0] ?? wild[0] ?? null;
  // A lone joker is the usual way to take a trick back.
  return wild.find((cards) => cards.length === 1) ?? null;
}
