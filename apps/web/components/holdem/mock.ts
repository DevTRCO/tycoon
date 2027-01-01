/**
 * DEV ONLY. A table server that lives in the browser tab: it runs the real engine from @tycoon/holdem and
 * speaks the wire protocol, so the table can be built and looked at without the Durable Object.
 * It is loaded through a dynamic import behind a NODE_ENV check and never ships in a production bundle.
 * `scene` rigs the first hand for screenshots: runout | split | final.
 */
import {
  applyAction,
  botStyleFor,
  buildDeck,
  card,
  chooseAction,
  createMatch,
  holdemRatingDeltas,
  startHand,
  timeoutAction,
  viewFor,
  type Action,
  type Card,
  type GameEvent,
  type MatchState,
  type PlayerId,
  type PlayerView,
} from '@tycoon/holdem';
import {
  holdemAction,
  holdemEngineSettings,
  type HoldemClientMessage,
  type HoldemMode,
  type HoldemSeat,
  type HoldemServerMessage,
  type HoldemTableSettings,
  type Look,
  type RatingChange,
} from '@tycoon/protocol';

export const MOCK_MARKER = 'holdem-dev-mock';

const BOT_NAMES = ['Mika', 'Juno', 'Raban', 'Vesna', 'Otto', 'Ines', 'Kolja'];

export interface MockOptions {
  tableId: string;
  mode: HoldemMode;
  settings: HoldemTableSettings;
  scene: string | null;
  you: { id: PlayerId; name: string; look?: Look };
}

type Policy = (view: PlayerView) => Action;

const callAny: Policy = (view) => (view.legal?.canCheck ? { type: 'check' } : view.legal?.canCall ? { type: 'call' } : { type: 'check' });
const shove: Policy = (view) => (view.legal?.canAllIn ? { type: 'allIn' } : callAny(view));
const giveUp: Policy = (view) => (view.legal?.canCheck ? { type: 'check' } : { type: 'fold' });

const rng = () => {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0]! / 0x1_0000_0000;
};

export function createMock(options: MockOptions, emit: (message: HoldemServerMessage) => void) {
  const { tableId, mode, settings, scene, you } = options;
  let closed = false;
  let state: MatchState | null = null;
  let seats: HoldemSeat[] = [{ id: you.id, name: you.name, bot: false, connected: true, away: false, look: you.look }];
  let deadline: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rating: Record<PlayerId, RatingChange> | null = null;
  let policies: Record<PlayerId, Policy> = {};
  let seed = 1;

  const info = () => ({ game: 'holdem' as const, tableId, visibility: mode === 'ranked' ? ('public' as const) : ('private' as const), mode, settings, hostId: you.id, seats, deadline });

  const later = (ms: number, run: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(() => !closed && run(), ms);
  };

  const sendLobby = () => emit({ ...info(), type: 'lobby', you: you.id });
  const sendState = (events: GameEvent[]) => {
    if (!state) return;
    emit({ ...info(), type: 'state', view: viewFor(state, you.id), events, standings: state.standings, rating });
  };

  function fillBots(count: number) {
    seats = [seats[0]!, ...Array.from({ length: count }, (_, i) => ({ id: `bot-${i + 1}`, name: BOT_NAMES[i % BOT_NAMES.length]!, bot: true, connected: true, away: false }))];
  }

  /** Puts chosen cards into the hands and the deck of a freshly dealt hand. Seats are counted from you, clockwise. */
  function rig(holes: string[][], board: string, stacks?: (number | null)[]) {
    const hand = state!.hand!;
    const mine = state!.seats.findIndex((s) => s.id === you.id);
    const at = (k: number) => (mine + k) % state!.seats.length;
    const taken = new Set<string>();
    const pick = (id: string): Card => {
      taken.add(id);
      return card(id);
    };
    const boardCards = board.split(' ').map(pick);
    const fixed = holes.map((ids) => ids.map(pick));
    stacks?.forEach((stack, k) => {
      // The blinds are already in: keep what the seat has posted and set what is left behind.
      const seat = state!.seats[at(k)]!;
      if (stack !== null) seat.stack = Math.max(0, stack - (hand.seats[at(k)]?.bet ?? 0));
    });
    const spare = buildDeck().filter((c) => !taken.has(c.id));
    hand.seats.forEach((hs, i) => {
      if (!hs) return;
      const k = (i - mine + state!.seats.length) % state!.seats.length;
      hs.hole = fixed[k] ?? [spare.pop()!, spare.pop()!];
    });
    const [f1, f2, f3, turn, river] = boardCards as [Card, Card, Card, Card, Card];
    // The next card is the last element: burn, flop, burn, turn, burn, river.
    hand.deck = [...spare.slice(3), river, spare[2]!, turn, spare[1]!, f3, f2, f1, spare[0]!];
  }

  function applyScene() {
    const n = state!.seats.length;
    const mine = state!.seats.findIndex((s) => s.id === you.id);
    const id = (k: number) => state!.seats[(mine + k) % n]!.id;
    policies = {};
    if (scene === 'runout') {
      rig([['SA', 'HA'], ['SK', 'HK'], ['D9', 'D10']], 'D2 C7 S9 HJ D3');
      for (let k = 1; k < n; k++) policies[id(k)] = k <= 2 ? shove : giveUp;
    } else if (scene === 'split') {
      rig([['SK', 'SQ'], ['SA', 'HA'], ['DK', 'DQ']], 'D2 C7 S9 HJ C3', [null, 300, null]);
      for (let k = 1; k < n; k++) policies[id(k)] = k <= 2 ? shove : giveUp;
    } else if (scene === 'final') {
      rig([['SA', 'HA'], ['SK', 'HK']], 'D2 C7 S9 HJ D3');
      for (let k = 1; k < n; k++) policies[id(k)] = k === 1 ? shove : giveUp;
    }
  }

  function begin() {
    state = createMatch(holdemEngineSettings(settings), seats.map((s) => s.id), rng);
    rating = null;
    deal(true);
  }

  function deal(first = false) {
    const started = startHand(state!, rng);
    if (!started.ok) return;
    state = started.state;
    if (first && scene) applyScene();
    else if (!first) policies = {};
    next(started.events);
  }

  /** Sends what happened and arranges for whatever comes next: a turn, the next hand, the end. */
  function next(events: GameEvent[]) {
    if (!state) return;
    deadline = null;
    if (state.phase === 'matchEnd') {
      if (mode === 'ranked' && state.standings) {
        const delta = holdemRatingDeltas(state.standings, [you.id])[you.id] ?? 0;
        rating = { [you.id]: { before: 1000, after: 1000 + delta } };
      }
      sendState(events);
      return;
    }
    if (state.phase === 'handEnd') {
      sendState(events);
      const showdown = events.some((e) => e.type === 'shown' || e.type === 'runout');
      const streets = events.filter((e) => e.type === 'street').length;
      later((showdown ? 5200 : 2600) + streets * 1700, () => deal());
      return;
    }
    const turn = state.hand?.turn ?? null;
    const id = turn === null ? null : state.seats[turn]!.id;
    const seat = seats.find((s) => s.id === id);
    if (!id || !seat) return sendState(events);
    if (seat.bot) {
      sendState(events);
      later(700 + Math.floor(rng() * 800), () => {
        const view = viewFor(state!, id);
        act(id, (policies[id] ?? ((v: PlayerView) => chooseAction(v, seed++, botStyleFor(id))))(view));
      });
    } else if (seat.away) {
      sendState(events);
      later(600, () => act(id, timeoutAction(state!, id)!));
    } else {
      deadline = Date.now() + settings.turnSeconds * 1000;
      sendState(events);
      later(settings.turnSeconds * 1000, () => {
        seats = seats.map((s) => (s.id === id ? { ...s, away: true } : s));
        act(id, timeoutAction(state!, id)!);
      });
    }
  }

  function act(id: PlayerId, action: Action) {
    if (!state) return;
    let result = applyAction(state, id, action);
    if (!result.ok && id !== you.id) result = applyAction(state, id, timeoutAction(state, id)!);
    if (!result.ok) return emit({ type: 'error', code: result.error });
    state = result.state;
    next(result.events);
  }

  function open() {
    state = null;
    rating = null;
    deadline = null;
    seats = [seats[0]!];
    if (mode === 'solo') {
      fillBots(settings.seats - 1);
      sendLobby();
      later(900, begin);
    } else if (mode === 'ranked') {
      deadline = Date.now() + 2500;
      sendLobby();
      later(2500, () => {
        fillBots(settings.seats - 1);
        begin();
      });
    } else {
      sendLobby();
    }
  }

  later(250, open);

  return {
    send(message: HoldemClientMessage) {
      if (closed) return;
      if (message.type === 'start') {
        if (state) return;
        // Like the real table: a friends room plays with whoever its host seated, and nobody plays alone.
        if (mode !== 'friends') fillBots(settings.seats - 1);
        else if (seats.length < 2) fillBots(1);
        begin();
      } else if (message.type === 'addBot' || message.type === 'removeBot') {
        if (state || mode !== 'friends') return;
        const bots = seats.length - 1 + (message.type === 'addBot' ? 1 : -1);
        if (bots < 0 || bots > settings.seats - 1) return;
        fillBots(bots);
        sendLobby();
      } else if (message.type === 'action') {
        if (!state) return;
        if (state.hand?.turn === null || state.seats[state.hand?.turn ?? 0]!.id !== you.id) return emit({ type: 'error', code: 'notYourTurn' });
        act(you.id, holdemAction(message));
      } else if (message.type === 'emote') {
        emit({ type: 'emote', from: you.id, emote: message.emote });
        const bots = seats.filter((s) => s.bot);
        const bot = bots[Math.floor(rng() * bots.length)];
        if (bot) setTimeout(() => !closed && emit({ type: 'emote', from: bot.id, emote: 'nice' }), 900);
      } else if (message.type === 'sitOut' || message.type === 'sitIn') {
        seats = seats.map((s) => (s.id === you.id ? { ...s, away: message.type === 'sitOut' } : s));
        if (state?.phase === 'betting' && state.hand?.turn !== null && state.seats[state.hand!.turn!]!.id === you.id && message.type === 'sitOut') act(you.id, timeoutAction(state, you.id)!);
        else sendState([]);
      } else if (message.type === 'rematch') {
        open();
      }
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
