import { DurableObject } from 'cloudflare:workers';
import {
  applyAction,
  chooseBotAction,
  createMatch,
  standings,
  startNextRound,
  viewFor,
  type GameEvent,
  type MatchState,
  type PlayerId,
  type Result,
  type Rng,
} from '@tycoon/engine';
import type { ClientMessage, Seat, ServerMessage } from './protocol';

export type { ClientMessage, Seat, ServerMessage } from './protocol';

interface Env {
  TABLE: DurableObjectNamespace<Table>;
}

interface TableData {
  seats: Seat[];
  match: MatchState;
  deadline: number | null;
}

const BOT_DELAY_MS = 1100;
const TURN_TIME_MS = 30_000;
const ROUND_PAUSE_MS = 15_000;
const BOT_NAMES = ['Mika', 'Juno', 'Raban'];

const rng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 4294967296;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const match = new URL(request.url).pathname.match(/^\/table\/([\w-]{4,64})$/);
    if (!match) return new Response('Not found', { status: 404 });
    return env.TABLE.get(env.TABLE.idFromName(match[1]!)).fetch(request);
  },
};

/** One instance per table. Holds the authoritative match and talks to players over WebSockets. */
export class Table extends DurableObject<Env> {
  private data: TableData | null = null;

  private async load(): Promise<TableData | null> {
    this.data ??= (await this.ctx.storage.get<TableData>('table')) ?? null;
    return this.data;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const url = new URL(request.url);
    // Phase 2: the browser picks its own player id. Phase 3 replaces this with a signed ticket.
    const pid = url.searchParams.get('pid') ?? '';
    if (!/^[\w-]{8,64}$/.test(pid)) return new Response('Bad player id', { status: 400 });
    const name = (url.searchParams.get('name') ?? '').trim().slice(0, 16) || 'Gast';

    let data = await this.load();
    if (!data) {
      const seats: Seat[] = [
        { id: pid, name, bot: false },
        ...BOT_NAMES.map((botName, i) => ({ id: `bot-${i + 1}`, name: botName, bot: true })),
      ];
      data = { seats, match: createMatch({ players: seats.map((s) => s.id) }, rng), deadline: null };
      this.data = data;
      await this.schedule(data);
    } else if (!data.seats.some((s) => s.id === pid)) {
      return new Response('Table is full', { status: 403 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ pid });
    this.sendState(server, data, []);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const data = await this.load();
    const pid = (ws.deserializeAttachment() as { pid?: PlayerId } | null)?.pid;
    const msg = parseMessage(raw);
    if (!data || !pid || !msg) return this.send(ws, { type: 'error', code: 'badMessage' });

    if (msg.type === 'rematch') {
      if (data.match.phase !== 'matchEnd') return this.send(ws, { type: 'error', code: 'wrongPhase' });
      data.match = createMatch({ players: data.seats.map((s) => s.id) }, rng);
      return this.commit(data, []);
    }

    const result: Result =
      msg.type === 'next'
        ? startNextRound(data.match, rng)
        : msg.type === 'pass'
          ? applyAction(data.match, { type: 'pass', player: pid })
          : applyAction(data.match, { type: msg.type, player: pid, cardIds: msg.cardIds });
    if (!result.ok) return this.send(ws, { type: 'error', code: result.error });
    data.match = result.state;
    await this.commit(data, result.events);
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
  }

  /** Fires for bot moves, turn timeouts and the pause between rounds. */
  override async alarm(): Promise<void> {
    const data = await this.load();
    if (!data) return;
    const { match } = data;
    let result: Result | null = null;
    if (match.phase === 'roundEnd') {
      result = startNextRound(match, rng);
    } else if (match.phase === 'play' || match.phase === 'exchange') {
      const actor =
        match.phase === 'play'
          ? match.turn
          : (match.pendingGives.find((g) => this.isBot(data, g.from)) ?? match.pendingGives[0])?.from;
      // A human who ran out of time is played by the bot logic for this one move.
      const action = actor ? chooseBotAction(match, actor) : null;
      result = action ? applyAction(match, action) : null;
    }
    if (!result?.ok) return;
    data.match = result.state;
    await this.commit(data, result.events);
  }

  private isBot(data: TableData, id: PlayerId): boolean {
    return data.seats.some((s) => s.id === id && s.bot);
  }

  private async commit(data: TableData, events: GameEvent[]): Promise<void> {
    await this.schedule(data);
    for (const ws of this.ctx.getWebSockets()) this.sendState(ws, data, events);
  }

  private async schedule(data: TableData): Promise<void> {
    const { match } = data;
    let delay: number | null = null;
    let visible = false;
    if (match.phase === 'play' && match.turn) {
      const bot = this.isBot(data, match.turn);
      delay = bot ? BOT_DELAY_MS : TURN_TIME_MS;
      visible = !bot;
    } else if (match.phase === 'exchange') {
      const bot = match.pendingGives.some((g) => this.isBot(data, g.from));
      delay = bot ? BOT_DELAY_MS : TURN_TIME_MS;
      visible = !bot;
    } else if (match.phase === 'roundEnd') {
      delay = ROUND_PAUSE_MS;
      visible = true;
    }
    const at = delay === null ? null : Date.now() + delay;
    data.deadline = visible ? at : null;
    await this.ctx.storage.put('table', data);
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  private sendState(ws: WebSocket, data: TableData, events: GameEvent[]): void {
    const pid = (ws.deserializeAttachment() as { pid?: PlayerId } | null)?.pid;
    if (!pid) return;
    this.send(ws, {
      type: 'state',
      view: viewFor(data.match, pid),
      seats: data.seats,
      deadline: data.deadline,
      events,
      standings: data.match.phase === 'matchEnd' ? standings(data.match) : null,
    });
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
  if (type === 'pass' || type === 'next' || type === 'rematch') return { type };
  if (type === 'play' || type === 'give') {
    if (!Array.isArray(cardIds) || cardIds.length > 4) return null;
    if (!cardIds.every((id): id is string => typeof id === 'string')) return null;
    return { type, cardIds };
  }
  return null;
}
