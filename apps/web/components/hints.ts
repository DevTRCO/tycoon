import { JOKER_RANK, beats, type Card, type Pile, type Rules } from '@tycoon/engine';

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
    if (c.rank === JOKER_RANK) continue;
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
    if (card.rank !== JOKER_RANK) {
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
