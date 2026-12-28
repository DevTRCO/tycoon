/**
 * End-to-end checks against a running table server.
 * Run with: E2E_SERVER=ws://localhost:8787 E2E_SECRET=<TICKET_SECRET> npx vitest run apps/table-server
 * The server must run without WEB_ORIGIN (points only) for these tests.
 */
import { describe, expect, it } from 'vitest';
import { signToken, type ClientMessage, type ServerMessage } from '@tycoon/protocol';

const SERVER = process.env.E2E_SERVER;
const SECRET = process.env.E2E_SECRET ?? 'local-dev-secret-do-not-use-online';

type Lobby = Extract<ServerMessage, { type: 'lobby' }>;
type State = Extract<ServerMessage, { type: 'state' }>;

async function ticket(pid: string, table: string, secret = SECRET, ttl = 60) {
  return signToken({ pid, name: pid, table, chips: 10_000, exp: Math.floor(Date.now() / 1000) + ttl }, secret, 'ticket');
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
  lobby = () => (this.last?.type === 'lobby' ? (this.last as Lobby) : null);
  state = () => (this.last?.type === 'state' ? (this.last as State) : null);
}

const table = () => `T${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

/** Plays whatever is necessary for this client: lowest single when leading, pass otherwise. */
function autoplay(c: Client) {
  let handled = 0;
  return () => {
    if (c.messages.length === handled) return;
    handled = c.messages.length;
    const s = c.state();
    if (!s) return;
    const v = s.view;
    if (v.phase === 'roundEnd') c.send({ type: 'next' });
    else if (v.phase === 'exchange' && v.yourGive) c.send({ type: 'give', cardIds: v.hand.slice(0, v.yourGive.count).map((x) => x.id) });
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
    const alice = await Client.join('alice-0001', id, '&stake=1000');
    await alice.until((c) => c.lobby());
    const bob = await Client.join('bob-00001', id, '&stake=100&v=public');
    const lobby = await bob.until((c) => c.lobby());
    // Creation settings win; a later joiner cannot change them.
    expect(lobby).toMatchObject({ visibility: 'private', stake: 1000, hostId: 'alice-0001' });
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

  it('matches quick-play players at the same stake and starts when four are seated', async () => {
    const http = SERVER!.replace(/^ws/, 'http');
    const quick = async () => ((await (await fetch(`${http}/quick?stake=10000`)).json()) as { tableId: string }).tableId;
    const id = await quick();
    const players: Client[] = [];
    for (let i = 0; i < 4; i++) {
      const tableId = i === 0 ? id : await quick();
      expect(tableId).toBe(id);
      const c = await Client.join(`quick-000${i}`, tableId, '&v=public&stake=10000');
      await c.until((x) => x.lobby() ?? x.state());
      players.push(c);
    }
    const state = await players[0]!.until((c) => c.state());
    expect(state.seats.every((s) => !s.bot)).toBe(true);
    // A full or running table is no longer offered.
    expect(await quick()).not.toBe(id);
    players.forEach((c) => c.ws.close());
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
