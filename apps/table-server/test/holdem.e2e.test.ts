/**
 * End-to-end checks of the Texas Hold'em tables against a running table server.
 * Run with: E2E_SERVER=ws://localhost:8787 E2E_SECRET=<TICKET_SECRET> npx vitest run apps/table-server
 * The server must run without WEB_ORIGIN (nothing is recorded) for these tests.
 *
 * The settle call has its own optional test: start a second server with
 * `--var WEB_ORIGIN:http://localhost:8799` and pass it as E2E_SETTLE_SERVER (the port as E2E_SETTLE_PORT).
 */
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  cleanHoldemSettleCall,
  signToken,
  verifyToken,
  type HoldemClientMessage,
  type HoldemServerMessage,
  type HoldemSettleCall,
} from '@tycoon/protocol';

const SERVER = process.env.E2E_SERVER;
const SETTLE_SERVER = process.env.E2E_SETTLE_SERVER;
const SETTLE_PORT = Number(process.env.E2E_SETTLE_PORT ?? 8799);
const SECRET = process.env.E2E_SECRET ?? 'local-dev-secret-do-not-use-online';

type Lobby = Extract<HoldemServerMessage, { type: 'lobby' }>;
type State = Extract<HoldemServerMessage, { type: 'state' }>;

async function ticket(pid: string, table: string, secret = SECRET, ttl = 60) {
  return signToken({ pid, name: pid, table, exp: Math.floor(Date.now() / 1000) + ttl }, secret, 'ticket');
}

class Client {
  messages: HoldemServerMessage[] = [];
  closeCode: number | null = null;
  private waiters: (() => void)[] = [];
  private constructor(
    readonly pid: string,
    readonly ws: WebSocket,
  ) {
    ws.onmessage = (e) => {
      this.messages.push(JSON.parse(String(e.data)) as HoldemServerMessage);
      this.waiters.splice(0).forEach((w) => w());
    };
    ws.onclose = (e) => {
      this.closeCode = e.code;
      this.waiters.splice(0).forEach((w) => w());
    };
  }
  static async join(pid: string, table: string, query = '', token?: string, server = SERVER) {
    const t = token ?? (await ticket(pid, table));
    return new Client(pid, new WebSocket(`${server}/holdem/${table}?ticket=${t}${query}`));
  }
  send(message: HoldemClientMessage) {
    this.ws.send(JSON.stringify(message));
  }
  get last() {
    return this.messages[this.messages.length - 1];
  }
  async until<T>(pick: (c: Client) => T | undefined | null | false, ms = 8000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const value = pick(this);
      if (value) return value;
      if (Date.now() > end) throw new Error(`Timed out; last message: ${JSON.stringify(this.last)?.slice(0, 400)}`);
      // A server that restarts drops the connection; waiting on would only hide that.
      if (this.closeCode !== null) throw new Error(`Connection closed (${this.closeCode}); last message: ${JSON.stringify(this.last)?.slice(0, 400)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 200);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
  /** The latest table message; emotes and errors in between do not count. */
  private get table() {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (m.type === 'lobby' || m.type === 'state') return m;
      if (m.type !== 'emote') return null;
    }
    return null;
  }
  lobby = () => (this.table?.type === 'lobby' ? (this.table as Lobby) : null);
  state = () => (this.table?.type === 'state' ? (this.table as State) : null);
  states = () => this.messages.filter((m): m is State => m.type === 'state');
  events = () => this.states().flatMap((s) => s.events);
}

const table = () => `H${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

/** Acts once per new state when it is this client's turn. */
function autoplay(c: Client, choose: (s: State) => HoldemClientMessage | null) {
  let handled = 0;
  return () => {
    if (c.messages.length === handled) return;
    handled = c.messages.length;
    const s = c.state();
    if (!s || !s.view.legal) return;
    const message = choose(s);
    if (message) c.send(message);
  };
}

/** Everything in, every time. */
const shove = (s: State): HoldemClientMessage => {
  const legal = s.view.legal!;
  return { type: 'action', action: legal.canAllIn ? 'allIn' : legal.canCall ? 'call' : 'check' };
};
const checkOrFold = (s: State): HoldemClientMessage => ({ type: 'action', action: s.view.legal!.canCheck ? 'check' : 'fold' });

/** Two people in a private room, started by the host. */
async function headsUp(a: string, b: string, query = '&mode=friends&seats=2') {
  const id = table();
  const alice = await Client.join(a, id, query);
  await alice.until((c) => c.lobby());
  const bob = await Client.join(b, id);
  await bob.until((c) => c.lobby());
  alice.send({ type: 'start' });
  await alice.until((c) => c.state());
  await bob.until((c) => c.state());
  return { id, alice, bob };
}

describe.skipIf(!SERVER)("hold'em table server", () => {
  it('rejects missing, forged, expired and wrong-table tickets', async () => {
    const id = table();
    const cases = [
      'garbage',
      await ticket('mallory-1', id, 'some-other-secret-that-is-long'),
      await ticket('mallory-2', id, SECRET, -10),
      await ticket('mallory-3', 'OTHERTABLE'),
      await signToken({ pid: 'mallory-4', name: 'm', table: id, exp: Math.floor(Date.now() / 1000) + 60 }, SECRET, 'match'),
    ];
    for (const token of cases) {
      const c = await Client.join('x', id, '', token);
      await c.until((x) => x.closeCode !== null);
      expect(c.messages[0]).toEqual({ type: 'rejected', reason: 'badTicket' });
      expect(c.closeCode).toBe(4002);
    }
  });

  it('opens a friends room with the settings of its host, seats computer players by hand and keeps strangers out', async () => {
    const id = table();
    const alice = await Client.join('h-alice-01', id, '&mode=friends&seats=3&stack=3000&hands=5&turn=40&ante=1');
    const first = await alice.until((c) => c.lobby());
    expect(first).toMatchObject({ game: 'holdem', mode: 'friends', visibility: 'private', hostId: 'h-alice-01', deadline: null });
    expect(first.settings).toMatchObject({ seats: 3, startingStack: 3000, handsPerLevel: 5, turnSeconds: 40, bigBlindAnte: true });
    expect(first.settings.blinds[0]).toEqual({ small: 10, big: 20 });

    // Settings of the first player win; a later joiner cannot change them.
    const bob = await Client.join('h-bob-0001', id, '&mode=solo&seats=8&stack=1000');
    expect((await bob.until((c) => c.lobby())).settings).toMatchObject({ seats: 3, startingStack: 3000 });

    for (const type of ['start', 'addBot', 'removeBot'] as const) {
      bob.send({ type });
      await bob.until((c) => c.last?.type === 'error');
      expect(bob.messages.pop()).toEqual({ type: 'error', code: 'notHost' });
    }
    alice.send({ type: 'addBot' });
    const withBot = await bob.until((c) => (c.lobby()?.seats.length === 3 ? c.lobby() : null));
    expect(withBot.seats.map((s) => [s.id, s.bot])).toEqual([['h-alice-01', false], ['h-bob-0001', false], ['bot-1', true]]);
    // The room is full: no fourth seat.
    alice.send({ type: 'addBot' });
    await alice.until((c) => c.last?.type === 'error');
    expect(alice.messages.pop()).toEqual({ type: 'error', code: 'wrongPhase' });
    // A person takes the seat of a computer player.
    const carol = await Client.join('h-carol-01', id);
    expect((await carol.until((c) => c.lobby())).seats.map((s) => s.id)).toEqual(['h-alice-01', 'h-bob-0001', 'h-carol-01']);
    const dave = await Client.join('h-dave-001', id);
    await dave.until((c) => c.closeCode !== null);
    expect(dave.messages[0]).toEqual({ type: 'rejected', reason: 'full' });

    carol.ws.close();
    await alice.until((c) => c.lobby()?.seats.length === 2);
    alice.send({ type: 'addBot' });
    await alice.until((c) => c.lobby()?.seats.length === 3);
    alice.send({ type: 'removeBot' });
    await alice.until((c) => c.lobby()?.seats.length === 2);

    alice.send({ type: 'start' });
    const a = await alice.until((c) => c.state());
    const b = await bob.until((c) => c.state());
    expect(a.seats.map((s) => s.id).sort()).toEqual(['h-alice-01', 'h-bob-0001']);
    expect(a.view.settings).toMatchObject({ startingStack: 3000, handsPerLevel: 5, bigBlindAnte: true });
    // Heads-up: the button posts the small blind and acts first; the big blind posts the ante on top.
    expect(a.view.sbSeat).toBe(a.view.button);
    expect(a.view.turn).toBe(a.view.seats[a.view.button]!.id);
    expect(a.view.pot).toBe(50);
    expect(a.events.map((e) => e.type)).toEqual(['handStarted', 'blindPosted', 'blindPosted', 'blindPosted', 'holeDealt']);

    // A stranger cannot join a running match.
    const eve = await Client.join('h-eve-0001', id);
    await eve.until((c) => c.closeCode !== null);
    expect(eve.messages[0]).toEqual({ type: 'rejected', reason: 'inProgress' });

    // Acting for somebody else is impossible: the player comes from the ticket.
    const [onTurn, waiting] = a.view.turn === 'h-alice-01' ? [alice, bob] : [bob, alice];
    waiting.send({ type: 'action', action: 'fold' });
    await waiting.until((c) => c.last?.type === 'error');
    expect(waiting.messages.pop()).toEqual({ type: 'error', code: 'notYourTurn' });
    // The engine decides what is legal; a broken message never reaches it.
    onTurn.send({ type: 'action', action: 'raise', amount: 21 });
    await onTurn.until((c) => c.last?.type === 'error');
    expect(onTurn.messages.pop()).toEqual({ type: 'error', code: 'raiseTooSmall' });
    onTurn.send({ type: 'action', action: 'raise' } as never);
    await onTurn.until((c) => c.last?.type === 'error');
    expect(onTurn.messages.pop()).toEqual({ type: 'error', code: 'badMessage' });
    expect(b.view.you).toBe('h-bob-0001');
    for (const c of [alice, bob]) c.ws.close();
  });

  it('sends hole cards to their owner only, restores the exact view on reconnect and paces an all-in runout', async () => {
    let { id, alice, bob } = await headsUp('h-alice-02', 'h-bob-0002');
    const a = alice.state()!;
    const b = bob.state()!;
    expect(a.view.hole).toHaveLength(2);
    expect(b.view.hole).toHaveLength(2);
    const seatOf = (s: State, pid: string) => s.view.seats.find((x) => x.id === pid)!;
    expect(seatOf(a, 'h-alice-02').hole).toEqual(a.view.hole);
    expect(seatOf(a, 'h-bob-0002').hole).toBeNull();
    expect(seatOf(b, 'h-alice-02').hole).toBeNull();
    // Nothing Bob received names one of Alice's cards, and the other way round.
    for (const card of a.view.hole) expect(JSON.stringify(bob.messages)).not.toContain(`"id":"${card.id}"`);
    for (const card of b.view.hole) expect(JSON.stringify(alice.messages)).not.toContain(`"id":"${card.id}"`);
    expect(JSON.stringify(a)).not.toContain('"deck"');
    expect(a.deadline).toBeGreaterThan(Date.now() + 15_000);

    // Bob drops out and comes back with a new connection: same seat, same cards, same clock.
    bob.ws.close();
    await alice.until((c) => c.state()?.seats.find((s) => s.id === 'h-bob-0002')?.connected === false);
    bob = await Client.join('h-bob-0002', id);
    const back = await bob.until((c) => c.state());
    expect(back.view).toEqual(b.view);
    expect(back.events).toEqual([]);
    expect(back.seats.find((s) => s.id === 'h-bob-0002')).toMatchObject({ connected: true, away: false });
    if (b.view.turn === 'h-bob-0002') expect(back.deadline).toBe(b.deadline);

    // Both go all-in: the hands are turned over, then the board comes street by street.
    const stepA = autoplay(alice, shove);
    const stepB = autoplay(bob, shove);
    const end = await alice.until((c) => {
      stepA();
      stepB();
      const s = c.state();
      return s?.view.phase === 'matchEnd' ? s : null;
    }, 120_000);
    const firstHand = alice.states().filter((s) => s.view.handNo === 1);
    const staged = firstHand.filter((s) => s.view.runout && s.view.phase === 'betting');
    expect(staged.map((s) => s.view.board.length)).toEqual([0, 3, 4, 5]);
    expect(staged.map((s) => s.events.at(-1)!.type)).toEqual(['runout', 'street', 'street', 'street']);
    for (const s of staged) {
      // Cards up, chips in the middle, no result yet and no timer shown.
      expect(s.view.seats.every((x) => x.hole?.length === 2 && x.stack === 0)).toBe(true);
      expect(s.view.pot).toBe(3000);
      expect(s.view.lastHand).toBeNull();
      expect(s.standings).toBeNull();
      expect(s.deadline).toBeNull();
      expect(JSON.stringify(s)).not.toContain('handEnded');
    }
    // The river is the last stage; the showdown follows as the next message.
    const result = firstHand.find((s) => s.events.some((e) => e.type === 'handEnded'))!;
    expect(result.events.map((e) => e.type).slice(0, 2)).toEqual(['shown', 'shown']);
    expect(result.view.lastHand!.board).toHaveLength(5);
    const times = firstHand.filter((s) => s.view.runout).map((s) => alice.messages.indexOf(s));
    expect(times).toEqual([...times].sort((x, y) => x - y));

    // One player holds all chips: the match is over and settled, places by bust order.
    expect(end.standings).toHaveLength(2);
    expect(end.view.standings).toEqual(end.standings);
    const winner = end.view.seats.find((s) => s.id === end.standings![0])!;
    expect(winner).toMatchObject({ stack: 3000, place: 1, out: false });
    expect(end.view.seats.find((s) => s.id === end.standings![1])).toMatchObject({ stack: 0, place: 2, out: true });
    expect(end.rating ?? null).toBeNull();

    alice.send({ type: 'rematch' });
    const lobby = await bob.until((c) => c.lobby());
    expect(lobby.seats.map((s) => s.id).sort()).toEqual(['h-alice-02', 'h-bob-0002']);
    for (const c of [alice, bob]) c.ws.close();
  }, 140_000);

  it('folds for a player who runs out of time and plays quickly for them until they sit in again', async () => {
    const { alice, bob } = await headsUp('h-alice-03', 'h-bob-0003', '&mode=friends&seats=2&turn=15');
    const start = alice.state()!;
    const [idle, other] = start.view.turn === 'h-alice-03' ? [alice, bob] : [bob, alice];
    expect(start.deadline! - Date.now()).toBeGreaterThan(10_000);
    expect(start.deadline! - Date.now()).toBeLessThan(15_500);

    // The small blind would have to call: the timeout folds.
    const folded = await other.until((c) => c.states().find((s) => s.events.some((e) => e.type === 'action' && e.player === idle.pid)), 20_000);
    expect(Date.now()).toBeGreaterThan(start.deadline! - 500);
    expect(folded.events.find((e) => e.type === 'action')).toMatchObject({ player: idle.pid, action: 'fold' });
    expect(folded.seats.find((s) => s.id === idle.pid)).toMatchObject({ away: true, connected: true });
    expect(folded.view.phase).toBe('handEnd');
    expect(folded.view.lastHand!.shown).toEqual([]);
    expect(folded.view.lastHand!.net).toEqual({ [idle.pid]: -10, [other.pid]: 10 });
    // The next hand is dealt on its own after a short pause.
    expect(folded.deadline).not.toBeNull();

    // Next hand the idle player is the big blind: the other limps, the server checks for the idle one at once.
    const stepOther = autoplay(other, (s) => ({ type: 'action', action: s.view.legal!.canCall ? 'call' : 'check' }));
    const before = Date.now();
    const checked = await other.until((c) => {
      stepOther();
      return c.states().find((s) => s.view.handNo === 2 && s.events.some((e) => e.type === 'action' && e.player === idle.pid && e.action === 'check'));
    }, 12_000);
    expect(checked.view.street).toBe('flop');
    expect(Date.now() - before).toBeLessThan(9_000);
    // Blinds are still posted for a player who is away.
    expect(other.events().filter((e) => e.type === 'blindPosted' && e.player === idle.pid)).toHaveLength(2);

    idle.send({ type: 'sitIn' });
    await other.until((c) => c.state()?.seats.find((s) => s.id === idle.pid)?.away === false);
    other.send({ type: 'sitOut' });
    await idle.until((c) => c.state()?.seats.find((s) => s.id === other.pid)?.away === true);
    for (const c of [alice, bob]) c.ws.close();
  }, 60_000);

  it('does not let a player who keeps sending messages hold back their own timeout', async () => {
    const { alice, bob } = await headsUp('h-alice-09', 'h-bob-0009', '&mode=friends&seats=2&turn=15');
    const start = alice.state()!;
    const [idle, other] = start.view.turn === 'h-alice-09' ? [alice, bob] : [bob, alice];
    // Each of these makes the server set its timer again.
    const flood = setInterval(() => idle.send({ type: 'sitIn' }), 20);
    try {
      const folded = await other.until(
        (c) => c.states().find((s) => s.events.some((e) => e.type === 'action' && e.player === idle.pid)),
        22_000,
      );
      expect(folded.events.find((e) => e.type === 'action')).toMatchObject({ player: idle.pid, action: 'fold' });
      expect(Date.now()).toBeLessThan(start.deadline! + 3_000);
    } finally {
      clearInterval(flood);
    }
    for (const c of [alice, bob]) c.ws.close();
  }, 40_000);

  it('blinds out a player who leaves and ranks them by bust order', async () => {
    const { id, alice, bob } = await headsUp('h-alice-04', 'h-bob-0004', '&mode=friends&seats=2&stack=1000&hands=5');
    bob.send({ type: 'leave' });
    await bob.until((c) => c.closeCode !== null);
    const gone = await alice.until((c) => (c.state()?.seats.find((s) => s.id === 'h-bob-0004')?.connected === false ? c.state() : null));
    expect(gone.seats.find((s) => s.id === 'h-bob-0004')).toMatchObject({ away: true, connected: false });

    // Alice raises every hand; the empty seat checks or folds and keeps posting blinds until they take the stack.
    const step = autoplay(alice, shove);
    const end = await alice.until((c) => {
      step();
      const s = c.state();
      return s?.view.phase === 'matchEnd' ? s : null;
    }, 400_000);
    const bobActions = alice.events().filter((e) => e.type === 'action' && e.player === 'h-bob-0004');
    expect(bobActions.length).toBeGreaterThan(3);
    expect(bobActions.every((e) => e.type === 'action' && (e.action === 'fold' || e.action === 'check'))).toBe(true);
    expect(alice.events().filter((e) => e.type === 'blindPosted' && e.player === 'h-bob-0004').length).toBeGreaterThan(5);
    expect(alice.events().some((e) => e.type === 'levelUp')).toBe(true);
    expect(end.standings).toEqual(['h-alice-04', 'h-bob-0004']);
    expect(end.view.bustOrder).toEqual(['h-bob-0004']);
    expect(end.view.seats.find((s) => s.id === 'h-alice-04')!.stack).toBe(2000);

    // The leaver lost the seat: the room after the match holds whoever is still here.
    alice.send({ type: 'rematch' });
    expect((await alice.until((c) => c.lobby())).seats.map((s) => s.id)).toEqual(['h-alice-04']);
    // Back in the room, a seat is free again.
    const back = await Client.join('h-bob-0004', id);
    expect((await back.until((c) => c.lobby())).seats).toHaveLength(2);
    for (const c of [alice, back]) c.ws.close();
  }, 420_000);

  it('starts a solo table at once against fair computer players and keeps everybody else out', async () => {
    const id = table();
    const solo = await Client.join('h-solo-001', id, '&mode=solo&seats=4');
    const first = await solo.until((c) => c.state());
    expect(solo.messages.some((m) => m.type === 'lobby')).toBe(false);
    expect(first).toMatchObject({ game: 'holdem', mode: 'solo', visibility: 'private', hostId: 'h-solo-001' });
    expect(first.seats).toHaveLength(4);
    expect(first.seats.filter((s) => s.bot)).toHaveLength(3);
    expect(first.view.seats.map((s) => s.id)).toEqual(first.seats.map((s) => s.id));
    expect(first.view.seats.every((s) => s.stack + s.bet === 1500)).toBe(true);
    // The human sees two cards: their own.
    expect(first.view.seats.filter((s) => s.hole).map((s) => s.id)).toEqual(['h-solo-001']);

    const other = await Client.join('h-solo-002', id, '&mode=solo');
    await other.until((c) => c.closeCode !== null);
    expect(other.messages[0]).toEqual({ type: 'rejected', reason: 'full' });
    const http = SERVER!.replace(/^ws/, 'http');
    expect(((await (await fetch(`${http}/holdem/quick`)).json()) as { tableId: string }).tableId).not.toBe(id);

    // The computer players act on their own, after a moment each, and hands follow each other.
    const step = autoplay(solo, checkOrFold);
    await solo.until((c) => {
      step();
      return (c.state()?.view.handNo ?? 0) >= 2 && c.events().filter((e) => e.type === 'action' && e.player.startsWith('bot-')).length > 4;
    }, 90_000);
    const botActions = solo.events().filter((e) => e.type === 'action' && e.player.startsWith('bot-'));
    expect(botActions.length).toBeGreaterThan(4);
    // No message ever carried a computer player's cards before they were shown.
    const shownIds = new Set(solo.events().flatMap((e) => (e.type === 'shown' ? [e.player] : e.type === 'runout' ? e.hands.map((h) => h.player) : [])));
    for (const s of solo.states()) {
      for (const seat of s.view.seats) {
        if (seat.hole && seat.id !== 'h-solo-001') expect(shownIds.has(seat.id)).toBe(true);
      }
    }
    solo.ws.close();

    // `bots` picks the number of computer players directly: seven make a full table of eight.
    const big = await Client.join('h-solo-003', table(), '&mode=solo&bots=7&turn=15');
    const full = await big.until((c) => c.state());
    expect(full.seats.filter((s) => s.bot)).toHaveLength(7);
    expect(full.settings).toMatchObject({ seats: 8, turnSeconds: 15 });
    expect(new Set(full.seats.map((s) => s.name)).size).toBe(8);
    big.ws.close();
  }, 120_000);

  it('matches quick-play players at one table, starts when six are seated and otherwise fills up after a wait', async () => {
    const http = SERVER!.replace(/^ws/, 'http');
    const quick = async () => ((await (await fetch(`${http}/holdem/quick`)).json()) as { tableId: string }).tableId;
    const id = await quick();
    const players: Client[] = [];
    for (let i = 0; i < 6; i++) {
      const tableId = i === 0 ? id : await quick();
      expect(tableId).toBe(id);
      // Ranked tables always play the same settings, whatever the address says.
      const c = await Client.join(`h-quick-00${i}`, tableId, '&mode=ranked&seats=2&stack=3000');
      const m = await c.until((x) => x.lobby() ?? x.state());
      if (m.type === 'lobby') expect(m).toMatchObject({ mode: 'ranked', visibility: 'public', settings: { seats: 6, startingStack: 1500 } });
      if (m.type === 'lobby') expect(m.deadline).not.toBeNull();
      players.push(c);
    }
    const state = await players[0]!.until((c) => c.state());
    expect(state.seats).toHaveLength(6);
    expect(state.seats.every((s) => !s.bot)).toBe(true);
    // A full or running table is no longer offered.
    const next = await quick();
    expect(next).not.toBe(id);
    players.forEach((c) => c.ws.close());

    // Alone at a quick table: it starts on its own with computer players in the empty seats.
    const lone = await Client.join('h-quick-lone', next, '&mode=ranked');
    const lobby = await lone.until((c) => c.lobby());
    expect(lobby.deadline! - Date.now()).toBeLessThan(13_000);
    // Anybody else looking for a quick match right now may be seated here too and push the start back a little.
    const started = await lone.until((c) => c.state(), 45_000);
    expect(started.seats).toHaveLength(6);
    expect(started.seats.filter((s) => s.bot)).toHaveLength(6 - started.seats.filter((s) => !s.bot).length);
    expect(started.seats.filter((s) => s.bot).length).toBeGreaterThan(0);
    expect(started.mode).toBe('ranked');
    lone.ws.close();
  }, 70_000);

  it('relays an emote to the table and lets a second tab take over the seat', async () => {
    const id = table();
    const alice = await Client.join('h-emote-01', id);
    await alice.until((c) => c.lobby());
    const bob = await Client.join('h-emote-02', id);
    await bob.until((c) => c.lobby());
    const emotes = (c: Client) => c.messages.filter((m) => m.type === 'emote');
    alice.send({ type: 'emote', emote: 'nice' });
    alice.send({ type: 'emote', emote: 'wow' });
    await bob.until((c) => emotes(c).length > 0);
    await new Promise((r) => setTimeout(r, 500));
    expect(emotes(bob)).toEqual([{ type: 'emote', from: 'h-emote-01', emote: 'nice' }]);
    alice.send({ type: 'emote', emote: '<script>' } as never);
    await alice.until((c) => c.last?.type === 'error');
    expect(alice.last).toEqual({ type: 'error', code: 'badMessage' });

    const second = await Client.join('h-emote-02', id);
    await bob.until((c) => c.last?.type === 'rejected');
    expect(bob.last).toEqual({ type: 'rejected', reason: 'replaced' });
    bob.ws.close();
    expect((await second.until((c) => c.lobby())).seats).toHaveLength(2);
    for (const c of [alice, second]) c.ws.close();
  });
});

describe.skipIf(!SETTLE_SERVER)("hold'em table server with a web app", () => {
  it('reports the finished match once with a signed call and shows the rating change it gets back', async () => {
    const calls: HoldemSettleCall[] = [];
    const web = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        const call = cleanHoldemSettleCall(await verifyToken<HoldemSettleCall>(body, SECRET, 'match'));
        if (req.url !== '/api/internal/match' || !call) {
          res.writeHead(401).end();
          return;
        }
        calls.push(call);
        const rating = Object.fromEntries(call.standings.filter((id) => !call.bots.includes(id)).map((id, i) => [id, { before: 1000, after: 1030 - 60 * i }]));
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, rating }));
      });
    });
    await new Promise<void>((resolve) => web.listen(SETTLE_PORT, resolve));
    try {
      const http = SETTLE_SERVER!.replace(/^ws/, 'http');
      const id = ((await (await fetch(`${http}/holdem/quick`)).json()) as { tableId: string }).tableId;
      const players: Client[] = [];
      for (let i = 0; i < 6; i++) {
        const c = await Client.join(`h-rank-00${i}`, id, '&mode=ranked', undefined, SETTLE_SERVER);
        await c.until((x) => x.lobby() ?? x.state());
        players.push(c);
      }
      const steps = players.map((c) => autoplay(c, shove));
      const end = await players[0]!.until((c) => {
        steps.forEach((s) => s());
        const s = c.state();
        return s?.view.phase === 'matchEnd' ? s : null;
      }, 280_000);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ kind: 'holdemSettle', tableId: id, mode: 'ranked', bots: [], standings: end.standings });
      expect(calls[0]!.hands).toBe(end.view.handNo);
      expect(Object.keys(calls[0]!.stats!).sort()).toEqual(players.map((c) => c.pid).sort());
      expect(Object.values(calls[0]!.stats!).reduce((n, s) => n + s.handsWon, 0)).toBeGreaterThanOrEqual(end.view.handNo);
      expect(end.rating![end.standings![0]!]).toEqual({ before: 1000, after: 1030 });
      expect(Object.keys(end.rating!)).toHaveLength(6);
      players.forEach((c) => c.ws.close());
    } finally {
      web.close();
    }
  }, 300_000);
});
