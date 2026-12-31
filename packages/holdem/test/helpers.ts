import { expect } from 'vitest';
import {
  applyAction,
  buildDeck,
  cards,
  createMatch,
  legalActions,
  seededRng,
  startHand,
  type Action,
  type BlindLevel,
  type Card,
  type GameEvent,
  type MatchState,
  type Settings,
} from '../src/index';

export const LEVEL: BlindLevel = { small: 10, big: 20 };

export interface TableOptions {
  /** Stack per seat; ids are a, b, c ... in seat order. */
  stacks: number[];
  /** Seat index of the button in the first hand. */
  button?: number;
  settings?: Partial<Settings>;
  seed?: number;
}

export const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

/** A match in phase 'waiting' with the given stacks and the button where the first hand needs it. */
export function seat(options: TableOptions): MatchState {
  const ids = IDS.slice(0, options.stacks.length);
  const state = createMatch({ levels: [LEVEL], ...options.settings }, ids, seededRng(options.seed ?? 1));
  options.stacks.forEach((stack, i) => (state.seats[i]!.stack = stack));
  state.button = options.button ?? 0;
  return state;
}

export class Table {
  state: MatchState;
  /** Events of the last step. */
  events: GameEvent[] = [];
  /** Events of the current hand. */
  log: GameEvent[] = [];
  private readonly rng;

  constructor(options: TableOptions) {
    this.state = seat(options);
    this.rng = seededRng((options.seed ?? 1) + 99);
  }

  /** Deals the next hand. With `holes` and `board` the deal is fixed: "SA SK" per player id, and the five board cards. */
  deal(holes?: Record<string, string>, board?: string): this {
    const res = startHand(this.state, this.rng);
    if (!res.ok) throw new Error(`startHand: ${res.error}`);
    this.state = res.state;
    this.events = res.events;
    this.log = [...res.events];
    if (holes || board) this.rig(holes ?? {}, board ?? '');
    return this;
  }

  rig(holes: Record<string, string>, board: string): void {
    const hand = this.state.hand!;
    const fixed = new Map<number, Card[]>();
    for (const [id, text] of Object.entries(holes)) {
      fixed.set(this.state.seats.findIndex((s) => s.id === id), cards(text));
    }
    const boardCards = cards(board);
    const taken = new Set([...boardCards, ...[...fixed.values()].flat()].map((c) => c.id));
    const free = buildDeck().filter((c) => !taken.has(c.id));
    hand.seats.forEach((hs, i) => {
      if (!hs) return;
      hs.hole = fixed.get(i) ?? [free.pop()!, free.pop()!];
    });
    // Popped from the end: burn, flop, burn, turn, burn, river.
    const order: Card[] = [];
    const next = [...boardCards];
    const take = () => next.shift() ?? free.pop()!;
    order.push(free.pop()!, take(), take(), take(), free.pop()!, take(), free.pop()!, take());
    hand.deck = [...free, ...order.reverse()];
  }

  act(player: string, action: Action | Action['type'], amount?: number): this {
    const a = (typeof action === 'string' ? (amount === undefined ? { type: action } : { type: action, amount }) : action) as Action;
    const res = applyAction(this.state, player, a);
    if (!res.ok) throw new Error(`${player} ${a.type}: ${res.error}`);
    this.state = res.state;
    this.events = res.events;
    this.log.push(...res.events);
    return this;
  }

  /** The error code of an action that must be refused. */
  refuse(player: string, action: Action['type'], amount?: number): string {
    const a = (amount === undefined ? { type: action } : { type: action, amount }) as Action;
    const res = applyAction(this.state, player, a);
    expect(res.ok).toBe(false);
    return res.ok ? '' : res.error;
  }

  get turn(): string | null {
    const t = this.state.hand?.turn;
    return t === null || t === undefined ? null : this.state.seats[t]!.id;
  }

  legal(player: string) {
    const l = legalActions(this.state, player);
    if (!l) throw new Error(`${player} is not on turn`);
    return l;
  }

  stack(player: string): number {
    return this.state.seats.find((s) => s.id === player)!.stack;
  }

  stacks(): number[] {
    return this.state.seats.map((s) => s.stack);
  }

  of<T extends GameEvent['type']>(type: T): Extract<GameEvent, { type: T }>[] {
    return this.log.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
  }

  /** Everybody checks or calls until the hand is over or somebody has to decide about a bet. */
  checkDown(): this {
    while (this.state.phase === 'betting') {
      const p = this.turn!;
      this.act(p, this.legal(p).canCheck ? 'check' : 'call');
    }
    return this;
  }

  /**
   * Plays one hand in which `loser` goes all-in and `winner` calls and wins; everybody else folds.
   * The winner must cover the loser.
   */
  bust(loser: string, winner: string): this {
    this.deal({ [winner]: 'SA HA', [loser]: 'D7 C2' }, 'SK H9 D4 C8 S3');
    while (this.state.phase === 'betting') {
      const p = this.turn!;
      const l = this.legal(p);
      if (p === loser) this.act(p, l.canAllIn ? 'allIn' : l.canCheck ? 'check' : 'call');
      else if (p === winner) this.act(p, l.canCheck ? 'check' : 'call');
      else this.act(p, 'fold');
    }
    return this;
  }
}
