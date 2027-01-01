/**
 * Texas Hold'em tables. One Durable Object per table holds the authoritative sit and go and talks
 * to the players over WebSockets, the same way the Tycoon tables do: signed tickets, a room before
 * the match, alarms for everything the server does on its own, a signed report at the end.
 *
 * Chips here are table chips of one match. Nothing is taken from or paid to an account.
 * Computer players are fair: they decide from their own view of the table and nothing else.
 */
import { DurableObject } from 'cloudflare:workers';
import {
  applyAction,
  botStyleFor,
  chooseAction,
  createMatch,
  shuffle,
  standings,
  startHand,
  timeoutAction,
  viewFor,
  type Action,
  type GameEvent,
  type MatchState,
  type PlayerId,
  type PlayerView,
  type Result,
  type Rng,
} from '@tycoon/holdem';
import {
  CLOSE_BAD_TICKET,
  CLOSE_NO_SEAT,
  CLOSE_REPLACED,
  EMOTE_INTERVAL_MS,
  HOLDEM_MAX_SEATS,
  HOLDEM_MIN_SEATS,
  RANKED_HOLDEM_SETTINGS,
  TABLE_ID_PATTERN,
  cleanHoldemSettings,
  cleanLook,
  cleanName,
  emptyHoldemStats,
  holdemAction,
  holdemEngineSettings,
  parseHoldemClientMessage,
  parseHoldemMode,
  parseHoldemSettings,
  signToken,
  tallyHoldemStats,
  verifyToken,
  type Emote,
  type HoldemMatchStats,
  type HoldemMode,
  type HoldemSeat,
  type HoldemServerMessage,
  type HoldemSettleCall,
  type HoldemSettleResult,
  type HoldemTableSettings,
  type Look,
  type RatingChange,
  type RejectReason,
  type TicketPayload,
  type Visibility,
} from '@tycoon/protocol';
import { planReveal, stagedState, type Reveal } from './holdem-reveal';

export interface HoldemEnv {
  HOLDEM: DurableObjectNamespace<HoldemTable>;
  HOLDEM_LOBBY: DurableObjectNamespace<HoldemLobby>;
  /** Shared with the web app; signs tickets and match reports. */
  TICKET_SECRET?: string;
  /** Base URL of the web app. Without it no match is recorded. */
  WEB_ORIGIN?: string;
}

interface Person {
  id: PlayerId;
  name: string;
  /** Equipped cosmetics from the player's latest ticket; computer players have none. */
  look?: Look;
}

interface HoldemData {
  id: string;
  visibility: Visibility;
  mode: HoldemMode;
  settings: HoldemTableSettings;
  hostId: PlayerId;
  humans: Person[];
  /** Computer players: in a friends room the ones the host seated, otherwise set when the match starts. */
  bots: Person[];
  match: MatchState | null;
  matchId: string | null;
  reveal: Reveal | null;
  /** True once the finished match is recorded by the web app (or there is nothing to record). */
  settled: boolean;
  /** Rating changes of the settled ranked match. */
  rating: Record<PlayerId, RatingChange> | null;
  deadline: number | null;
  /** Public tables start on their own a little after the last player joined. */
  autoStartAt: number | null;
  openedAt: number;
  /** When the game state last changed; timers count from here, so reconnecting cannot reset them. */
  clock: number;
  /** When the pending alarm is meant to fire. */
  alarmAt: number | null;
  settleAttempts: number;
  /** Players who left the running match for good: checked or folded at once until the blinds take the stack. */
  left: PlayerId[];
  /** Players sitting out or timed out: checked or folded after a moment, until they are back. */
  away: PlayerId[];
  /** Since when no human has been connected, if so. */
  emptySince: number | null;
  /** Seed and thinking time of the computer player on turn; fixed per decision so a reconnect changes neither. */
  botSeed: number;
  botDelay: number;
  stats: Record<PlayerId, HoldemMatchStats>;
}

/** How long a disconnected player's turn waits for them to come back. */
const AWAY_GRACE_MS = 10_000;
/** A player who sits out is checked or folded this quickly. */
const AWAY_DELAY_MS = 1_500;
const LEFT_DELAY_MS = 500;
const FAST_DELAY_MS = 150;
/** Pause after a hand before the next one is dealt: longer when there were cards to read. */
const HAND_PAUSE_MS = 3_000;
const SHOWDOWN_PAUSE_MS = 6_000;
/** Between the stages of an all-in runout. */
const REVEAL_STEP_MS = 1_800;
const AUTO_START_MS = 12_000;
/** New joiners cannot push a public table's start back further than this. */
const AUTO_START_MAX_MS = 40_000;
const SETTLE_RETRY_MS = 5_000;
const SETTLE_RETRY_MAX_MS = 5 * 60_000;
const EMPTY_TABLE_TTL_MS = 60_000;
/** A solo report that takes longer is given up on; the table must not hang on it. */
const SOLO_REPORT_TIMEOUT_MS = 4_000;
/** A settle call that takes longer is tried again later; the standings do not wait on a web app that hangs. */
const SETTLE_TIMEOUT_MS = 10_000;
const BOT_NAMES = ['Mika', 'Juno', 'Raban', 'Lior', 'Nele', 'Oskar', 'Tamsin'];
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const rng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 4294967296;
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };

/** Answers the Hold'em routes (`/holdem/quick`, `/holdem/<table id>`), or null for any other path. */
export async function routeHoldem(request: Request, env: HoldemEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/holdem/')) return null;
  if (url.pathname === '/holdem/quick') {
    const tableId = await env.HOLDEM_LOBBY.get(env.HOLDEM_LOBBY.idFromName('lobby')).quick();
    return Response.json({ tableId }, { headers: CORS });
  }
  const match = url.pathname.match(/^\/holdem\/([^/]+)$/);
  if (!match || !TABLE_ID_PATTERN.test(match[1]!)) return new Response('Not found', { status: 404 });
  return env.HOLDEM.get(env.HOLDEM.idFromName(match[1]!)).fetch(request);
}

/** Keeps track of ranked Hold'em tables that still have a free seat. */
export class HoldemLobby extends DurableObject<HoldemEnv> {
  private async open(): Promise<Record<string, { humans: number; at: number }>> {
    return (await this.ctx.storage.get('open')) ?? {};
  }

  /** Called by tables whenever their state changes; `humans: 0` removes the table. */
  async report(id: string, humans: number): Promise<void> {
    const open = await this.open();
    if (humans > 0) open[id] = { humans, at: Date.now() };
    else if (id in open) delete open[id];
    else return;
    await this.ctx.storage.put('open', open);
  }

  /** Returns an open table, preferring the fullest one, or a fresh id. */
  async quick(): Promise<string> {
    const open = await this.open();
    const fresh = Date.now() - 2 * 60_000;
    const stale = Object.keys(open).filter((id) => open[id]!.at <= fresh);
    if (stale.length) {
      for (const id of stale) delete open[id];
      await this.ctx.storage.put('open', open);
    }
    const best = Object.entries(open)
      .filter(([, t]) => t.humans < RANKED_HOLDEM_SETTINGS.seats && t.at > fresh)
      .sort((a, b) => b[1].humans - a[1].humans)[0];
    if (best) return best[0];
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  }
}

/** Survives hibernation with the socket. */
interface Attachment {
  pid?: PlayerId;
  /** When this connection last sent an emote. */
  emoteAt?: number;
}

const attachmentOf = (ws: WebSocket): Attachment => (ws.deserializeAttachment() as Attachment | null) ?? {};
const pidOf = (ws: WebSocket): PlayerId | undefined => attachmentOf(ws).pid;

function clampInt(value: string | null, min: number, max: number, fallback: number): number {
  const n = value === null || value === '' ? NaN : Number(value);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** One instance per table. */
export class HoldemTable extends DurableObject<HoldemEnv> {
  private data: HoldemData | null = null;

  private async load(): Promise<HoldemData | null> {
    if (!this.data) this.data = (await this.ctx.storage.get<HoldemData>('table')) ?? null;
    return this.data;
  }

  /**
   * Does what the pending alarm is due to do. Every connect and every message sets the alarm anew,
   * so a client that keeps sending could otherwise hold back a timer that has already run out.
   */
  private async catchUp(): Promise<void> {
    const data = await this.load();
    if (data?.alarmAt != null && Date.now() >= data.alarmAt) await this.alarm();
  }

  // ---- connections --------------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const url = new URL(request.url);
    const tableId = url.pathname.split('/').pop()!;
    const secret = this.env.TICKET_SECRET;
    const ticket = secret ? await verifyToken<TicketPayload>(url.searchParams.get('ticket'), secret, 'ticket') : null;
    if (!ticket || ticket.table !== tableId || typeof ticket.pid !== 'string' || !ticket.pid) {
      return this.reject('badTicket', CLOSE_BAD_TICKET);
    }
    const pid = ticket.pid;
    const name = cleanName(ticket.name);
    const look = cleanLook(ticket.look) ?? undefined;

    await this.catchUp();
    let data = await this.load();
    const now = Date.now();
    if (!data) {
      // The table's settings are fixed by whoever opens it.
      const query = url.searchParams;
      const mode = parseHoldemMode(query.get('mode'));
      const visibility: Visibility = mode === 'ranked' ? 'public' : 'private';
      const settings = mode === 'ranked' ? cleanHoldemSettings(RANKED_HOLDEM_SETTINGS) : parseHoldemSettings(query);
      // `bots` asks for a number of computer players: in solo it sets the table size,
      // in a friends room it seats that many before anybody joins.
      let bots = 0;
      if (mode === 'solo') {
        bots = clampInt(query.get('bots'), 1, HOLDEM_MAX_SEATS - 1, settings.seats - 1);
        settings.seats = bots + 1;
      } else if (mode === 'friends') {
        bots = clampInt(query.get('bots'), 0, settings.seats - 1, 0);
      }
      data = {
        id: tableId,
        visibility,
        mode,
        settings,
        hostId: pid,
        humans: [{ id: pid, name, look }],
        bots: [],
        match: null,
        matchId: null,
        reveal: null,
        settled: false,
        rating: null,
        deadline: null,
        autoStartAt: visibility === 'public' ? now + AUTO_START_MS : null,
        openedAt: now,
        clock: now,
        alarmAt: null,
        settleAttempts: 0,
        left: [],
        away: [],
        emptySince: null,
        botSeed: 0,
        botDelay: 0,
        stats: {},
      };
      if (mode === 'friends') for (let i = 0; i < bots; i++) this.addBot(data);
      this.data = data;
    } else {
      const seat = data.humans.find((h) => h.id === pid);
      if (seat) {
        seat.name = name;
        seat.look = look;
      }
      // A solo table belongs to the player who opened it.
      else if (data.mode === 'solo') return this.reject('full', CLOSE_NO_SEAT);
      else if (data.match) return this.reject('inProgress', CLOSE_NO_SEAT);
      else if (data.humans.length >= data.settings.seats) return this.reject('full', CLOSE_NO_SEAT);
      else {
        // A person takes the seat of a computer player when the room is full of them.
        while (data.humans.length + data.bots.length >= data.settings.seats) data.bots.pop();
        data.humans.push({ id: pid, name, look });
        if (data.visibility === 'public') {
          data.autoStartAt = Math.min(now + AUTO_START_MS, Math.max(data.openedAt + AUTO_START_MAX_MS, now + 1000));
        }
      }
    }

    // One connection per player: a second tab takes over.
    for (const old of this.ctx.getWebSockets()) {
      if (pidOf(old) !== pid) continue;
      this.send(old, { type: 'rejected', reason: 'replaced' });
      old.close(CLOSE_REPLACED, 'replaced');
    }

    // Coming back is allowed: the player takes the seat over again.
    data.left = data.left.filter((id) => id !== pid);
    data.away = data.away.filter((id) => id !== pid);

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ pid } satisfies Attachment);

    // Solo has no room phase; quick play starts as soon as the table is full.
    const startNow = data.mode === 'solo' || (data.visibility === 'public' && data.humans.length >= data.settings.seats);
    if (!data.match && startNow) {
      await this.start(data);
    } else {
      await this.afterChange(data, []);
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private reject(reason: RejectReason, code: number): Response {
    const pair = new WebSocketPair();
    pair[1].accept();
    pair[1].send(JSON.stringify({ type: 'rejected', reason } satisfies HoldemServerMessage));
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
    } else if (data.hostId === pid) {
      // The host left mid-match: somebody who is still here takes over.
      const here = this.connected(ws);
      const next = data.humans.find((h) => here.has(h.id));
      if (next) data.hostId = next.id;
    }
    await this.afterChange(data, [], ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011);
  }

  // ---- messages -----------------------------------------------------------

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    await this.catchUp();
    const data = await this.load();
    const pid = pidOf(ws);
    const msg = typeof raw === 'string' ? parseHoldemClientMessage(raw) : null;
    if (!data || !pid || !msg) return this.send(ws, { type: 'error', code: 'badMessage' });

    if (msg.type === 'emote') return this.emote(data, ws, pid, msg.emote);

    if (msg.type === 'start' || msg.type === 'addBot' || msg.type === 'removeBot') {
      if (data.match) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      if (pid !== data.hostId) return this.send(ws, { type: 'error', code: 'notHost' });
      if (msg.type === 'start') return this.start(data);
      // Only a friends room seats computer players by hand.
      const changed = data.mode === 'friends' && (msg.type === 'addBot' ? this.addBot(data) : data.bots.pop() !== undefined);
      if (!changed) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      return this.afterChange(data, []);
    }

    if (msg.type === 'leave') {
      // In the room, closing the connection already frees the seat.
      if (data.match && (data.reveal || data.match.phase !== 'matchEnd') && !data.left.includes(pid)) data.left.push(pid);
      await this.ctx.storage.put('table', data);
      return this.webSocketClose(ws, 1000);
    }

    if (msg.type === 'sitOut' || msg.type === 'sitIn') {
      const without = data.away.filter((id) => id !== pid);
      data.away = msg.type === 'sitOut' ? [...without, pid] : without;
      return this.afterChange(data, []);
    }

    const match = data.match;
    if (!match) return this.send(ws, { type: 'error', code: 'wrongPhase' });

    if (msg.type === 'rematch') {
      if (data.reveal || match.phase !== 'matchEnd' || !data.settled) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      // Back to the room; players who already left lose their seat.
      const here = this.connected();
      if (pid !== data.hostId && here.has(data.hostId)) return this.send(ws, { type: 'error', code: 'notHost' });
      data.hostId = pid;
      data.humans = data.humans.filter((h) => here.has(h.id));
      // A friends room keeps the computer players its host seated.
      if (data.mode !== 'friends') data.bots = [];
      data.left = [];
      data.away = [];
      data.match = null;
      data.matchId = null;
      data.rating = null;
      data.settled = false;
      data.settleAttempts = 0;
      data.openedAt = data.clock = Date.now();
      data.autoStartAt = data.visibility === 'public' ? Date.now() + AUTO_START_MS : null;
      // Solo goes straight into the next match with the same settings.
      if (data.mode === 'solo') return this.start(data);
      return this.afterChange(data, []);
    }

    // What is left is a decision at the table. During a runout the hand is already over.
    if (data.reveal) return this.send(ws, { type: 'error', code: 'wrongPhase' });
    const result = applyAction(match, pid, holdemAction(msg));
    if (!result.ok) return this.send(ws, { type: 'error', code: result.error });
    // Whoever acts is at the table.
    data.away = data.away.filter((id) => id !== pid);
    await this.advance(data, result);
  }

  // ---- match lifecycle ----------------------------------------------------

  /** Seats one more computer player if there is room. */
  private addBot(data: HoldemData): boolean {
    if (data.humans.length + data.bots.length >= data.settings.seats) return false;
    for (let i = 0; i < BOT_NAMES.length; i++) {
      const id = `bot-${i + 1}`;
      if (data.bots.some((b) => b.id === id)) continue;
      data.bots.push({ id, name: BOT_NAMES[i]! });
      return true;
    }
    return false;
  }

  private async start(data: HoldemData): Promise<void> {
    if (data.match) return;
    // Solo and ranked fill every seat; a friends room plays with whoever its host seated.
    if (data.mode !== 'friends') {
      data.bots = [];
      while (this.addBot(data));
    }
    // Nobody plays alone.
    if (data.humans.length + data.bots.length < HOLDEM_MIN_SEATS) this.addBot(data);
    const players = [...data.humans, ...data.bots].map((p) => p.id);
    data.left = [];
    data.away = [];
    data.stats = Object.fromEntries(data.humans.map((h) => [h.id, emptyHoldemStats()]));
    data.matchId = crypto.randomUUID();
    data.reveal = null;
    data.settled = false;
    data.settleAttempts = 0;
    data.rating = null;
    data.autoStartAt = null;
    data.match = createMatch(holdemEngineSettings(data.settings), shuffle(players, rng), rng);
    const first = startHand(data.match, rng);
    if (first.ok) return this.advance(data, first);
    data.clock = Date.now();
    await this.afterChange(data, []);
  }

  /** Takes over the engine's next state. A runout is shown in stages before its result counts. */
  private async advance(data: HoldemData, result: Extract<Result, { ok: true }>): Promise<void> {
    const before = data.match;
    data.match = result.state;
    data.clock = Date.now();
    data.reveal = planReveal(result.state, result.events, before?.lastHand ?? null);
    if (data.reveal) return this.afterChange(data, data.reveal.stages[0]!.events);
    await this.finish(data, result.events, result.events);
  }

  /** The state is out in the open: count it, settle a finished match, tell everybody. */
  private async finish(data: HoldemData, all: GameEvent[], unseen: GameEvent[]): Promise<void> {
    const match = data.match!;
    tallyHoldemStats(data.stats, all);
    const turn = match.phase === 'betting' && match.hand && match.hand.turn !== null ? match.seats[match.hand.turn]!.id : null;
    if (turn && data.bots.some((b) => b.id === turn)) {
      // Decided now so the thinking time fits the decision: a fold comes quicker.
      data.botSeed = randomSeed();
      const action = chooseAction(viewFor(match, turn), data.botSeed, botStyleFor(turn));
      data.botDelay = Math.round(action.type === 'fold' ? 600 + rng() * 500 : 1100 + rng() * 1300);
    }
    if (match.phase === 'matchEnd') await this.settle(data);
    await this.afterChange(data, unseen);
    this.botEmote(data, all);
  }

  /** The next stage of a runout, or its result after the last one. */
  private async stepReveal(data: HoldemData, reveal: Reveal): Promise<void> {
    data.clock = Date.now();
    reveal.step += 1;
    const stage = reveal.stages[reveal.step];
    if (stage) return this.afterChange(data, stage.events);
    data.reveal = null;
    await this.finish(data, [...reveal.stages.flatMap((s) => s.events), ...reveal.tail], reveal.tail);
  }

  /**
   * Reports a finished match to the web app, which records it and, for a ranked match, changes the
   * Hold'em rating. No chips are involved. Safe to repeat: the web app is idempotent per match id.
   */
  private async settle(data: HoldemData): Promise<void> {
    if (data.settled || !data.match || !data.matchId) return;
    if (!this.env.WEB_ORIGIN) {
      data.settled = true;
      return;
    }
    const call: HoldemSettleCall = {
      kind: 'holdemSettle',
      matchId: data.matchId,
      tableId: data.id,
      mode: data.mode,
      standings: standings(data.match),
      bots: data.bots.map((b) => b.id),
      hands: data.match.handNo,
      stats: Object.fromEntries(data.humans.map((h) => [h.id, data.stats[h.id] ?? emptyHoldemStats()])),
    };
    if (data.mode === 'solo') {
      // Nothing depends on a solo report, so one retry is all it gets; the table never waits on it.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const result = await this.callWeb(call, SOLO_REPORT_TIMEOUT_MS);
          if (!result.ok) console.error('holdem solo: rejected', result.error);
          break;
        } catch (error) {
          console.error('holdem solo: report failed', error);
        }
      }
      data.settled = true;
      return;
    }
    try {
      const result = await this.callWeb(call, SETTLE_TIMEOUT_MS);
      if (result.ok) data.rating = data.mode === 'ranked' ? (result.rating ?? null) : null;
      // Refused for good: the match goes unrecorded, and asking again would not change that.
      else console.error('holdem settle: rejected', result.error);
      data.settled = true;
    } catch (error) {
      // Leave unsettled; the alarm retries with growing pauses.
      data.settleAttempts += 1;
      console.error('holdem settle: web app call failed', error);
    }
  }

  private async callWeb(call: HoldemSettleCall, timeoutMs?: number): Promise<HoldemSettleResult> {
    const secret = this.env.TICKET_SECRET;
    if (!secret || !this.env.WEB_ORIGIN) throw new Error('Web app not configured');
    const exp = Math.floor(Date.now() / 1000) + 30;
    let token = await signToken({ ...call, exp }, secret, 'match');
    // The web app reads tokens up to 2000 characters. The stats are the part that can go.
    if (token.length > 2000) token = await signToken({ ...call, stats: undefined, exp }, secret, 'match');
    const response = await fetch(`${this.env.WEB_ORIGIN}/api/internal/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: token,
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!response.ok) throw new Error(`Web app answered ${response.status}`);
    return (await response.json()) as HoldemSettleResult;
  }

  /** Fires for computer players, turn timeouts, runout stages, the next hand, auto start, settle retries and cleanup. */
  override async alarm(): Promise<void> {
    const data = await this.load();
    if (!data) return;
    // An alarm that was already queued when a move rescheduled it must not act early.
    if (data.alarmAt && Date.now() < data.alarmAt - 250) {
      await this.ctx.storage.setAlarm(data.alarmAt);
      return;
    }
    // Taken: whatever happens below sets the next one. A message arriving meanwhile must not run this twice.
    data.alarmAt = null;
    const here = this.connected();
    const match = data.match;

    if (!match) {
      if (here.size === 0) return this.destroy(data);
      if (data.visibility === 'public') return this.start(data);
      return;
    }
    if (data.reveal) return this.stepReveal(data, data.reveal);
    if (match.phase === 'matchEnd') {
      if (!data.settled) {
        await this.settle(data);
        return this.afterChange(data, []);
      }
      if (here.size === 0) return this.destroy(data);
      return;
    }

    let result: Result | null = null;
    if (match.phase !== 'betting') {
      result = startHand(match, rng);
    } else if (match.hand && match.hand.turn !== null) {
      const actor = match.seats[match.hand.turn]!.id;
      let action: Action | null = null;
      if (data.bots.some((b) => b.id === actor)) {
        action = chooseAction(viewFor(match, actor), data.botSeed, botStyleFor(actor));
      } else if (!data.left.includes(actor) && !data.away.includes(actor)) {
        // Out of time or gone: from now on this seat is checked or folded quickly, until the player is back.
        data.away.push(actor);
      }
      result = action ? applyAction(match, actor, action) : null;
      if (!result?.ok) {
        const fallback = timeoutAction(match, actor);
        result = fallback ? applyAction(match, actor, fallback) : null;
      }
    }
    if (result?.ok) await this.advance(data, result);
  }

  // ---- helpers ------------------------------------------------------------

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

  /** People and computer players, in seat order once the match runs. */
  private seats(data: HoldemData, here: Set<PlayerId>): HoldemSeat[] {
    const humans = data.humans.map(
      (h): HoldemSeat => ({
        ...h,
        bot: false,
        connected: here.has(h.id),
        away: data.away.includes(h.id) || data.left.includes(h.id),
      }),
    );
    const all = [...humans, ...data.bots.map((b): HoldemSeat => ({ ...b, bot: true, connected: true, away: false }))];
    if (!data.match) return all;
    const order = data.match.seats.map((s) => s.id);
    return all.filter((s) => order.includes(s.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }

  private async afterChange(data: HoldemData, events: GameEvent[], closing?: WebSocket): Promise<void> {
    const here = this.connected(closing);
    await this.schedule(data, here);
    const seats = this.seats(data, here);
    // During a runout everybody sees the stage that is on, never the finished hand behind it.
    const stage = data.reveal?.stages[data.reveal.step];
    const shown = data.match && data.reveal && stage ? stagedState(data.match, stage.board, data.reveal.lastHand) : data.match;
    for (const ws of this.ctx.getWebSockets()) {
      const pid = pidOf(ws);
      if (ws === closing || !pid) continue;
      const info = {
        game: 'holdem' as const,
        tableId: data.id,
        visibility: data.visibility,
        mode: data.mode,
        settings: data.settings,
        hostId: data.hostId,
        seats,
        deadline: data.deadline,
      };
      if (shown) {
        const view: PlayerView = viewFor(shown, pid);
        this.send(ws, {
          type: 'state',
          ...info,
          view,
          events,
          standings: shown.phase === 'matchEnd' ? standings(shown) : null,
          rating: shown.phase === 'matchEnd' ? data.rating : null,
        });
      } else {
        this.send(ws, { type: 'lobby', ...info, you: pid });
      }
    }
    const open = data.visibility === 'public' && !data.match && data.humans.length < data.settings.seats;
    await this.reportToLobby(data, open ? data.humans.length : 0);
  }

  // ---- emotes -------------------------------------------------------------

  /** Relays a reaction to everybody at the table. Touches neither the stored table nor any timer. */
  private emote(data: HoldemData, ws: WebSocket, pid: PlayerId, emote: Emote): void {
    if (!data.humans.some((h) => h.id === pid)) return;
    const attachment = attachmentOf(ws);
    const now = Date.now();
    // Too many at once are dropped without a word.
    if (attachment.emoteAt && now - attachment.emoteAt < EMOTE_INTERVAL_MS) return;
    ws.serializeAttachment({ ...attachment, emoteAt: now } satisfies Attachment);
    this.broadcast({ type: 'emote', from: pid, emote });
  }

  /** Computer players react now and then, to real events only and with one voice at most. */
  private botEmote(data: HoldemData, events: GameEvent[]): void {
    if (data.bots.length === 0) return;
    const isBot = (id: PlayerId) => data.bots.some((b) => b.id === id);
    const pick = (list: Person[]) => list[Math.floor(rng() * list.length)]?.id;
    const busted = events.find((e) => e.type === 'busted' && isBot(e.player));
    const ended = events.find((e) => e.type === 'handEnded');
    const bigWinner =
      ended?.type === 'handEnded'
        ? ended.result.pots.flatMap((p) => p.winners).find((w) => !isBot(w.player) && w.amount >= data.settings.startingStack)
        : undefined;

    let from: PlayerId | undefined;
    let emote: Emote | undefined;
    if (events.some((e) => e.type === 'matchEnded')) [from, emote] = [pick(data.bots), 'gg'];
    else if (busted?.type === 'busted') [from, emote] = [busted.player, 'gg'];
    else if (bigWinner && rng() < 0.5) [from, emote] = [pick(data.bots), 'nice'];
    if (from && emote) this.broadcast({ type: 'emote', from, emote });
  }

  private broadcast(message: HoldemServerMessage): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState === 1 && pidOf(ws)) this.send(ws, message);
    }
  }

  private async reportToLobby(data: HoldemData, humans: number): Promise<void> {
    if (data.visibility !== 'public') return;
    try {
      await this.env.HOLDEM_LOBBY.get(this.env.HOLDEM_LOBBY.idFromName('lobby')).report(data.id, humans);
    } catch (error) {
      console.error('holdem lobby report failed', error);
    }
  }

  private async schedule(data: HoldemData, here: Set<PlayerId>): Promise<void> {
    const match = data.match;
    const now = Date.now();
    // Timers run from the last change of the game itself, not from the last connect, disconnect or
    // message: nothing a client sends moves them. A time already past fires at once.
    const due = (ms: number) => data.clock + ms;
    let at: number | null = null;
    let visible = false;
    if (here.size === 0) data.emptySince ??= now;
    else data.emptySince = null;
    // Nobody is here. Wait a moment in case it was just a reload; after that, play the match
    // out quickly so the result gets recorded.
    const deserted = here.size === 0 && now >= (data.emptySince ?? now) + AWAY_GRACE_MS - 50;
    const unwatched = (ms: number) => (deserted ? now + FAST_DELAY_MS : Math.min(due(ms), data.emptySince! + AWAY_GRACE_MS));

    if (!match) {
      if (data.visibility === 'public' && data.autoStartAt) {
        at = data.autoStartAt;
        visible = true;
      }
    } else if (data.reveal) {
      at = here.size === 0 ? unwatched(REVEAL_STEP_MS) : due(REVEAL_STEP_MS);
    } else if (match.phase === 'matchEnd') {
      if (!data.settled) {
        at = now + Math.min(SETTLE_RETRY_MAX_MS, SETTLE_RETRY_MS * 2 ** Math.min(data.settleAttempts, 10));
        // A retry that is already waiting is not pushed back.
        if (data.alarmAt !== null && data.alarmAt > now) at = Math.min(at, data.alarmAt);
      }
      else if (here.size === 0) at = now + EMPTY_TABLE_TTL_MS;
    } else if (match.phase !== 'betting') {
      const pause = match.lastHand && match.lastHand.shown.length > 0 ? SHOWDOWN_PAUSE_MS : HAND_PAUSE_MS;
      if (here.size === 0) at = unwatched(pause);
      else [at, visible] = [due(pause), true];
    } else if (match.hand && match.hand.turn !== null) {
      const actor = match.seats[match.hand.turn]!.id;
      const turnMs = data.settings.turnSeconds * 1000;
      if (data.left.includes(actor)) at = due(LEFT_DELAY_MS);
      else if (here.size === 0) at = unwatched(data.bots.some((b) => b.id === actor) ? data.botDelay : turnMs);
      else if (data.bots.some((b) => b.id === actor)) at = due(data.botDelay);
      else if (data.away.includes(actor)) at = due(AWAY_DELAY_MS);
      else if (here.has(actor)) [at, visible] = [due(turnMs), true];
      else at = Math.min(due(turnMs), now + AWAY_GRACE_MS);
    }

    data.deadline = visible ? at : null;
    data.alarmAt = at;
    await this.ctx.storage.put('table', data);
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  private async destroy(data: HoldemData): Promise<void> {
    // Forget the table first: the calls below let other requests in, and a player
    // arriving meanwhile must find a clean slate rather than a table about to vanish.
    this.data = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.reportToLobby(data, 0);
  }

  private send(ws: WebSocket, message: HoldemServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Socket went away; the client reconnects and gets a fresh state.
    }
  }
}
