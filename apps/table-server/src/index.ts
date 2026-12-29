import { DurableObject } from 'cloudflare:workers';
import {
  JOKER_RANK,
  applyAction,
  chooseBotAction,
  createMatch,
  shuffle,
  standings,
  startNextRound,
  viewFor,
  type BotLevel,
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
  EMOTES,
  EMOTE_INTERVAL_MS,
  MAX_SEATS,
  STAKES,
  MATCH_STAT_MAX,
  TABLE_ID_PATTERN,
  cleanLook,
  cleanName,
  emptyStats,
  parseLevel,
  parseMode,
  parseRounds,
  parseStake,
  signToken,
  verifyToken,
  type ClientMessage,
  type Emote,
  type Look,
  type MatchCall,
  type MatchCallResult,
  type MatchStats,
  type Mode,
  type RatingChange,
  type RejectReason,
  type Rounds,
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
  /** Equipped cosmetics from the player's latest ticket; bots have none. */
  look?: Look;
}

interface TableData {
  id: string;
  visibility: Visibility;
  stake: Stake;
  mode: Mode;
  rounds: Rounds;
  /** Strength of the bots at this table. */
  level: BotLevel;
  hostId: PlayerId;
  humans: Person[];
  bots: Person[];
  match: MatchState | null;
  matchId: string | null;
  /** True once the chips for the finished match are booked (or there is nothing to book). */
  settled: boolean;
  net: Record<PlayerId, number> | null;
  /** Rating changes of the settled ranked match. */
  rating: Record<PlayerId, RatingChange> | null;
  deadline: number | null;
  /** Public tables start on their own a little after the last player joined. */
  autoStartAt: number | null;
  openedAt: number;
  /** When the game state last changed; turn timers count from here, so reconnecting cannot reset them. */
  clock: number;
  /** When the pending alarm is meant to fire. */
  alarmAt: number | null;
  /** Match ids whose antes may have been debited without a match to show for it. */
  refunds: string[];
  settleAttempts: number;
  /** Players who left the running match on purpose; bot logic plays for them without waiting. */
  left: string[];
  /** Since when no human has been connected, if so. */
  emptySince: number | null;
  /** What each human did in the running match; sent along when it is settled, for goals. */
  stats: Record<PlayerId, MatchStats>;
}

const BOT_DELAY_MS = 1100;
/** How long a disconnected player's turn waits for them to come back. */
const AWAY_GRACE_MS = 10_000;
const FAST_DELAY_MS = 150;
const TURN_TIME_MS = 30_000;
const ROUND_PAUSE_MS = 15_000;
const AUTO_START_MS = 15_000;
/** New joiners cannot push a public table's start back further than this. */
const AUTO_START_MAX_MS = 45_000;
const SETTLE_RETRY_MS = 5_000;
const SETTLE_RETRY_MAX_MS = 5 * 60_000;
const EMPTY_TABLE_TTL_MS = 60_000;
/** A solo report that takes longer is given up on; the table must not hang on it. */
const SOLO_REPORT_TIMEOUT_MS = 4_000;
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
    const stale = Object.keys(open).filter((id) => open[id]!.at <= fresh);
    if (stale.length) {
      for (const id of stale) delete open[id];
      await this.ctx.storage.put('open', open);
    }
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

/** Survives hibernation with the socket. */
interface Attachment {
  pid?: PlayerId;
  /** When this connection last sent an emote. */
  emoteAt?: number;
}

const attachmentOf = (ws: WebSocket): Attachment => (ws.deserializeAttachment() as Attachment | null) ?? {};
const pidOf = (ws: WebSocket): PlayerId | undefined => attachmentOf(ws).pid;

/** One instance per table. Holds the authoritative match and talks to players over WebSockets. */
export class Table extends DurableObject<Env> {
  private data: TableData | null = null;
  /** True while the antes are being debited; the seating must not change during that call. */
  private starting = false;

  private async load(): Promise<TableData | null> {
    if (!this.data) {
      const stored = await this.ctx.storage.get<TableData>('table');
      // Defaults keep tables readable that were stored by an older version.
      this.data = stored
        ? {
            ...stored,
            refunds: stored.refunds ?? [],
            settleAttempts: stored.settleAttempts ?? 0,
            clock: stored.clock ?? Date.now(),
            openedAt: stored.openedAt ?? Date.now(),
            alarmAt: stored.alarmAt ?? null,
            emptySince: stored.emptySince ?? null,
            left: stored.left ?? [],
            // Tables from before the game modes: public quick play became 'ranked', rooms 'friends'.
            mode: stored.mode ?? (stored.visibility === 'public' ? 'ranked' : 'friends'),
            rounds: stored.rounds ?? 3,
            level: stored.level ?? 'normal',
            rating: stored.rating ?? null,
            stats: stored.stats ?? {},
          }
        : null;
    }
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
    const ticket = secret ? await verifyToken<TicketPayload>(url.searchParams.get('ticket'), secret, 'ticket') : null;
    if (!ticket || ticket.table !== tableId || typeof ticket.pid !== 'string' || !ticket.pid) {
      return this.reject('badTicket', CLOSE_BAD_TICKET);
    }
    const pid = ticket.pid;
    const name = cleanName(ticket.name);
    // Ids are checked against the catalogue; a ticket from before looks existed carries none.
    const look = cleanLook(ticket.look) ?? undefined;

    let data = await this.load();
    // With chips enabled, nobody sits down at a table they cannot afford.
    const affords = (stake: Stake) => !this.env.WEB_ORIGIN || (typeof ticket.chips === 'number' && ticket.chips >= stake);
    const now = Date.now();
    if (!data) {
      // The table's settings are fixed by whoever opens it. `v` is the older way to ask for quick play.
      const query = url.searchParams;
      const mode: Mode = query.has('mode') ? parseMode(query.get('mode')) : query.get('v') === 'public' ? 'ranked' : 'friends';
      const visibility: Visibility = mode === 'ranked' ? 'public' : 'private';
      // Solo is played for fun only: no ante, so nothing to afford.
      const stake = mode === 'solo' ? STAKES[0] : parseStake(query.get('stake'));
      if (mode !== 'solo' && !affords(stake)) return this.reject('noChips', CLOSE_NO_SEAT);
      data = {
        id: tableId,
        visibility,
        stake,
        mode,
        rounds: mode === 'ranked' ? 3 : parseRounds(query.get('rounds')),
        level: mode === 'solo' ? parseLevel(query.get('level')) : 'normal',
        hostId: pid,
        humans: [{ id: pid, name, look }],
        bots: [],
        match: null,
        matchId: null,
        settled: false,
        net: null,
        rating: null,
        deadline: null,
        autoStartAt: visibility === 'public' ? now + AUTO_START_MS : null,
        openedAt: now,
        clock: now,
        alarmAt: null,
        refunds: [],
        settleAttempts: 0,
        emptySince: null,
        left: [],
        stats: {},
      };
      this.data = data;
    } else {
      const seat = data.humans.find((h) => h.id === pid);
      if (seat) {
        seat.name = name;
        seat.look = look;
      }
      // A solo table belongs to the player who opened it.
      else if (data.mode === 'solo') return this.reject('full', CLOSE_NO_SEAT);
      else if (data.match || this.starting) return this.reject('inProgress', CLOSE_NO_SEAT);
      else if (data.humans.length >= MAX_SEATS) return this.reject('full', CLOSE_NO_SEAT);
      else if (!affords(data.stake)) return this.reject('noChips', CLOSE_NO_SEAT);
      else {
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

    // Coming back after leaving is allowed: the player takes the seat over again.
    data.left = data.left.filter((id) => id !== pid);

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ pid } satisfies Attachment);

    // Solo has no room phase; quick play starts as soon as the table is full.
    const startNow = data.mode === 'solo' || (data.visibility === 'public' && data.humans.length === MAX_SEATS);
    if (!data.match && !this.starting && startNow) {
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

    if (!data.match && !this.starting) {
      // Leaving the room frees the seat.
      data.humans = data.humans.filter((h) => h.id !== pid);
      if (data.humans.length === 0) return this.destroy(data);
      if (data.hostId === pid) data.hostId = data.humans[0]!.id;
    } else if (data.hostId === pid) {
      // The host left mid-match: somebody who is still here takes over, so the table can be reopened later.
      const here = this.connected(ws);
      const next = data.humans.find((h) => here.has(h.id));
      if (next) data.hostId = next.id;
    }
    // While a start is in flight it reports the new state itself once it is done.
    if (this.starting) return;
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

    if (msg.type === 'emote') return this.emote(data, ws, pid, msg.emote);

    if (msg.type === 'start') {
      if (data.match) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      if (pid !== data.hostId) return this.send(ws, { type: 'error', code: 'notHost' });
      return this.start(data, ws);
    }

    if (msg.type === 'leave') {
      // In the room, closing the connection already frees the seat.
      if (data.match && data.match.phase !== 'matchEnd' && !data.left.includes(pid)) data.left.push(pid);
      await this.ctx.storage.put('table', data);
      return this.webSocketClose(ws, 1000);
    }

    const match = data.match;
    if (!match) return this.send(ws, { type: 'error', code: 'wrongPhase' });

    if (msg.type === 'rematch') {
      if (match.phase !== 'matchEnd' || !data.settled) return this.send(ws, { type: 'error', code: 'wrongPhase' });
      // Back to the room; players who already left lose their seat.
      const here = this.connected();
      if (pid !== data.hostId && here.has(data.hostId)) return this.send(ws, { type: 'error', code: 'notHost' });
      data.hostId = pid;
      data.humans = data.humans.filter((h) => here.has(h.id));
      data.bots = [];
      data.left = [];
      data.match = null;
      data.matchId = null;
      data.net = null;
      data.rating = null;
      data.settled = false;
      data.settleAttempts = 0;
      data.openedAt = data.clock = Date.now();
      data.autoStartAt = data.visibility === 'public' ? Date.now() + AUTO_START_MS : null;
      // Solo goes straight into the next match with the same settings.
      if (data.mode === 'solo') return this.start(data, ws);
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

  /**
   * Counts what the humans did, from the engine's events. A seat counts whoever moves its cards
   * (the player, or the bot logic covering a timeout or a lost connection), except after the
   * player left the match for good.
   */
  private countStats(data: TableData, events: GameEvent[]): void {
    const rules = data.match?.rules;
    const of = (id: PlayerId): MatchStats | null => {
      if (data.left.includes(id) || !data.humans.some((h) => h.id === id)) return null;
      return (data.stats[id] ??= emptyStats());
    };
    const add = (id: PlayerId, key: keyof MatchStats, n = 1) => {
      const stats = of(id);
      if (stats) stats[key] = Math.min(MATCH_STAT_MAX, stats[key] + n);
    };
    let last: PlayerId | null = null;
    for (const event of events) {
      if (event.type === 'played') {
        last = event.player;
        add(event.player, 'cardsPlayed', event.cards.length);
        add(event.player, 'jokersPlayed', event.cards.filter((c) => c.rank === JOKER_RANK).length);
        const eights =
          event.cards.some((c) => c.rank === 8) && event.cards.every((c) => c.rank === 8 || c.rank === JOKER_RANK);
        if (eights && rules?.eightStop) add(event.player, 'eightStops');
      } else if (event.type === 'wheelStop') {
        add(event.player, 'wheels');
      } else if (event.type === 'revolution') {
        if (last) add(last, 'revolutions');
      } else if (event.type === 'finished') {
        if (event.place === 1) add(event.player, 'finishedFirstRounds');
      } else if (event.type === 'roundEnded') {
        if (event.placement[0]) add(event.placement[0], 'roundsWon');
      }
    }
  }

  // ---- match lifecycle ----------------------------------------------------

  private async start(data: TableData, requester?: WebSocket): Promise<void> {
    // One start at a time: a second click or the auto-start alarm must not debit the antes again.
    if (this.starting || data.match) return;
    this.starting = true;
    try {
      await this.startLocked(data, requester);
    } finally {
      this.starting = false;
    }
  }

  private async startLocked(data: TableData, requester?: WebSocket): Promise<void> {
    await this.flushRefunds(data);
    const bots = BOT_NAMES.slice(0, MAX_SEATS - data.humans.length).map((name, i) => ({ id: `bot-${i + 1}`, name }));
    const players = [
      ...data.humans.map((h) => ({ id: h.id, bot: false })),
      ...bots.map((b) => ({ id: b.id, bot: true })),
    ];
    const matchId = crypto.randomUUID();
    /** Back to the room after a failed start. Returns false if nobody is left. */
    const backToRoom = (): boolean => {
      // Seats were frozen during the call; players who left meanwhile go now.
      const here = this.connected();
      data.humans = data.humans.filter((h) => here.has(h.id));
      if (data.humans.length === 0) return false;
      if (!here.has(data.hostId)) data.hostId = data.humans[0]!.id;
      const now = Date.now();
      data.openedAt = now;
      data.autoStartAt = data.visibility === 'public' ? now + AUTO_START_MS : null;
      return true;
    };

    if (this.playsForChips(data)) {
      // Until the debit is known to have produced a running match, this id is owed a refund.
      data.refunds.push(matchId);
      await this.ctx.storage.put('table', data);
      let result: MatchCallResult;
      try {
        result = await this.callWeb({
          kind: 'start',
          matchId,
          tableId: data.id,
          ante: data.stake,
          players,
          mode: data.mode === 'ranked' ? 'ranked' : 'friends',
        });
      } catch (error) {
        // Outcome unknown (the debit may have gone through): ask for the antes back.
        console.error('start: chips call failed', error);
        await this.flushRefunds(data);
        if (requester) this.send(requester, { type: 'error', code: 'chipsUnavailable' });
        return backToRoom() ? this.afterChange(data, []) : this.destroy(data);
      }
      data.refunds = data.refunds.filter((id) => id !== matchId);
      if (!result.ok) {
        // Nobody was debited.
        const broke = new Set(result.broke ?? []);
        if (broke.size === 0 && requester) this.send(requester, { type: 'error', code: 'chipsUnavailable' });
        for (const ws of this.ctx.getWebSockets()) {
          const id = pidOf(ws);
          if (!id || !broke.has(id)) continue;
          ws.serializeAttachment({});
          this.send(ws, { type: 'rejected', reason: 'noChips' });
          ws.close(CLOSE_NO_SEAT, 'noChips');
        }
        data.humans = data.humans.filter((h) => !broke.has(h.id));
        return backToRoom() ? this.afterChange(data, []) : this.destroy(data);
      }
    }

    data.bots = bots;
    data.left = [];
    data.stats = Object.fromEntries(data.humans.map((h) => [h.id, emptyStats()]));
    data.matchId = matchId;
    data.match = createMatch({ players: shuffle(players, rng).map((p) => p.id), rules: { rounds: data.rounds } }, rng);
    data.settled = false;
    data.settleAttempts = 0;
    data.net = null;
    data.rating = null;
    data.autoStartAt = null;
    data.clock = Date.now();
    // If everybody left while the antes were being debited, the bots play it out.
    const here = this.connected();
    if (!here.has(data.hostId)) data.hostId = data.humans.find((h) => here.has(h.id))?.id ?? data.hostId;
    await this.afterChange(data, []);
  }

  /** Asks the web app to give antes back for match ids that never became a settled match. Best effort. */
  private async flushRefunds(data: TableData): Promise<void> {
    if (!this.env.WEB_ORIGIN) data.refunds = [];
    for (const matchId of [...data.refunds]) {
      try {
        // Any answer settles it: refunded, or there was nothing to refund.
        await this.callWeb({ kind: 'refund', matchId });
        data.refunds = data.refunds.filter((id) => id !== matchId);
      } catch (error) {
        console.error('refund: chips call failed', error);
      }
    }
  }

  private async advance(data: TableData, result: Extract<Result, { ok: true }>): Promise<void> {
    data.match = result.state;
    data.clock = Date.now();
    this.countStats(data, result.events);
    if (result.state.phase === 'matchEnd') await this.settle(data);
    await this.afterChange(data, result.events);
    this.botEmote(data, result.events);
  }

  /** True if this table's matches are booked in the chips database. Solo never is. */
  private playsForChips(data: TableData): boolean {
    return Boolean(this.env.WEB_ORIGIN) && data.mode !== 'solo';
  }

  /** Books the chips for a finished match. Safe to repeat: the web app is idempotent per match id. */
  private async settle(data: TableData): Promise<void> {
    if (data.settled || !data.match || !data.matchId) return;
    if (!this.playsForChips(data)) {
      await this.reportSolo(data, data.match, data.matchId);
      data.settled = true;
      return;
    }
    try {
      const stats = Object.fromEntries(data.humans.map((h) => [h.id, data.stats[h.id] ?? emptyStats()]));
      const result = await this.callWeb({
        kind: 'settle',
        matchId: data.matchId,
        standings: standings(data.match),
        stats,
      });
      if (result.ok) {
        data.net = result.net ?? null;
        data.rating = data.mode === 'ranked' ? (result.rating ?? null) : null;
      } else if (result.error !== 'refunded') {
        // The result cannot be booked; give everybody their ante back rather than keep it.
        console.error('settle: rejected', result.error);
        data.refunds.push(data.matchId);
        await this.flushRefunds(data);
      }
      data.settled = true;
    } catch (error) {
      // Leave unsettled; the alarm retries with growing pauses.
      data.settleAttempts += 1;
      console.error('settle: chips call failed', error);
    }
  }

  /**
   * Tells the web app about a finished solo match so it counts for goals and the season.
   * Nothing is owed here (no chips, no rating), so one retry is all it gets; the table never waits on it.
   * A player who left the match for good gets no credit.
   */
  private async reportSolo(data: TableData, match: MatchState, matchId: string): Promise<void> {
    const player = data.humans[0];
    if (data.mode !== 'solo' || !this.env.WEB_ORIGIN || !player || data.left.includes(player.id)) return;
    const place = standings(match).indexOf(player.id) + 1;
    if (place < 1) return;
    const call: MatchCall = {
      kind: 'solo',
      matchId,
      player: player.id,
      place,
      rounds: data.rounds,
      level: data.level,
      stats: data.stats[player.id] ?? emptyStats(),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await this.callWeb(call, SOLO_REPORT_TIMEOUT_MS);
        if (!result.ok) console.error('solo: rejected', result.error);
        return;
      } catch (error) {
        console.error('solo: report failed', error);
      }
    }
  }

  private async callWeb(call: MatchCall, timeoutMs?: number): Promise<MatchCallResult> {
    const secret = this.env.TICKET_SECRET;
    if (!secret || !this.env.WEB_ORIGIN) throw new Error('Chips backend not configured');
    const token = await signToken({ ...call, exp: Math.floor(Date.now() / 1000) + 30 }, secret, 'match');
    const response = await fetch(`${this.env.WEB_ORIGIN}/api/internal/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: token,
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!response.ok) throw new Error(`Chips backend answered ${response.status}`);
    return (await response.json()) as MatchCallResult;
  }

  /** Fires for bot moves, turn timeouts, round pauses, auto start, settle retries and cleanup. */
  override async alarm(): Promise<void> {
    const data = await this.load();
    if (!data) return;
    // An alarm that was already queued when a move rescheduled it must not act early.
    if (data.alarmAt && Date.now() < data.alarmAt - 250) {
      await this.ctx.storage.setAlarm(data.alarmAt);
      return;
    }
    const here = this.connected();
    const match = data.match;

    if (!match) {
      if (this.starting) return;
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
      const actor =
        match.phase === 'play'
          ? match.turn
          : (
              match.pendingGives.find((g) => this.isBot(data, g.from)) ??
              match.pendingGives.find((g) => !here.has(g.from)) ??
              match.pendingGives[0]
            )?.from;
      // Players who are away or out of time are played by the bot logic at its normal strength;
      // only the table's own bots play at the chosen level.
      const level: BotLevel = data.bots.some((b) => b.id === actor) ? data.level : 'normal';
      const action = actor ? chooseBotAction(match, actor, level) : null;
      result = action ? applyAction(match, action) : null;
    }
    if (result?.ok) await this.advance(data, result);
  }

  // ---- helpers ------------------------------------------------------------

  private isBot(data: TableData, id: PlayerId): boolean {
    return data.left.includes(id) || data.bots.some((b) => b.id === id);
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
        mode: data.mode,
        rounds: data.rounds,
        level: data.level,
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
          rating: data.rating,
        });
      } else {
        this.send(ws, { type: 'lobby', ...info, you: pid });
      }
    }
    const open = data.visibility === 'public' && !data.match && data.humans.length < MAX_SEATS;
    await this.reportToLobby(data, open ? data.humans.length : 0);
  }

  // ---- emotes -------------------------------------------------------------

  /** Relays a reaction to everybody at the table. Touches neither the stored table nor any timer. */
  private emote(data: TableData, ws: WebSocket, pid: PlayerId, emote: Emote): void {
    if (!data.humans.some((h) => h.id === pid)) return;
    const attachment = attachmentOf(ws);
    const now = Date.now();
    // Too many at once are dropped without a word.
    if (attachment.emoteAt && now - attachment.emoteAt < EMOTE_INTERVAL_MS) return;
    ws.serializeAttachment({ ...attachment, emoteAt: now } satisfies Attachment);
    this.broadcast({ type: 'emote', from: pid, emote });
  }

  /** Bots react now and then, to real events only and with one voice at most. */
  private botEmote(data: TableData, events: GameEvent[]): void {
    if (data.bots.length === 0) return;
    const has = (type: GameEvent['type']) => events.some((e) => e.type === type);
    const byBot = (id: PlayerId) => data.bots.some((b) => b.id === id);
    const others = (except?: PlayerId) => data.bots.filter((b) => b.id !== except);
    const pick = (list: Person[]) => list[Math.floor(rng() * list.length)]?.id;
    const played = events.find((e) => e.type === 'played')?.player;
    const bankrupt = events.find((e) => e.type === 'bankrupt')?.player;

    let from: PlayerId | undefined;
    let emote: Emote | undefined;
    if (has('matchEnded')) [from, emote] = [pick(data.bots), 'gg'];
    else if (has('revolution')) [from, emote] = [pick(others(played)), 'wow'];
    else if (bankrupt && byBot(bankrupt)) [from, emote] = [bankrupt, 'ouch'];
    else if (has('roundEnded') && rng() < 0.5) [from, emote] = [pick(data.bots), 'nice'];
    if (from && emote) this.broadcast({ type: 'emote', from, emote });
  }

  private broadcast(message: ServerMessage): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState === 1 && pidOf(ws)) this.send(ws, message);
    }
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
    // Timers run from the last change of the game itself, not from the last connect or disconnect.
    const due = (ms: number) => Math.max(now + 50, data.clock + ms);
    const human = (ids: PlayerId[]): [number, boolean] =>
      ids.some((id) => here.has(id))
        ? [due(TURN_TIME_MS), true]
        : [Math.min(due(TURN_TIME_MS), now + AWAY_GRACE_MS), false];
    let at: number | null = null;
    let visible = false;
    if (here.size === 0) data.emptySince ??= now;
    else data.emptySince = null;

    if (!match) {
      if (data.visibility === 'public' && data.autoStartAt) {
        at = Math.max(now + 500, data.autoStartAt);
        visible = true;
      }
    } else if (here.size === 0 && match.phase !== 'matchEnd') {
      // Nobody is here. Wait a moment in case it was just a reload; after that,
      // finish the match quickly so the chips get booked.
      const waitUntil = data.emptySince! + AWAY_GRACE_MS;
      at = now >= waitUntil - 50 ? now + FAST_DELAY_MS : waitUntil;
    } else if (match.phase === 'play' && match.turn) {
      if (this.isBot(data, match.turn)) at = due(BOT_DELAY_MS);
      else [at, visible] = human([match.turn]);
    } else if (match.phase === 'exchange') {
      const givers = match.pendingGives.map((g) => g.from);
      if (givers.some((id) => this.isBot(data, id))) at = due(BOT_DELAY_MS);
      else [at, visible] = human(givers);
    } else if (match.phase === 'roundEnd') {
      [at, visible] = [due(ROUND_PAUSE_MS), true];
    } else if (!data.settled) {
      at = now + Math.min(SETTLE_RETRY_MAX_MS, SETTLE_RETRY_MS * 2 ** Math.min(data.settleAttempts, 10));
    } else if (here.size === 0) {
      at = now + EMPTY_TABLE_TTL_MS;
    }

    data.deadline = visible ? at : null;
    data.alarmAt = at;
    await this.ctx.storage.put('table', data);
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(at);
  }

  private async destroy(data: TableData): Promise<void> {
    // Forget the table first: the calls below let other requests in, and a player
    // arriving meanwhile must find a clean slate rather than a table about to vanish.
    this.data = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.flushRefunds(data);
    await this.reportToLobby(data, 0);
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
  if (type === 'pass' || type === 'next' || type === 'rematch' || type === 'start' || type === 'leave') return { type };
  if (type === 'emote') {
    const { emote } = msg as { emote?: unknown };
    return (EMOTES as readonly unknown[]).includes(emote) ? { type, emote: emote as Emote } : null;
  }
  if (type === 'play' || type === 'give') {
    if (!Array.isArray(cardIds) || cardIds.length > 4) return null;
    if (!cardIds.every((id): id is string => typeof id === 'string')) return null;
    return { type, cardIds };
  }
  return null;
}
