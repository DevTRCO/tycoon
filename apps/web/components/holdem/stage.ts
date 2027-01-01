import {
  cardCode,
  evaluateCodes,
  seededRng,
  buildDeck,
  type ActionKind,
  type BlindLevel,
  type Card,
  type GameEvent,
  type HandRank,
  type HandResult,
  type Phase,
  type PlayerId,
  type PlayerView,
  type Street,
} from '@tycoon/holdem';
import { T } from '../motion';

/** Presentation timings of the Hold'em table in ms, built on the shared motion constants. */
export const HT = {
  /** A blind going in. */
  blind: Math.round(T.hold / 3),
  /** Hole cards: flight of one card and the delay between two. */
  deal: T.fly,
  dealStagger: T.stagger,
  /** A check, call, bet, raise or fold. */
  action: T.fly,
  /** Bets sliding into the pot. */
  collect: T.sweep,
  /** One community card turning over, and the delay between the three of the flop. */
  reveal: T.fly,
  revealStagger: T.stagger * 3,
  /** Extra pause after each street while the hands lie face up. */
  runout: T.beat,
  /** A hand shown at the showdown. */
  show: T.hold,
  /** A pot pushed to its winner. */
  award: T.beat,
  /** The finished hand stays on the table this long. */
  rest: T.beat + T.hold,
  bust: T.beat,
  matchEnd: T.roundEnd,
} as const;

export type LastKind = ActionKind | 'small' | 'big' | 'ante';

export interface DSeat {
  id: PlayerId;
  seat: number;
  stack: number;
  bet: number;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  out: boolean;
  place: number | null;
  /** Cards this client knows: your own, or anybody's once shown. */
  hole: Card[] | null;
  /** Hole cards lying in front of the seat (face down unless `hole` is set). */
  cards: number;
  shown: boolean;
  mucked: boolean;
  last: { kind: LastKind; amount: number; allIn: boolean } | null;
  /** Chips won in the hand on screen. */
  won: number;
}

/** A pot on its way to a winner. */
export interface Award {
  key: string;
  player: PlayerId;
  amount: number;
}

/** What the centre of the table announces. */
export type Spot =
  | { kind: 'win'; players: PlayerId[]; amount: number; hand: string | null }
  | { kind: 'bust'; player: PlayerId; place: number }
  | { kind: 'level'; blinds: BlindLevel }
  | { kind: 'runout' };

/** What the table shows. It trails the live view by the animations still to play. */
export interface Display {
  phase: Phase;
  handNo: number;
  level: number;
  blinds: BlindLevel;
  button: number;
  sbSeat: number | null;
  bbSeat: number | null;
  street: Street | null;
  board: Card[];
  /** Chips already pulled into the middle; the bets of the running street lie in front of the seats. */
  pot: number;
  seats: DSeat[];
  turn: PlayerId | null;
  runout: boolean;
  /** Bets are sliding into the pot right now. */
  collecting: boolean;
  /** Ids of the cards that make the winning hand; empty while nothing is highlighted. */
  winCards: string[];
  awards: Award[];
  spot: (Spot & { key: number }) | null;
  /** Win chance per player while hands lie face up before the river. */
  equity: Record<PlayerId, number> | null;
  /** Counts hands dealt on screen, so the deal animation restarts. */
  dealKey: number;
}

let spotKey = 0;
const spot = (value: Spot): Display['spot'] => ({ ...value, key: ++spotKey });

/** The cards of the winning hands of the first pot, and who gets announced. */
function resultExtras(result: HandResult): Pick<Display, 'winCards' | 'spot'> {
  const main = result.pots[0];
  if (!main) return { winCards: [], spot: null };
  const winners = main.winners.map((w) => w.player);
  const hands = result.shown.filter((s) => winners.includes(s.player));
  const ids = new Set<string>();
  for (const h of hands) for (const c of h.hand?.cards ?? []) ids.add(c.id);
  return {
    winCards: [...ids],
    spot: spot({ kind: 'win', players: winners, amount: main.winners[0]?.amount ?? main.amount, hand: hands[0]?.hand?.name ?? null }),
  };
}

/** The table exactly as a view describes it. */
export function fromView(view: PlayerView, prev: Display | null): Display {
  const seats: DSeat[] = view.seats.map((s) => ({
    id: s.id,
    seat: s.seat,
    stack: s.stack,
    bet: s.bet,
    inHand: s.inHand,
    folded: s.folded,
    allIn: s.allIn,
    out: s.out,
    place: s.place,
    hole: s.hole && s.hole.length ? s.hole : null,
    cards: s.inHand && !s.folded && !s.mucked ? 2 : 0,
    shown: s.shown,
    mucked: s.mucked,
    last: s.last ? { kind: s.last, amount: s.bet, allIn: s.allIn } : null,
    won: 0,
  }));
  const ended = view.phase === 'handEnd' || view.phase === 'matchEnd';
  const result = ended ? view.lastHand : null;
  if (result) {
    for (const pot of result.pots) for (const w of pot.winners) {
      const seat = seats.find((s) => s.id === w.player);
      if (seat) seat.won += w.amount;
    }
  }
  const sameHand = !!prev && prev.handNo === view.handNo;
  const extras = result ? (sameHand && prev!.spot?.kind === 'win' ? { winCards: prev!.winCards, spot: prev!.spot } : resultExtras(result)) : { winCards: [], spot: null };
  const faceUp = view.runout && view.phase === 'betting';
  return {
    phase: view.phase,
    handNo: view.handNo,
    level: view.level,
    blinds: view.blinds,
    button: view.button,
    sbSeat: view.sbSeat,
    bbSeat: view.bbSeat,
    street: view.street,
    board: view.board,
    pot: Math.max(0, view.pot - seats.reduce((sum, s) => sum + s.bet, 0)),
    seats,
    turn: view.turn,
    runout: view.runout,
    collecting: false,
    ...extras,
    awards: sameHand ? prev!.awards : [],
    equity: faceUp ? equityOf(seats, view.board) : null,
    dealKey: prev ? prev.dealKey : 0,
  };
}

const patch = (d: Display, id: PlayerId, change: (s: DSeat) => DSeat): DSeat[] => d.seats.map((s) => (s.id === id ? change(s) : s));

/** One event applied to the table on screen. `view` is the state the server sent along with the event. */
export function reduce(d: Display, event: GameEvent, view: PlayerView): Display {
  switch (event.type) {
    case 'handStarted':
      return {
        ...d,
        phase: 'betting',
        handNo: event.handNo,
        level: event.level,
        blinds: event.blinds,
        button: event.button,
        sbSeat: event.sbSeat,
        bbSeat: event.bbSeat,
        street: 'preflop',
        board: [],
        pot: 0,
        turn: null,
        runout: false,
        collecting: false,
        winCards: [],
        awards: [],
        spot: d.spot?.kind === 'level' ? d.spot : null,
        equity: null,
        seats: d.seats.map((s) => ({
          ...s,
          bet: 0,
          inHand: event.players.includes(s.id),
          folded: false,
          allIn: false,
          hole: null,
          cards: 0,
          shown: false,
          mucked: false,
          last: null,
          won: 0,
        })),
      };
    case 'levelUp':
      return { ...d, level: event.level, blinds: event.blinds, spot: spot({ kind: 'level', blinds: event.blinds }) };
    case 'blindPosted':
      return {
        ...d,
        pot: event.kind === 'ante' ? d.pot + event.amount : d.pot,
        seats: patch(d, event.player, (s) => ({
          ...s,
          stack: s.stack - event.amount,
          bet: event.kind === 'ante' ? s.bet : s.bet + event.amount,
          allIn: event.allIn,
          last: { kind: event.kind, amount: event.amount, allIn: event.allIn },
        })),
      };
    case 'holeDealt': {
      const mine = view.handNo === d.handNo && view.hole.length ? view.hole : null;
      return {
        ...d,
        dealKey: d.dealKey + 1,
        seats: d.seats.map((s) => (event.players.includes(s.id) ? { ...s, cards: 2, hole: s.id === view.you ? mine : null } : s)),
      };
    }
    case 'action':
      return {
        ...d,
        turn: null,
        seats: patch(d, event.player, (s) => ({
          ...s,
          stack: s.stack - event.amount,
          bet: event.action === 'fold' ? s.bet : event.to,
          folded: s.folded || event.action === 'fold',
          cards: event.action === 'fold' ? 0 : s.cards,
          allIn: event.allIn,
          last: { kind: event.action, amount: event.to, allIn: event.allIn },
        })),
      };
    case 'uncalledReturned':
      return {
        ...d,
        seats: patch(d, event.player, (s) => ({ ...s, stack: s.stack + event.amount, bet: Math.max(0, s.bet - event.amount), allIn: false })),
      };
    case 'street': {
      const next = collected(d);
      const seats = next.seats.map((s) => ({ ...s, last: s.folded || s.allIn ? s.last : null }));
      return { ...next, street: event.street, board: event.board, seats, turn: null, equity: next.runout ? equityOf(seats, event.board) : null };
    }
    case 'runout': {
      const next = collected(d);
      const seats = next.seats.map((s) => {
        const hand = event.hands.find((h) => h.player === s.id);
        return hand ? { ...s, hole: hand.cards, shown: true, cards: 2 } : s;
      });
      return { ...next, runout: true, turn: null, seats, equity: equityOf(seats, next.board), spot: spot({ kind: 'runout' }) };
    }
    case 'shown': {
      const next = collected(d);
      return { ...next, turn: null, equity: null, seats: patch(next, event.player, (s) => ({ ...s, hole: event.cards, shown: true, cards: 2 })) };
    }
    case 'mucked': {
      const next = collected(d);
      return { ...next, seats: patch(next, event.player, (s) => ({ ...s, mucked: true, cards: 0, hole: s.id === view.you ? s.hole : null })) };
    }
    case 'potAwarded': {
      const next = collected(d);
      const winners = event.winners.map((w) => w.player);
      const ids = new Set<string>();
      let hand: string | null = null;
      const result = view.lastHand && view.lastHand.handNo === d.handNo ? view.lastHand : null;
      for (const shown of result?.shown ?? []) {
        if (!winners.includes(shown.player) || !shown.hand) continue;
        hand ??= shown.hand.name;
        for (const c of shown.hand.cards) ids.add(c.id);
      }
      return {
        ...next,
        pot: Math.max(0, next.pot - event.amount),
        equity: null,
        winCards: [...ids],
        awards: [...next.awards, ...event.winners.map((w) => ({ key: `${d.handNo}-${event.index}-${w.player}`, player: w.player, amount: w.amount }))],
        spot: spot({ kind: 'win', players: winners, amount: event.winners[0]?.amount ?? event.amount, hand }),
        seats: next.seats.map((s) => {
          const win = event.winners.find((w) => w.player === s.id);
          return win ? { ...s, stack: s.stack + win.amount, won: s.won + win.amount } : s;
        }),
      };
    }
    case 'handEnded':
      return { ...d, phase: 'handEnd', turn: null };
    case 'busted':
      return { ...d, spot: spot({ kind: 'bust', player: event.player, place: event.place }), seats: patch(d, event.player, (s) => ({ ...s, out: true, place: event.place })) };
    case 'matchEnded':
      return { ...d, phase: 'matchEnd' };
  }
}

/** True when chips still lie in front of seats and the next event needs them in the pot first. */
export function needsCollect(d: Display, event: GameEvent): boolean {
  if (!['street', 'runout', 'shown', 'mucked', 'potAwarded'].includes(event.type)) return false;
  return d.seats.some((s) => s.bet > 0);
}

function collected(d: Display): Display {
  const bets = d.seats.reduce((sum, s) => sum + s.bet, 0);
  if (!bets && !d.collecting) return d;
  return { ...d, collecting: false, pot: d.pot + bets, seats: d.seats.map((s) => (s.bet ? { ...s, bet: 0 } : s)) };
}

/** How long the table rests after an event before the next one plays. */
export function delayOf(event: GameEvent, d: Display): number {
  switch (event.type) {
    case 'handStarted':
      return HT.blind;
    case 'levelUp':
      return HT.show;
    case 'blindPosted':
      return HT.blind;
    case 'holeDealt':
      return HT.deal + (event.players.length + 7) * HT.dealStagger;
    case 'action':
      return HT.action;
    case 'uncalledReturned':
      return HT.blind;
    case 'street':
      return HT.reveal + (event.cards.length - 1) * HT.revealStagger + (d.runout ? HT.runout : HT.blind);
    case 'runout':
      return HT.runout;
    case 'shown':
      return HT.show;
    case 'mucked':
      return HT.blind;
    case 'potAwarded':
      return HT.award;
    case 'handEnded':
      return 0;
    case 'busted':
      return HT.bust;
    case 'matchEnded':
      return HT.matchEnd;
  }
}

/**
 * Win chance of every hand lying face up, in percent. Exact when at most two cards are still to come,
 * otherwise sampled. Ties count as shares. Null unless at least two hands are known.
 */
export function equityOf(seats: readonly DSeat[], board: readonly Card[]): Record<PlayerId, number> | null {
  const hands = seats.filter((s) => s.shown && !s.folded && s.hole && s.hole.length === 2);
  if (hands.length < 2 || board.length >= 5) return null;
  const used = new Set<number>();
  const boardCodes = board.map(cardCode);
  boardCodes.forEach((c) => used.add(c));
  const holes = hands.map((s) => s.hole!.map(cardCode));
  holes.forEach((h) => h.forEach((c) => used.add(c)));
  const rest = buildDeck().map(cardCode).filter((c) => !used.has(c));
  const need = 5 - board.length;
  const share = hands.map(() => 0);
  const seven = new Int32Array(7);
  let runs = 0;
  const score = (extra: number[]) => {
    const full = [...boardCodes, ...extra];
    let best = -1;
    let ties = 0;
    const values = holes.map((h) => {
      seven[0] = h[0]!;
      seven[1] = h[1]!;
      for (let i = 0; i < 5; i++) seven[i + 2] = full[i]!;
      const v = evaluateCodes(seven, 7);
      if (v > best) {
        best = v;
        ties = 1;
      } else if (v === best) ties++;
      return v;
    });
    values.forEach((v, i) => {
      if (v === best) share[i]! += 1 / ties;
    });
    runs++;
  };
  if (need <= 2) {
    for (let a = 0; a < rest.length; a++) {
      if (need === 1) score([rest[a]!]);
      else for (let b = a + 1; b < rest.length; b++) score([rest[a]!, rest[b]!]);
    }
  } else {
    // Seeded by the cards, so the numbers do not flicker between renders.
    const rng = seededRng(holes.flat().reduce((sum, c, i) => sum + c * (i + 7), boardCodes.length * 131));
    for (let n = 0; n < 1500; n++) {
      const pick: number[] = [];
      while (pick.length < need) {
        const c = rest[Math.floor(rng() * rest.length)]!;
        if (!pick.includes(c)) pick.push(c);
      }
      score(pick);
    }
  }
  const out: Record<PlayerId, number> = {};
  hands.forEach((s, i) => (out[s.id] = Math.round((share[i]! / runs) * 100)));
  return out;
}

/** One line of the hand history. */
export type LogLine =
  | { kind: 'blind'; by: PlayerId; what: 'small' | 'big' | 'ante'; amount: number }
  | { kind: 'action'; by: PlayerId; action: ActionKind; to: number; allIn: boolean }
  | { kind: 'back'; by: PlayerId; amount: number }
  | { kind: 'street'; street: 'flop' | 'turn' | 'river'; board: Card[] }
  | { kind: 'shown'; by: PlayerId; cards: Card[]; hand: HandRank | null }
  | { kind: 'mucked'; by: PlayerId }
  | { kind: 'won'; by: PlayerId; amount: number; pot: number }
  | { kind: 'bust'; by: PlayerId; place: number };

export interface LogHand {
  handNo: number;
  blinds: BlindLevel;
  lines: LogLine[];
}

const MAX_LOG_HANDS = 20;

/** Appends what an event means for the hand history. Returns the same array when nothing changed. */
export function logEvent(log: LogHand[], event: GameEvent): LogHand[] {
  if (event.type === 'handStarted') return [...log.slice(-(MAX_LOG_HANDS - 1)), { handNo: event.handNo, blinds: event.blinds, lines: [] }];
  const hand = log[log.length - 1];
  if (!hand) return log;
  let line: LogLine | null = null;
  switch (event.type) {
    case 'blindPosted':
      line = { kind: 'blind', by: event.player, what: event.kind, amount: event.amount };
      break;
    case 'action':
      line = { kind: 'action', by: event.player, action: event.action, to: event.to, allIn: event.allIn };
      break;
    case 'uncalledReturned':
      line = { kind: 'back', by: event.player, amount: event.amount };
      break;
    case 'street':
      line = { kind: 'street', street: event.street, board: event.board };
      break;
    case 'runout':
      return [...log.slice(0, -1), { ...hand, lines: [...hand.lines, ...event.hands.map((h): LogLine => ({ kind: 'shown', by: h.player, cards: h.cards, hand: null }))] }];
    case 'shown': {
      // A hand already turned face up for a runout is listed once: its line now gets the name of the hand.
      const lines = hand.lines.filter((l) => !(l.kind === 'shown' && l.by === event.player));
      return [...log.slice(0, -1), { ...hand, lines: [...lines, { kind: 'shown', by: event.player, cards: event.cards, hand: event.hand }] }];
    }
    case 'mucked':
      line = { kind: 'mucked', by: event.player };
      break;
    case 'potAwarded':
      return [...log.slice(0, -1), { ...hand, lines: [...hand.lines, ...event.winners.map((w): LogLine => ({ kind: 'won', by: w.player, amount: w.amount, pot: event.index }))] }];
    case 'busted':
      line = { kind: 'bust', by: event.player, place: event.place };
      break;
    default:
      return log;
  }
  return [...log.slice(0, -1), { ...hand, lines: [...hand.lines, line] }];
}
