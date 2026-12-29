/**
 * End-to-end checks against a running table server.
 * Run with: E2E_SERVER=ws://localhost:8787 E2E_SECRET=<TICKET_SECRET> npx vitest run apps/table-server
 * The server must run without WEB_ORIGIN (nothing is recorded) for these tests.
 */
import { describe, expect, it } from 'vitest';
import { signToken, type ClientMessage, type ServerMessage } from '@tycoon/protocol';

const SERVER = process.env.E2E_SERVER;
const SECRET = process.env.E2E_SECRET ?? 'local-dev-secret-do-not-use-online';

type Lobby = Extract<ServerMessage, { type: 'lobby' }>;
type State = Extract<ServerMessage, { type: 'state' }>;

/** Tickets carry no chips any more; `chips` stands for a ticket an older web app issued. */
async function ticket(pid: string, table: string, secret = SECRET, ttl = 60, chips?: number) {
  return signToken({ pid, name: pid, table, chips, exp: Math.floor(Date.now() / 1000) + ttl }, secret, 'ticket');
}

class Client {
  messages: ServerMessage[] = [];
  closeCode: number | null = null;
  private waiters: (() => void)[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.onmessage = (e) => {
      this.messages.push(JSON.parse(String(e.data)) as ServerMessage);
      this.waiters.splice(0).forEach((w) => w());
    };
    ws.onclose = (e) => {
      this.closeCode = e.code;
      this.waiters.splice(0).forEach((w) => w());
    };
  }
  static async join(pid: string, table: string, query = '', token?: string) {
    const t = token ?? (await ticket(pid, table));
    return new Client(new WebSocket(`${SERVER}/table/${table}?ticket=${t}${query}`));
  }
  send(message: ClientMessage) {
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
      if (Date.now() > end) throw new Error(`Timed out; last message: ${JSON.stringify(this.last)?.slice(0, 300)}`);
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
}

const table = () => `T${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

/** Plays whatever is necessary for this client: first card of the hand when leading (a Wheel if held), pass otherwise. */
function autoplay(c: Client) {
  let handled = 0;
  return () => {
    if (c.messages.length === handled) return;
    handled = c.messages.length;
    const s = c.state();
    if (!s) return;
    const v = s.view;
    if (v.phase === 'roundEnd') c.send({ type: 'next' });
    else if (v.phase === 'exchange' && v.yourGive) {
      // Wheels (rank 17) sit first in the hand and cannot be given away.
      const tradable = v.hand.filter((x) => x.rank !== 17);
      c.send({ type: 'give', cardIds: tradable.slice(0, v.yourGive.count).map((x) => x.id) });
    }
    else if (v.phase === 'play' && v.turn === v.you) c.send(v.pile ? { type: 'pass' } : { type: 'play', cardIds: [v.hand[0]!.id] });
  };
}

describe.skipIf(!SERVER)('table server', () => {
  it('rejects missing, forged, expired and wrong-table tickets', async () => {
    const id = table();
    const cases = [
      'garbage',
      await ticket('mallory-1', id, 'some-other-secret-that-is-long'),
      await ticket('mallory-2', id, SECRET, -10),
      await ticket('mallory-3', 'OTHERTABLE'),
      // A session cookie or an internal call token is not a ticket.
      await signToken({ pid: 'mallory-4', name: 'm', table: id, chips: 1, exp: Math.floor(Date.now() / 1000) + 60 }, SECRET, 'session'),
      await signToken({ pid: 'mallory-5', name: 'm', table: id, chips: 1, exp: Math.floor(Date.now() / 1000) + 60 }, SECRET, 'match'),
    ];
    for (const token of cases) {
      const c = await Client.join('x', id, '', token);
      await c.until((x) => x.closeCode !== null);
      expect(c.messages[0]).toEqual({ type: 'rejected', reason: 'badTicket' });
      expect(c.closeCode).toBe(4002);
    }
  });

  it('seats several humans in a private room, only the host can start, bots fill up', async () => {
    const id = table();
    // A stake in the address (an older client) and chips in the ticket (an older web app) are ignored,
    // whatever they say: nobody is turned away for chips.
    const alice = await Client.join('alice-0001', id, '&stake=1000');
    await alice.until((c) => c.lobby());
    const bob = await Client.join('bob-00001', id, '&stake=10000&v=public', await ticket('bob-00001', id, SECRET, 60, 0));
    const lobby = await bob.until((c) => c.lobby());
    // Creation settings win; a later joiner cannot change them.
    expect(lobby).toMatchObject({ visibility: 'private', hostId: 'alice-0001' });
    expect('stake' in lobby).toBe(false);
    expect(lobby.seats.map((s) => s.id)).toEqual(['alice-0001', 'bob-00001']);

    bob.send({ type: 'start' });
    await bob.until((c) => c.last?.type === 'error');
    expect(bob.last).toEqual({ type: 'error', code: 'notHost' });

    alice.send({ type: 'start' });
    const a = await alice.until((c) => c.state());
    const b = await bob.until((c) => c.state());
    expect(a.seats.filter((s) => s.bot)).toHaveLength(2);
    expect(a.view.hand.length + b.view.hand.length).toBeGreaterThan(20);
    // Each player only receives their own hand.
    const aIds = new Set(a.view.hand.map((c) => c.id));
    expect(b.view.hand.some((c) => aIds.has(c.id))).toBe(false);
    expect(JSON.stringify(b)).not.toContain(`"${a.view.hand[0]!.id}"`);

    // A stranger cannot join a running match.
    const eve = await Client.join('eve-00001', id);
    await eve.until((c) => c.closeCode !== null);
    expect(eve.messages[0]).toEqual({ type: 'rejected', reason: 'inProgress' });

    // Acting for somebody else is impossible: the player comes from the ticket.
    const notOnTurn = a.view.turn === 'alice-0001' ? bob : alice;
    notOnTurn.send({ type: 'pass' });
    await notOnTurn.until((c) => c.last?.type === 'error');
    expect(notOnTurn.last).toEqual({ type: 'error', code: 'notYourTurn' });
    alice.ws.close();
    bob.ws.close();
  });

  it('plays a whole match with two humans, survives a reconnect and returns to the room', async () => {
    const id = table();
    const alice = await Client.join('alice-0002', id);
    await alice.until((c) => c.lobby());
    let bob = await Client.join('bob-00002', id);
    await bob.until((c) => c.lobby());
    alice.send({ type: 'start' });
    await bob.until((c) => c.state());

    // Bob drops out and comes back with a new connection; he keeps his seat and hand.
    const handBefore = bob.state()!.view.hand.length;
    bob.ws.close();
    await alice.until((c) => c.state()?.seats.find((s) => s.id === 'bob-00002')?.connected === false);
    bob = await Client.join('bob-00002', id);
    const back = await bob.until((c) => c.state());
    expect(back.view.hand.length).toBeLessThanOrEqual(handBefore);
    expect(back.view.you).toBe('bob-00002');

    const stepA = autoplay(alice);
    const stepB = autoplay(bob);
    const end = await alice.until((c) => {
      stepA();
      stepB();
      const s = c.state();
      return s?.view.phase === 'matchEnd' ? s : null;
    }, 240_000);
    expect(end.standings).toHaveLength(4);
    expect(end.view.players.reduce((sum, p) => sum + p.score, 0)).toBe(18);

    alice.send({ type: 'rematch' });
    const lobby = await bob.until((c) => c.lobby());
    expect(lobby.seats.map((s) => s.id).sort()).toEqual(['alice-0002', 'bob-00002']);
    alice.ws.close();
    bob.ws.close();
  }, 260_000);

  it('matches quick-play players at one table and starts when four are seated', async () => {
    const http = SERVER!.replace(/^ws/, 'http');
    // There is one pool: a stake an older client still asks for changes nothing.
    let asked = 0;
    const quick = async () => {
      const answer = (await (await fetch(`${http}/quick${['', '?stake=100', '?stake=10000'][asked++ % 3]}`)).json()) as { tableId: string };
      expect(Object.keys(answer)).toEqual(['tableId']);
      return answer.tableId;
    };
    const id = await quick();
    const players: Client[] = [];
    for (let i = 0; i < 4; i++) {
      const tableId = i === 0 ? id : await quick();
      expect(tableId).toBe(id);
      const c = await Client.join(`quick-000${i}`, tableId, i % 2 ? '&mode=ranked' : '&v=public&stake=10000');
      await c.until((x) => x.lobby() ?? x.state());
      players.push(c);
    }
    const state = await players[0]!.until((c) => c.state());
    expect(state.seats.every((s) => !s.bot)).toBe(true);
    expect('stake' in state || 'net' in state).toBe(false);
    // A full or running table is no longer offered.
    expect(await quick()).not.toBe(id);
    players.forEach((c) => c.ws.close());
  });

  it('starts a solo table at once with three bots and keeps everybody else out', async () => {
    const id = table();
    // Quick-play and stake parameters mean nothing in solo.
    const solo = await Client.join('solo-0001', id, '&mode=solo&rounds=1&level=hard&stake=10000&v=public');
    const first = await solo.until((c) => c.state());
    expect(solo.messages.some((m) => m.type === 'lobby')).toBe(false);
    expect(first).toMatchObject({ mode: 'solo', rounds: 1, level: 'hard', visibility: 'private', hostId: 'solo-0001' });
    expect(first.view.rules.rounds).toBe(1);
    expect(first.seats.filter((s) => s.bot)).toHaveLength(3);
    expect(first.view.deckCounts[16]).toBe(2);
    // Two Wheels by default: 56 cards, 14 each, at most one Wheel per hand.
    expect(first.view.rules.wheels).toBe(2);
    expect(first.view.deckCounts[17]).toBe(2);
    expect(first.view.players.map((p) => p.cardCount)).toEqual([14, 14, 14, 14]);
    expect(first.view.hand.filter((c) => c.rank === 17).length).toBeLessThanOrEqual(1);

    const other = await Client.join('solo-0002', id, '&mode=solo');
    await other.until((c) => c.closeCode !== null);
    expect(other.messages[0]).toEqual({ type: 'rejected', reason: 'full' });
    // Not offered to quick play either.
    const http = SERVER!.replace(/^ws/, 'http');
    expect(((await (await fetch(`${http}/quick?stake=100`)).json()) as { tableId: string }).tableId).not.toBe(id);

    const step = autoplay(solo);
    const end = await solo.until((c) => {
      step();
      const s = c.state();
      return s?.view.phase === 'matchEnd' ? s : null;
    }, 120_000);
    // One round and it is over: 3 + 2 + 1 + 0 points, no chips, no rating.
    expect(end.view.round).toBe(1);
    expect(end.view.players.reduce((sum, p) => sum + p.score, 0)).toBe(6);
    expect(end.standings).toHaveLength(4);
    expect('net' in end).toBe(false);
    expect(end.rating ?? null).toBeNull();
    // The card tracker saw nearly the whole deck go by.
    expect(Object.values(end.view.seen).reduce((x, y) => x + y, 0)).toBeGreaterThan(30);

    // Rematch goes straight into the next match with the same settings.
    const before = solo.messages.length;
    solo.send({ type: 'rematch' });
    const again = await solo.until((c) => {
      const s = c.state();
      return s && s.view.phase !== 'matchEnd' ? s : null;
    });
    expect(solo.messages.slice(before).some((m) => m.type === 'lobby')).toBe(false);
    expect(again).toMatchObject({ mode: 'solo', rounds: 1, level: 'hard' });
    expect(again.view.round).toBe(1);
    expect(again.view.players.every((p) => p.score === 0)).toBe(true);
    solo.ws.close();
  }, 140_000);

  it('maps the old v= parameter to modes and lets the host of a friends room pick the rounds', async () => {
    const legacy = await Client.join('legacy-001', table(), '&v=public&stake=1000');
    const ranked = await legacy.until((c) => c.lobby());
    expect(ranked).toMatchObject({ mode: 'ranked', visibility: 'public', rounds: 3, level: 'normal' });
    expect(ranked.deadline).not.toBeNull(); // quick play starts on its own
    legacy.ws.close();

    const priv = await Client.join('legacy-002', table(), '&v=private');
    expect(await priv.until((c) => c.lobby())).toMatchObject({ mode: 'friends', visibility: 'private', rounds: 3, deadline: null });
    priv.ws.close();

    // An explicit mode wins over v=; ranked is always three rounds at normal strength.
    const explicit = await Client.join('legacy-003', table(), '&mode=ranked&v=private&rounds=1&level=hard');
    expect(await explicit.until((c) => c.lobby())).toMatchObject({ mode: 'ranked', visibility: 'public', rounds: 3, level: 'normal' });
    explicit.ws.close();

    const id = table();
    const host = await Client.join('legacy-004', id, '&mode=friends&rounds=1&level=hard&stake=1000');
    expect(await host.until((c) => c.lobby())).toMatchObject({ mode: 'friends', rounds: 1, level: 'normal' });
    const guest = await Client.join('legacy-005', id, '&mode=solo&rounds=3');
    expect(await guest.until((c) => c.lobby())).toMatchObject({ mode: 'friends', rounds: 1, hostId: 'legacy-004' });
    host.send({ type: 'start' });
    const state = await guest.until((c) => c.state());
    expect(state.view.rules.rounds).toBe(1);
    expect(state).toMatchObject({ mode: 'friends', rounds: 1 });
    host.ws.close();
    guest.ws.close();
  });

  it('relays an emote to the table and drops a second one sent right after', async () => {
    const id = table();
    const alice = await Client.join('emote-0001', id);
    await alice.until((c) => c.lobby());
    const bob = await Client.join('emote-0002', id);
    await bob.until((c) => c.lobby());
    const emotes = (c: Client) => c.messages.filter((m) => m.type === 'emote');
    const lobbyBefore = bob.lobby();

    alice.send({ type: 'emote', emote: 'nice' });
    alice.send({ type: 'emote', emote: 'wow' });
    await bob.until((c) => emotes(c).length > 0);
    await new Promise((r) => setTimeout(r, 700));
    expect(emotes(bob)).toEqual([{ type: 'emote', from: 'emote-0001', emote: 'nice' }]);
    expect(emotes(alice)).toEqual([{ type: 'emote', from: 'emote-0001', emote: 'nice' }]);
    // The limit is per player: Bob may answer at once.
    bob.send({ type: 'emote', emote: 'thanks' });
    await alice.until((c) => emotes(c).length === 2);
    expect(emotes(alice)[1]).toEqual({ type: 'emote', from: 'emote-0002', emote: 'thanks' });

    // Unknown emotes are refused like any malformed message.
    alice.send({ type: 'emote', emote: '<script>' } as never);
    await alice.until((c) => c.last?.type === 'error');
    expect(alice.last).toEqual({ type: 'error', code: 'badMessage' });

    await new Promise((r) => setTimeout(r, 2100));
    alice.send({ type: 'emote', emote: 'gg' });
    await bob.until((c) => emotes(c).length === 3);
    expect(emotes(bob)[2]).toEqual({ type: 'emote', from: 'emote-0001', emote: 'gg' });
    // Emotes changed nothing about the table itself.
    expect(bob.messages.filter((m) => m.type === 'lobby').at(-1)).toEqual(lobbyBefore);
    alice.ws.close();
    bob.ws.close();
  });

  it('shows each human\'s equipped look to the table, checked against the catalogue', async () => {
    const id = table();
    const withLook = (pid: string, look: unknown) =>
      signToken({ pid, name: pid, table: id, look, exp: Math.floor(Date.now() / 1000) + 60 }, SECRET, 'ticket');
    const dana = await Client.join('dana-0001', id, '', await withLook('dana-0001', { avatar: 'avatar-3', cardBack: 'deck-back-2', table: 'table-3' }));
    await dana.until((c) => c.lobby());
    // Unknown ids and ids of the wrong kind fall back to the defaults; extra keys are dropped.
    const erin = await Client.join('erin-0001', id, '', await withLook('erin-0001', { avatar: 'table-2', cardBack: '<b>', table: 'table-2', hat: 'x' }));
    // A ticket from before looks existed.
    const finn = await Client.join('finn-0001', id);
    const lobby = await finn.until((c) => (c.lobby()?.seats.length === 3 ? c.lobby() : null));
    expect(lobby.seats.map((s) => s.look)).toEqual([
      { avatar: 'avatar-3', cardBack: 'deck-back-2', table: 'table-3' },
      { avatar: 'avatar-1', cardBack: 'deck-back-1', table: 'table-2' },
      undefined,
    ]);

    // Coming back with a new ticket updates the look.
    const again = await Client.join('finn-0001', id, '', await withLook('finn-0001', { avatar: 'avatar-6', cardBack: 'deck-back-4', table: 'table-1' }));
    const updated = await dana.until((c) => (c.lobby()?.seats[2]?.look ? c.lobby() : null));
    expect(updated.seats[2]!.look).toEqual({ avatar: 'avatar-6', cardBack: 'deck-back-4', table: 'table-1' });

    dana.send({ type: 'start' });
    const state = await erin.until((c) => c.state());
    expect(state.seats.filter((s) => !s.bot).map((s) => s.look?.avatar)).toEqual(['avatar-3', 'avatar-1', 'avatar-6']);
    expect(state.seats.filter((s) => s.bot).map((s) => s.look)).toEqual([undefined]);
    for (const c of [dana, erin, finn, again]) c.ws.close();
  });

  it('a second tab takes over the seat', async () => {
    const id = table();
    const first = await Client.join('carol-001', id);
    await first.until((c) => c.lobby());
    const second = await Client.join('carol-001', id);
    // The client is told why; it must not rely on the close frame arriving promptly.
    await first.until((c) => c.last?.type === 'rejected');
    expect(first.last).toEqual({ type: 'rejected', reason: 'replaced' });
    first.ws.close();
    const lobby = await second.until((c) => c.lobby());
    expect(lobby.seats).toHaveLength(1);
    second.ws.close();
  });
});
