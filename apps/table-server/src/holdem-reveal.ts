/**
 * Pacing of an all-in runout. Pure functions, apart from the table object so they can be tested.
 */
import type { GameEvent, HandResult, MatchState } from '@tycoon/holdem';

/**
 * An all-in runout comes out of the engine as one step. The table already holds the finished hand
 * and shows it to the players stage by stage: hands face up, then each street, then the result.
 */
export interface Reveal {
  /** What is shown before the result: board cards on the table and the events that lead there. */
  stages: { board: number; events: GameEvent[] }[];
  /** Showdown, pots and what follows; sent with the real state after the last stage. */
  tail: GameEvent[];
  /** Index of the stage the players see right now. */
  step: number;
  /** The result of the hand before, which stays in the views until this one is shown. */
  lastHand: HandResult | null;
}

/**
 * Splits the events of a step that ran the board out with the hands face up. Null for any other step.
 */
export function planReveal(state: MatchState, events: GameEvent[], lastHand: HandResult | null): Reveal | null {
  const at = events.findIndex((e) => e.type === 'runout');
  if (at < 0 || !state.hand) return null;
  const stages: Reveal['stages'] = [];
  let cursor = at + 1;
  const dealt = events.slice(cursor).reduce((n, e) => n + (e.type === 'street' ? e.cards.length : 0), 0);
  let board = state.hand.board.length - dealt;
  stages.push({ board, events: events.slice(0, cursor) });
  while (cursor < events.length) {
    const event = events[cursor]!;
    if (event.type !== 'street') break;
    board += event.cards.length;
    stages.push({ board, events: [event] });
    cursor += 1;
  }
  return { stages, tail: events.slice(cursor), step: 0, lastHand };
}

/**
 * The table as it stood during a runout with `board` cards out: the hand is finished in `final`,
 * here its chips are back in the middle, nobody is out yet and the result is not known.
 */
export function stagedState(final: MatchState, board: number, lastHand: HandResult | null): MatchState {
  const state = structuredClone(final);
  const hand = state.hand!;
  const bustedNow = new Set((final.lastHand?.busted ?? []).map((b) => b.player));
  state.phase = 'betting';
  state.standings = null;
  state.bustOrder = state.bustOrder.filter((id) => !bustedNow.has(id));
  state.lastHand = lastHand;
  state.seats.forEach((seat, i) => {
    const hs = hand.seats[i];
    if (!hs) return;
    seat.stack = hs.startStack - hs.total - (i === state.bbSeat ? hand.ante : 0);
    seat.out = false;
    seat.place = null;
    hs.bet = 0;
    hs.mucked = false;
  });
  hand.board = hand.board.slice(0, board);
  hand.street = board === 0 ? 'preflop' : board === 3 ? 'flop' : board === 4 ? 'turn' : 'river';
  hand.turn = null;
  hand.currentBet = 0;
  hand.runout = true;
  return state;
}
