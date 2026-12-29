import { en } from './strings';
import { JOKER_RANK, WHEEL_RANK, analyzeSet, beats, isWheel, rankLabel, strength, type Card, type Pile, type PlayerView, type Rules } from '@tycoon/engine';

/**
 * Ids of the hand cards that can be part of at least one play that beats the pile.
 * Only enumerates candidate sets; whether a set wins is always the engine's `beats`.
 */
export function playableIds(hand: Card[], pile: Pile | null, revolution: boolean, rules: Rules): Set<string> {
  if (!pile) return new Set(hand.map((c) => c.id));
  const need = pile.count;
  const jokers = hand.filter((c) => c.rank === JOKER_RANK);
  const groups = new Map<number, Card[]>();
  for (const c of hand) {
    if (c.rank === JOKER_RANK || isWheel(c)) continue;
    groups.set(c.rank, [...(groups.get(c.rank) ?? []), c]);
  }
  /** A set of `need` cards around `card`: same rank first, jokers fill up. */
  const around = (card: Card, group: Card[], wild: Card[]): Card[] | null => {
    const set = [card, ...group.filter((c) => c !== card).slice(0, need - 1)];
    const missing = need - set.length;
    const spare = wild.filter((c) => c !== card);
    if (missing > spare.length) return null;
    return [...set, ...spare.slice(0, missing)];
  };
  const wins = (set: Card[] | null) => !!set && beats(set, pile, revolution, rules);

  const out = new Set<string>();
  for (const card of hand) {
    if (isWheel(card)) {
      out.add(card.id);
    } else if (card.rank !== JOKER_RANK) {
      if (wins(around(card, groups.get(card.rank)!, jokers))) out.add(card.id);
    } else if (
      wins(around(card, [], jokers)) ||
      [...groups.values()].some((group) => wins(around(card, group, jokers)))
    ) {
      out.add(card.id);
    }
  }
  return out;
}

const COUNT_LABEL = ['', '', `${en.setPair} `, `${en.setTriple} `, `${en.setQuad} `];

/** A set in words: "Pair of K", "Triple 7", "Joker". Empty for cards that form no set. */
export function setLabel(cards: Card[]): string {
  if (cards.length === 1 && isWheel(cards[0]!)) return en.wheel;
  const set = analyzeSet(cards);
  if (!set || cards.some(isWheel)) return '';
  return `${COUNT_LABEL[set.count] ?? ''}${rankLabel(set.rank)}`;
}

/**
 * Card tracker: per rank, how many cards you have not seen yet (deck minus what was played openly
 * minus your own hand). Null when the server does not send the counts.
 */
export function unseenByRank(view: Pick<PlayerView, 'seen' | 'deckCounts' | 'hand'>): Map<number, { left: number; deck: number }> | null {
  const { seen, deckCounts, hand } = view;
  if (!seen || !deckCounts) return null;
  const mine = new Map<number, number>();
  for (const c of hand) mine.set(c.rank, (mine.get(c.rank) ?? 0) + 1);
  const out = new Map<number, { left: number; deck: number }>();
  for (let rank = 3; rank <= WHEEL_RANK; rank++) {
    const deck = deckCounts[rank] ?? 0;
    if (!deck) continue;
    out.set(rank, { left: Math.max(0, deck - (seen[rank] ?? 0) - (mine.get(rank) ?? 0)), deck });
  }
  return out;
}

const idKey = (cards: Card[]) =>
  cards
    .map((c) => c.id)
    .sort()
    .join(',');

/**
 * Plays worth suggesting, best first. Candidates are enumerated here, whether one beats the pile is
 * always the engine's `beats`. Order: finish the round if possible; when beating, the weakest set that
 * does it; when leading, low cards first and whole groups rather than split ones. Jokers, the
 * strongest rank and 8s (with 8-stop) are held back.
 */
export function suggestPlays(view: Pick<PlayerView, 'hand' | 'pile' | 'revolution' | 'rules' | 'seen' | 'deckCounts' | 'players' | 'you'>): Card[][] {
  const { pile, revolution, rules } = view;
  const wheel = view.hand.find(isWheel);
  // The Wheel is never part of a set; it is weighed on its own at the end.
  const hand = view.hand.filter((c) => !isWheel(c));
  const jokers = hand.filter((c) => c.rank === JOKER_RANK);
  const groups = new Map<number, Card[]>();
  for (const c of hand) {
    if (c.rank === JOKER_RANK) continue;
    const group = groups.get(c.rank) ?? [];
    // The 3 of spades goes last so it is not spent as an ordinary 3.
    if (c.id === 'S3') group.push(c);
    else group.unshift(c);
    groups.set(c.rank, group);
  }

  const plays: Card[][] = [];
  for (const count of pile ? [pile.count] : [1, 2, 3, 4]) {
    for (const group of groups.values()) {
      const wild = Math.max(0, count - group.length);
      if (wild > jokers.length) continue;
      plays.push([...group.slice(0, count - wild), ...jokers.slice(0, wild)]);
    }
    if (count <= jokers.length) plays.push(jokers.slice(0, count));
  }
  const spadeThree = hand.find((c) => c.id === 'S3');
  if (spadeThree && pile && pile.count === 1) plays.push([spadeThree]);

  const jokersOut = Math.max(0, (view.deckCounts?.[JOKER_RANK] ?? rules.jokers) - (view.seen?.[JOKER_RANK] ?? 0) - jokers.length);
  const mean = (cards: Card[], flipped: boolean) =>
    cards.length ? cards.reduce((sum, c) => sum + strength(c.rank, flipped), 0) / cards.length : 0;

  const cost = (cards: Card[]): number => {
    if (cards.length === hand.length && !wheel) return -1000;
    const set = analyzeSet(cards)!;
    const power = strength(set.rank, revolution);
    const wild = set.rank === JOKER_RANK ? cards.length : cards.filter((c) => c.rank === JOKER_RANK).length;
    const kept = (groups.get(set.rank)?.length ?? 0) - (cards.length - wild);
    let total = power + wild * 30;
    if (kept > 0) total += 4 + kept;
    if (set.rank !== JOKER_RANK && power === 15) total += 20;
    if (rules.eightStop && set.rank === 8) total += 12;
    if (cards.length === 1 && cards[0]!.id === 'S3' && rules.spadeThreeBeatsJoker) {
      if (pile?.rank === JOKER_RANK) total -= 50;
      else if (jokersOut > 0) total += 3;
    }
    if (!pile && power <= 10) total -= 0.6 * (cards.length - 1);
    if (rules.revolution && cards.length === 4) {
      // Only turn the order around when the rest of the hand is better off for it.
      const rest = hand.filter((c) => !cards.includes(c) && c.rank !== JOKER_RANK);
      if (mean(rest, !revolution) < mean(rest, revolution)) total += 10;
    }
    return total;
  };

  const seenKeys = new Set<string>();
  const ranked = plays
    .filter((cards) => {
      const key = idKey(cards);
      if (seenKeys.has(key) || !analyzeSet(cards)) return false;
      seenKeys.add(key);
      return !pile || beats(cards, pile, revolution, rules);
    })
    .map((cards) => ({ cards, cost: cost(cards) }))
    .sort((a, b) => a.cost - b.cost || a.cards.length - b.cards.length);
  const out = ranked.map((entry) => entry.cards);
  if (!wheel) return out;

  // The Wheel takes the lead from anything. Worth it as the last card, to stop somebody who is
  // about to go out, or when nothing else beats the pile and the lead can be used well.
  if (hand.length === 0) return [[wheel]];
  if (!pile) return out;
  const cheap = ranked.some((entry) => entry.cost < 30);
  const leader = view.players.find((p) => p.id === pile.by);
  const danger = pile.by !== view.you && !!leader && leader.cardCount > 0 && leader.cardCount <= 2;
  const followUp = hand.length <= 3 || [...groups.values()].some((group) => group.length >= 2);
  if (danger && !cheap) return [[wheel], ...out];
  if (out.length === 0 && followUp) return [[wheel]];
  return out;
}

/** Cards to hand over in the exchange: the weakest loose ones; pairs, 8s, 2s and jokers stay. */
export function suggestGives(hand: Card[], count: number, rules: Rules): Card[][] {
  hand = hand.filter((c) => !isWheel(c));
  const size = new Map<number, number>();
  for (const c of hand) size.set(c.rank, (size.get(c.rank) ?? 0) + 1);
  const worth = (c: Card) =>
    c.rank +
    (c.rank === JOKER_RANK ? 100 : 0) +
    (c.rank === 15 ? 40 : 0) +
    (rules.eightStop && c.rank === 8 ? 20 : 0) +
    (c.id === 'S3' && rules.spadeThreeBeatsJoker && rules.jokers > 0 ? 3 : 0) +
    ((size.get(c.rank) ?? 1) - 1) * 6;
  const order = [...hand].sort((a, b) => worth(a) - worth(b) || a.id.localeCompare(b.id));
  const out: Card[][] = [];
  for (let k = 0; k + count <= order.length && out.length < 3; k++) out.push(order.slice(k, k + count));
  return out;
}

/** The suggestion after the one that is currently selected; the first one otherwise. */
export function nextSuggestion(options: Card[][], selected: string[]): Card[] | null {
  if (!options.length) return null;
  const current = [...selected].sort().join(',');
  const at = options.findIndex((cards) => idKey(cards) === current);
  return options[(at + 1) % options.length]!;
}
