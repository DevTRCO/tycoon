import { isJoker, strength } from './cards';
import { legalPlays } from './engine';
import { JOKER_RANK, type Action, type Card, type MatchState, type PlayerId } from './types';

/**
 * Simple heuristic bot. Uses only what the player could see at the table:
 * its own hand, the pile and the other players' card counts.
 * Returns null when the player has nothing to do.
 */
export function chooseBotAction(state: MatchState, player: PlayerId): Action | null {
  const hand = state.hands[player] ?? [];

  if (state.phase === 'exchange') {
    const pending = state.pendingGives.find((g) => g.from === player);
    if (!pending) return null;
    const weakest = [...hand].sort((a, b) => a.rank - b.rank).slice(0, pending.count);
    return { type: 'give', player, cardIds: weakest.map((c) => c.id) };
  }

  if (state.phase !== 'play' || state.turn !== player) return null;
  const plays = legalPlays(state, player);
  if (plays.length === 0) return { type: 'pass', player };

  const toAction = (cards: Card[]): Action => ({
    type: 'play',
    player,
    cardIds: cards.map((c) => c.id),
  });

  const goingOut = plays.find((cards) => cards.length === hand.length);
  if (goingOut) return toAction(goingOut);

  const rev = state.revolution;
  const rankOf = (cards: Card[]) => cards.find((c) => !isJoker(c))?.rank ?? JOKER_RANK;
  const jokersIn = (cards: Card[]) => cards.filter(isJoker).length;
  // Cheapest first: no jokers, weakest rank; when leading, shed as many cards as possible.
  const cost = (cards: Card[]) =>
    jokersIn(cards) * 100 + strength(rankOf(cards), rev) * 10 - cards.length;
  const best = [...plays].sort((a, b) => cost(a) - cost(b))[0]!;

  if (state.pile) {
    const topNatural = rev ? 3 : 15;
    const premium = jokersIn(best) > 0 || rankOf(best) === topNatural;
    const opponentClose = state.players.some(
      (p) => p !== player && (state.hands[p]?.length ?? 0) > 0 && state.hands[p]!.length <= 2,
    );
    // Hold strong cards back while there is no pressure.
    if (premium && hand.length > 5 && !opponentClose) return { type: 'pass', player };
  }
  return toAction(best);
}
