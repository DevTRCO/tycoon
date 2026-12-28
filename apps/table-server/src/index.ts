import { DurableObject } from 'cloudflare:workers';
import {
  applyAction,
  chooseBotAction,
  createMatch,
  shuffle,
  standings,
  startNextRound,
  viewFor,
  type GameEvent,
  type MatchState,
  type PlayerId,
  type Result,
  type Rng,
} from '@tycoon/engine';
import {
  CLOSE_BAD_TICKET,
  CLOSE_NO_SEAT,
  CLOSE_REPLACED,
  MAX_SEATS,
  NAME_MAX_LENGTH,
  TABLE_ID_PATTERN,
  parseStake,
  signToken,
  verifyToken,
  type ClientMessage,
  type MatchCall,
  type MatchCallResult,
  type RejectReason,
  type Seat,
  type ServerMessage,
  type Stake,
  type TicketPayload,
  type Visibility,
} from '@tycoon/protocol';

interface Env {
  TABLE: DurableObjectNamespace<Table>;
  LOBBY: DurableObjectNamespace<Lobby>;
  /** Shared with the web app; signs tickets and chip calls. */
  TICKET_SECRET?: string;
  /** Base URL of the web app. Without it the table plays for points only. */
  WEB_ORIGIN?: string;
}

interface Person {
  id: PlayerId;
  name: string;
}

interface TableData {
  id: string;
  visibility: Visibility;
  stake: Stake;
  hostId: PlayerId;
  humans: Person[];
  bots: Person[];
  match: MatchState | null;
  matchId: string | null;
  /** True once the chips for the finished match are booked (or there is nothing to book). */
  settled: boolean;
  net: Record<PlayerId, number> | null;
  deadline: number | null;
  /** Public tables start on their own a little after the last player joined. */
  autoStartAt: number | null;
}

const BOT_DELAY_MS = 1100;
const AWAY_DELAY_MS = 2500;
const FAST_DELAY_MS = 150;
const TURN_TIME_MS = 30_000;
const ROUND_PAUSE_MS = 15_000;
const AUTO_START_MS = 15_000;
const SETTLE_RETRY_MS = 5_000;
const EMPTY_TABLE_TTL_MS = 60_000;
const BOT_NAMES = ['Mika', 'Juno', 'Raban'];
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const rng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 4294967296;

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/quick') {
      const stake = parseStake(url.searchParams.get('stake'));
      const tableId = await env.LOBBY.get(env.LOBBY.idFromName('lobby')).quick(stake);
      return Response.json({ tableId, stake }, { headers: CORS });
    }

    const match = url.pathname.match(/^\/table\/([^/]+)$/);
    if (!match || !TABLE_ID_PATTERN.test(match[1]!)) return new Response('Not found', { status: 404 });
    return env.TABLE.get(env.TABLE.idFromName(match[1]!)).fetch(request);
  },
};

/** Keeps track of public tables that still have a free seat. */
export class Lobby extends DurableObject<Env> {
  private async open(): Promise<Record<string, { stake: Stake; humans: number; at: number }>> {
    return (await this.ctx.storage.get('open')) ?? {};
  }

  /** Called by tables whenever their state changes; `humans: 0` removes the table. */
  async report(id: string, stake: Stake, humans: number): Promise<void> {
    const open = await this.open();
    if (humans > 0) open[id] = { stake, humans, at: Date.now() };
    else if (id in open) delete open[id];
    else return;
    await this.ctx.storage.put('open', open);
  }

  /** Returns an open table for the stake, preferring the fullest one, or a fresh id. */
  async quick(stake: Stake): Promise<string> {
    const open = await this.open();
    const fresh = Date.now() - 2 * 60_000;
    const best = Object.entries(open)
      .filter(([, t]) => t.stake === stake && t.humans < MAX_SEATS && t.at > fresh)
      .sort((a, b) => b[1].humans - a[1].humans)[0];
    return best ? best[0] : newCode(8);
  }
}

function newCode(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function cleanName(name: unknown): string {
  return (typeof name === 'string' ? name : '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX_LENGTH) || 'Gast';
}

const pidOf = (ws: WebSocket): PlayerId | undefined =>
  (ws.deserializeAttachment() as { pid?: PlayerId } | null)?.pid;

/** One instance per table. Holds the authoritative match and talks to players over WebSockets. */
export class Table extends DurableObject<Env> {
  private data: TableData | null = null;

  private async load(): Promise<TableData | null> {
    this.data ??= (await this.ctx.storage.get<TableData>('table')) ?? null;
    return this.data;
  }

  // ---- connections --------------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const url = new URL(request.url);
    const tableId = url.pathname.split('/').pop()!;
    const secret = this.env.TICKET_SECRET;
    const ticket = secret ? await verifyToken<TicketPayload>(url.searchParams.get('ticket'), secret) : null;
    if (!ticket || ticket.table !== tableId || typeof ticket.pid !== 'string' || !ticket.pid) {
      return this.reject('badTicket', CLOSE_BAD_TICKET);
    }
    const pid = ticket.pid;
    const name = cleanName(ticket.name);

    let data = await this.load();
    if (!data) {
      const visibility: Visibility = url.searchParams.get('v') === 'public' ? 'public' : 'private';
      data = {
        id: tableId,
        visibility,
        stake: parseStake(url.searchParams.get('stake')),
        hostId: pid,
        humans: [{ id: pid, name }],
        bots: [],
        match: null,
        matchId: null,
        settled: false,
        net: null,
        deadline: null,
        autoStartAt: visibility === 'public' ? Date.now() + AUTO_START_MS : null,
      };
      this.data = data;
    } else {
      const seat = data.humans.find((h) => h.id === pid);
      if (seat) seat.name = name;
      else if (data.match) return this.reject('inProgress', CLOSE_NO_SEAT);
      else if (data.humans.length >= MAX_SEATS) return this.reject('full', CLOSE_NO_SEAT);
      else {
        data.humans.push({ id: pid, name });
        if (data.visibility === 'public') data.autoStartAt = Date.now() + AUTO_START_MS;
      }
    }

    // One connection per player: a second tab takes over.
    for (const old of this.ctx.getWebSockets()) {
      if (pidOf(old) !== pid) continue;
      this.send(old, { type: 'rejected', reason: 'replaced' });
      old.close(CLOSE_REPLACED, 'replaced');
    }

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ pid });

    if (!data.match && data.visibility === 'public' && data.humans.length === MAX_SEATS) {
      await this.start(data);
    } else {
      await this.afterChange(data, []);
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private reject(reason: RejectReason, code: number): Response {
    const pair = new WebSocketPair();
    pair[1].accept();
    pair[1].send(JSON.stringify({ type: 'rejected', reason } satisfies ServerMessage));
    pair[1].close(code, reason);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code >= 4000 || code === 1000 ? code : 1000);
    } catch {
      // Already closed.
    }
    const data = await this.load();
    const pid = pidOf(ws);
    if (!data || !pid) return;
    // A newer connection of the same player took over.
    if (this.connected(ws).has(pid)) return;

    if (!data.match) {
      // Leaving the room frees the seat.
      data.humans = data.humans.filter((h) => h.id !== pid);
      if (data.humans.length === 0) return this.destroy(data);
      if (data.hostId === pid) data.hostId = data.humans[0]!.id;
    }
    await this.afterChange(data, [], ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011);
  }

  // ---- messages -----------------------------------------------------------

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const data = await this.load();
    const pid = pidOf(ws);
    const msg = parseMessage(raw);
    if (!data || !pid || !msg) return this.send(ws, { type: 'error', code: 'badMessage' });

    if (msg.type === 'start') {
      if (data.match) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      if (pid !== data.hostId) return this.send(ws, { type: 'error', code: 'notHost' });
      return this.start(data, ws);
    }

    const match = data.match;
    if (!match) return this.send(ws, { type: 'error', code: 'wrongPhase' });

    if (msg.type === 'rematch') {
      if (match.phase !== 'matchEnd' || !data.settled) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      if (pid !== data.hostId) return this.send(ws, { type: 'error', code: 'notHost' });
      // Back to the room; players who already left lose their seat.
      const here = this.connected();
      data.humans = data.humans.filter((h) => here.has(h.id));
      data.bots = [];
      data.match = null;
      data.matchId = null;
      data.net = null;
      data.settled = false;
      data.autoStartAt = data.visibility === 'public' ? Date.now() + AUTO_START_MS : null;
      return this.afterChange(data, []);
    }

    const result: Result =
      msg.type === 'next'
        ? startNextRound(match, rng)
        : msg.type === 'pass'
          ? applyAction(match, { type: 'pass', player: pid })
          : applyAction(match, { type: msg.type, player: pid, cardIds: msg.cardIds });
    if (!result.ok) return this.send(ws, { type: 'error', code: result.error });
    await this.advance(data, result);
  }

  // ---- match lifecycle ----------------------------------------------------

  private async start(data: TableData, requester?: WebSocket): Promise<void> {
    const bots = BOT_NAMES.slice(0, MAX_SEATS - data.humans.length).map((name, i) => ({ id: `bot-${i + 1}`, name }));
    const players = [
      ...data.humans.map((h) => ({ id: h.id, bot: false })),
      ...bots.map((b) => ({ id: b.id, bot: true })),
    ];
    const matchId = crypto.randomUUID();

    if (this.env.WEB_ORIGIN) {
      let result: MatchCallResult;
      try {
        result = await this.callWeb({ kind: 'start', matchId, tableId: data.id, ante: data.stake, players });
      } catch (error) {
        console.error('start: chips call failed', error);
        if (requester) this.send(requester, { type: 'error', code: 'chipsUnavailable' });
        data.autoStartAt = data.visibility === 'public' ? Date.now() + AUTO_START_MS : null;
        return this.afterChange(data, []);
      }
      if (!result.ok) {
        const broke = new Set(result.broke ?? []);
        if (broke.size === 0) {
          if (requester) this.send(requester, { type: 'error', code: 'chipsUnavailable' });
          return;
        }
        for (const ws of this.ctx.getWebSockets()) {
          const id = pidOf(ws);
          if (!id || !broke.has(id)) continue;
          ws.serializeAttachment({});
          this.send(ws, { type: 'rejected', reason: 'noChips' });
          ws.close(CLOSE_NO_SEAT, 'noChips');
        }
        data.humans = data.humans.filter((h) => !broke.has(h.id));
        if (data.humans.length === 0) return this.destroy(data);
        if (broke.has(data.hostId)) data.hostId = data.humans[0]!.id;
        data.autoStartAt = data.visibility === 'public' ? Date.now() + AUTO_START_MS : null;
        return this.afterChange(data, []);
      }
    }

    data.bots = bots;
    data.matchId = matchId;
    data.match = createMatch({ players: shuffle(players, rng).map((p) => p.id) }, rng);
    data.settled = false;
    data.net = null;
    data.autoStartAt = null;
    await this.afterChange(data, []);
  }

  private async advance(data: TableData, result: Extract<Result, { ok: true }>): Promise<void> {
    data.match = result.state;
    if (result.state.phase === 'matchEnd') await this.settle(data);
    await this.afterChange(data, result.events);
  }

  /** Books the chips for a finished match. Safe to repeat: the web app is idempotent per match id. */
  private async settle(data: TableData): Promise<void> {
    if (data.settled || !data.match || !data.matchId) return;
    if (!this.env.WEB_ORIGIN) {
      data.settled = true;
      return;
    }
    try {
      const result = await this.callWeb({ kind: 'settle', matchId: data.matchId, standings: standings(data.match) });
      if (!result.ok) console.error('settle: rejected', result.error);
      data.net = result.ok ? (result.net ?? null) : null;
      data.settled = true;
    } catch (error) {
      // Leave unsettled; the alarm retries.
      console.error('settle: chips call failed', error);
    }
  }

  private async callWeb(call: MatchCall): Promise<MatchCallResult> {
    const secret = this.env.TICKET_SECRET;
    if (!secret || !this.env.WEB_ORIGIN) throw new Error('Chips backend not configured');
    const token = await signToken({ ...call, exp: Math.floor(Date.now() / 1000) + 30 }, secret);
    const response = await fetch(`${this.env.WEB_ORIGIN}/api/internal/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: token,
    });
    if (!response.ok) throw new Error(`Chips backend answered ${response.status}`);
    return (await response.json()) as MatchCallResult;
  }

  /** Fires for bot moves, turn timeouts, round pauses, auto start, settle retries and cleanup. */
  override async alarm(): Promise<void> {
    const data = await this.load();
    if (!data) return;
    const here = this.connected();
    const match = data.match;

    if (!match) {
      if (here.size === 0) return this.destroy(data);
      if (data.visibility === 'public') return this.start(data);
      return;
    }
    if (match.phase === 'matchEnd') {
      if (!data.settled) {
        await this.settle(data);
        return this.afterChange(data, []);
      }
      if (here.size === 0) return this.destroy(data);
      return;
    }

    let result: Result | null = null;
    if (match.phase === 'roundEnd') {
      result = startNextRound(match, rng);
    } else {
      const away = (id: PlayerId) => this.isBot(data, id) || !here.has(id);
      const actor =
        match.phase === 'play'
          ? match.turn
          : (match.pendingGives.find((g) => away(g.from)) ?? match.pendingGives[0])?.from;
      // Players who are away or out of time are played by the bot logic.
      const action = actor ? chooseBotAction(match, actor) : null;
      result = action ? applyAction(match, action) : null;
    }
    if (result?.ok) await this.advance(data, result);
  }

  // ---- helpers ------------------------------------------------------------

  private isBot(data: TableData, id: PlayerId): boolean {
    return data.bots.some((b) => b.id === id);
  }

  /** Player ids with an open connection. */
  private connected(except?: WebSocket): Set<PlayerId> {
    const ids = new Set<PlayerId>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== 1) continue;
      const pid = pidOf(ws);
      if (pid) ids.add(pid);
    }
    return ids;
  }

  private async afterChange(data: TableData, events: GameEvent[], closing?: WebSocket): Promise<void> {
    const here = this.connected(closing);
    await this.schedule(data, here);
    const seats: Seat[] = [
      ...data.humans.map((h) => ({ ...h, bot: false, connected: here.has(h.id) })),
      ...data.bots.map((b) => ({ ...b, bot: true, connected: true })),
    ];
    for (const ws of this.ctx.getWebSockets()) {
      const pid = pidOf(ws);
      if (ws === closing || !pid) continue;
      const info = {
        tableId: data.id,
        visibility: data.visibility,
        stake: data.stake,
        hostId: data.hostId,
        seats,
        deadline: data.deadline,
      };
      if (data.match) {
        this.send(ws, {
          type: 'state',
          ...info,
          view: viewFor(data.match, pid),
          events,
          standings: data.match.phase === 'matchEnd' ? standings(data.match) : null,
          net: data.net,
        });
      } else {
        this.send(ws, { type: 'lobby', ...info, you: pid });
      }
    }
    const open = data.visibility === 'public' && !data.match && data.humans.length < MAX_SEATS;
    await this.reportToLobby(data, open ? data.humans.length : 0);
  }

  private async reportToLobby(data: TableData, humans: number): Promise<void> {
    if (data.visibility !== 'public') return;
    try {
      await this.env.LOBBY.get(this.env.LOBBY.idFromName('lobby')).report(data.id, data.stake, humans);
    } catch (error) {
      console.error('lobby report failed', error);
    }
  }

  private async schedule(data: TableData, here: Set<PlayerId>): Promise<void> {
    const match = data.match;
    const now = Date.now();
    let delay: number | null = null;
    let visible = false;

    if (!match) {
      if (data.visibility === 'public' && data.autoStartAt) {
        delay = Math.max(500, data.autoStartAt - now);
        visible = true;
      }
    } else {
      // Nobody is watching: finish the match quickly so the chips get booked.
      const fast = here.size === 0;
      const away = (id: PlayerId) => this.isBot(data, id) || !here.has(id);
      if (match.phase === 'play' && match.turn) {
        if (away(match.turn)) delay = fast ? FAST_DELAY_MS : this.isBot(data, match.turn) ? BOT_DELAY_MS : AWAY_DELAY_MS;
        else [delay, visible] = [TURN_TIME_MS, true];
      } else if (match.phase === 'exchange') {
        if (match.pendingGives.some((g) => away(g.from))) delay = fast ? FAST_DELAY_MS : BOT_DELAY_MS;
        else [delay, visible] = [TURN_TIME_MS, true];
      } else if (match.phase === 'roundEnd') {
        [delay, visible] = [fast ? FAST_DELAY_MS : ROUND_PAUSE_MS, !fast];
      } else if (!data.settled) {
        delay = SETTLE_RETRY_MS;
      } else if (fast) {
        delay = EMPTY_TABLE_TTL_MS;
      }
    }

    const at = delay === null ? null : now + delay;
    data.deadline = visible ? at : null;
    await this.ctx.storage.put('table', data);
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  private async destroy(data: TableData): Promise<void> {
    await this.reportToLobby(data, 0);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.data = null;
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Socket went away; the client reconnects and gets a fresh state.
    }
  }
}

function parseMessage(raw: string | ArrayBuffer): ClientMessage | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null) return null;
  const { type, cardIds } = msg as { type?: unknown; cardIds?: unknown };
  if (type === 'pass' || type === 'next' || type === 'rematch' || type === 'start') return { type };
  if (type === 'play' || type === 'give') {
    if (!Array.isArray(cardIds) || cardIds.length > 4) return null;
    if (!cardIds.every((id): id is string => typeof id === 'string')) return null;
    return { type, cardIds };
  }
  return null;
}
