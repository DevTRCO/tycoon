'use client';

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Card, GameEvent, PlayerId } from '@tycoon/engine';
import { MAX_TRICK_PLAYS, T, prefersReducedMotion, type SweepReason, type TrickPlay } from './motion';
import { playSfx } from './sound';
import { en } from './strings';
import type { TableState } from './useTable';

/**
 * Presentation layer between the server stream and the screen.
 *
 * The server sends complete states as fast as the game moves. The stage shows them one step at a
 * time (card lands, trick is held, pile is swept, revolution beat) so animations never overlap,
 * and keeps what the server does not send: the plays of the current trick.
 * Input is never routed through the stage; the table reads legality from the live state.
 */
export interface Stage {
  /** The state currently on screen; may trail the live state by one animation. */
  shown: TableState | null;
  trick: TrickPlay[];
  /** Changes whenever a new pile starts, so its DOM is rebuilt. */
  trickId: number;
  /** Who passed since their last play in this trick. */
  passed: PlayerId[];
  /** Palette on screen; flips in the middle of the revolution beat. */
  revolution: boolean;
  sweep: { key: number; reason: SweepReason; lead: PlayerId } | null;
  beat: { key: number; active: boolean } | null;
  banner: { key: number; text: string; kind: 'plate' | 'cut' } | null;
  /** Latest event in words, for screen readers. */
  note: string;
  /** Changes when a fresh hand was dealt. */
  dealKey: number;
  /** True while a step is still being shown. */
  busy: boolean;
  /** What happened in the round on screen, oldest first; starts over with every round. */
  log: LogEntry[];
}

/** One line of the play log of the current round. */
export type LogEntry = { key: number } & (
  | { kind: 'play'; by: PlayerId; cards: Card[] }
  | { kind: 'pass'; by: PlayerId }
  | { kind: 'trick'; reason: SweepReason; lead: PlayerId }
  | { kind: 'revolution'; active: boolean }
  | { kind: 'finished'; by: PlayerId; place: number }
  | { kind: 'bankrupt'; by: PlayerId }
  | { kind: 'gave'; from: PlayerId; to: PlayerId; count: number }
  | { kind: 'start'; lead: PlayerId }
  | { kind: 'roundEnd' }
);

const LOG_MAX = 240;

function logEntry(event: GameEvent, key: number): LogEntry | null {
  switch (event.type) {
    case 'played':
      return { key, kind: 'play', by: event.player, cards: event.cards };
    case 'passed':
      return { key, kind: 'pass', by: event.player };
    case 'trickCleared':
      return { key, kind: 'trick', reason: event.reason, lead: event.lead };
    case 'revolution':
      return { key, kind: 'revolution', active: event.active };
    case 'finished':
      return { key, kind: 'finished', by: event.player, place: event.place };
    case 'bankrupt':
      return { key, kind: 'bankrupt', by: event.player };
    case 'gave':
      return { key, kind: 'gave', from: event.from, to: event.to, count: event.count };
    case 'playStarted':
      return { key, kind: 'start', lead: event.lead };
    case 'roundEnded':
      return { key, kind: 'roundEnd' };
    case 'wheelStop':
      return { key, kind: 'trick', reason: 'wheelStop', lead: event.player };
    default:
      return null;
  }
}

export interface StageHooks {
  /** Called right before the screen changes, to measure where things are now. */
  capture?: (played: { player: PlayerId; cards: Card[] } | null) => void;
  nameOf?: (id: PlayerId) => string;
}

const EMPTY: Stage = {
  shown: null,
  trick: [],
  trickId: 0,
  passed: [],
  revolution: false,
  sweep: null,
  beat: null,
  banner: null,
  note: '',
  dealKey: 0,
  busy: false,
  log: [],
};

type Item = { at: number; msg: TableState } | { at: number; fx: (alive: () => boolean) => Promise<void> };

/** If a state has waited this long to be shown, everything before it is applied without animation. */
const MAX_LAG_MS = 1500;

const sameCards = (a: Card[], b: Card[]) => a.length === b.length && a.every((c, i) => c.id === b[i]!.id);

export function useStage(live: TableState | null, hooks: MutableRefObject<StageHooks>): Stage {
  const [stage, setStage] = useState<Stage>(EMPTY);
  const ref = useRef<Stage>(EMPTY);
  const queue = useRef<Item[]>([]);
  const running = useRef(false);
  const epoch = useRef(0);
  const seen = useRef<TableState | null>(null);
  /** While set, steps are applied instantly until this item is reached. */
  const hurry = useRef<Item | null>(null);
  const waiter = useRef<(() => void) | null>(null);
  const counter = useRef(0);
  const api = useRef<{ enqueue: (item: Item, urgent: boolean) => void; reset: () => void } | null>(null);

  if (!api.current) {
    const commit = (patch: Partial<Stage>) => {
      ref.current = { ...ref.current, ...patch };
      setStage(ref.current);
    };
    const wait = (ms: number) =>
      hurry.current
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              if (waiter.current === done) waiter.current = null;
              resolve();
            };
            const timer = setTimeout(done, ms);
            waiter.current = done;
          });
    const rush = (target: Item) => {
      hurry.current = target;
      waiter.current?.();
    };
    const say = (text: string, kind: 'plate' | 'cut', ms: number) => {
      const key = ++counter.current;
      commit({ banner: { key, text, kind }, note: text });
      setTimeout(() => {
        if (ref.current.banner?.key === key) commit({ banner: null });
      }, ms);
    };

    /** Trick end: hold the pile, sweep it to whoever leads next, open the next trick. */
    const sweep = async (reason: SweepReason, lead: PlayerId, alive: () => boolean) => {
      const reduce = prefersReducedMotion();
      const sharp = reason !== 'allPassed';
      const wheel = reason === 'wheelStop';
      if (!hurry.current && ref.current.trick.length) {
        if (sharp) say(wheel ? en.callWheel : reason === 'eightStop' ? en.callEightStop : en.callSpadeThree, 'cut', 700);
        await wait(sharp ? T.cutHold : T.hold);
        if (!alive()) return;
        if (!hurry.current) {
          commit({ sweep: { key: ++counter.current, reason, lead } });
          playSfx(wheel ? 'wheel' : sharp ? 'eightStop' : 'sweep');
          await wait(reduce ? 170 : wheel ? T.wheel : sharp ? T.cut : T.sweep);
          if (!alive()) return;
        }
      }
      commit({ trick: [], passed: [], sweep: null, trickId: ref.current.trickId + 1 });
    };

    /** Revolution: a band wipes across the table, the palette flips underneath it. */
    const beat = async (active: boolean, alive: () => boolean) => {
      if (hurry.current) return commit({ revolution: active, beat: null });
      commit({ beat: { key: ++counter.current, active }, note: active ? en.noteRevolution : en.noteCounter });
      playSfx('revolution');
      await wait(T.beat / 2);
      if (!alive()) return;
      commit({ revolution: active });
      await wait(T.beat / 2);
      if (!alive()) return;
      commit({ beat: null });
    };

    const land = async (alive: () => boolean) => {
      if (prefersReducedMotion()) {
        playSfx('card');
        await wait(90);
        return;
      }
      await wait(T.fly * 0.66);
      if (!alive() || hurry.current) return;
      playSfx('card');
      await wait(T.fly * 0.34);
    };

    const present = async (msg: TableState, alive: () => boolean) => {
      const prev = ref.current;
      const fast = !!hurry.current;
      const { view } = msg;
      const you = view.you;
      const find = <K extends GameEvent['type']>(type: K) =>
        msg.events.find((e): e is Extract<GameEvent, { type: K }> => e.type === type);
      const played = find('played');
      const passedEvent = find('passed');
      const cleared = find('trickCleared');
      const wheelStop = find('wheelStop');
      const revolution = find('revolution');
      const started = find('playStarted');
      const bankrupt = find('bankrupt');
      const ended = find('roundEnded');
      const matchEnded = find('matchEnded');
      const finished = msg.events.filter((e): e is Extract<GameEvent, { type: 'finished' }> => e.type === 'finished');
      const nameOf = (id: PlayerId) => hooks.current.nameOf?.(id) ?? '?';

      const newRound = !prev.shown || prev.shown.view.round !== view.round || prev.shown.tableId !== msg.tableId;
      let { trick, passed, trickId, dealKey } = prev;
      if (newRound || started) {
        trick = [];
        passed = [];
        trickId++;
      }
      if (newRound) {
        const dealt = view.players.reduce((sum, p) => sum + p.cardCount, 0);
        if (!view.pile && dealt >= 52 + view.rules.jokers) {
          dealKey++;
          if (!fast) playSfx('deal');
        }
      }

      // A rematch starts at round 1 again, so the round number alone does not tell a new round.
      const before = prev.shown?.view.phase;
      const restarted = (before === 'roundEnd' || before === 'matchEnd') && view.phase !== before;
      let log = newRound || restarted ? [] : prev.log;
      if (msg.events.length) {
        // The trick end that follows a Wheel names it as the reason, so the Wheel's own event adds nothing.
        const fresh = msg.events
          .map((event) => (event.type === 'wheelStop' && cleared ? null : logEntry(event, ++counter.current)))
          .filter((entry): entry is LogEntry => !!entry);
        log = [...log, ...fresh].slice(-LOG_MAX);
      }

      hooks.current.capture?.(played && !fast ? { player: played.player, cards: played.cards } : null);

      if (played) {
        const play: TrickPlay = { key: `${view.round}.${++counter.current}.${played.cards[0]!.id}`, by: played.player, cards: played.cards };
        trick = [...trick, play].slice(-MAX_TRICK_PLAYS);
        passed = passed.filter((p) => p !== played.player);
      } else if (passedEvent) {
        passed = [...passed.filter((p) => p !== passedEvent.player), passedEvent.player];
      }
      const note = played
        ? played.player === you
          ? en.notePlayYou(played.cards.length)
          : en.notePlay(nameOf(played.player), played.cards.length)
        : passedEvent
          ? passedEvent.player === you
            ? en.notePassYou
            : en.notePass(nameOf(passedEvent.player))
          : prev.note;
      commit({
        shown: msg,
        trick,
        passed,
        trickId,
        dealKey,
        note,
        log,
        busy: true,
        sweep: null,
        // Without a revolution event the flag only changes when a new round resets it.
        revolution: revolution ? prev.revolution : view.revolution,
      });

      if (played) {
        if (!fast) await land(alive);
        if (!alive()) return;
        for (const event of finished) {
          if (event.player === you) say(en.callOut(event.place), 'plate', 1300);
          else commit({ note: en.noteOut(nameOf(event.player), event.place) });
        }
        if (bankrupt) say(bankrupt.player === you ? en.callBankruptYou : en.callBankrupt(nameOf(bankrupt.player)), 'plate', 1500);
        if (revolution) await beat(revolution.active, alive);
        if (!alive()) return;
      } else if (passedEvent && !fast) {
        playSfx('pass');
      }

      if (wheelStop && !cleared) {
        // The round ended on a Wheel: no new trick, but the card still gets its cut.
        await sweep('wheelStop', wheelStop.player, alive);
        if (!alive()) return;
      } else if (cleared) {
        await sweep(cleared.reason, cleared.lead, alive);
        if (!alive()) return;
      }
      if (ended && !hurry.current) {
        await wait(T.roundEnd);
        if (!alive()) return;
        const order = matchEnded?.standings;
        playSfx(!order ? 'roundEnd' : order[0] === you ? 'win' : order[order.length - 1] === you ? 'lose' : 'roundEnd');
      }

      // Whatever happened above, end on what the server says is on the table.
      const now = ref.current;
      let final = now.trick;
      if (view.pile) {
        const top = final[final.length - 1];
        if (!top || !sameCards(top.cards, view.pile.cards)) {
          final = [{ key: `${view.round}.${++counter.current}.${view.pile.cards[0]!.id}`, by: view.pile.by, cards: view.pile.cards }];
        }
      } else if (view.phase === 'play' || view.phase === 'exchange') {
        final = [];
      }
      commit({
        trick: final,
        trickId: final.length === 0 && now.trick.length > 0 ? now.trickId + 1 : now.trickId,
        revolution: view.revolution,
        sweep: null,
        beat: null,
      });
    };

    const run = async () => {
      if (running.current) return;
      running.current = true;
      const mine = epoch.current;
      const alive = () => epoch.current === mine;
      while (alive() && queue.current.length) {
        const item = queue.current.shift()!;
        if (hurry.current === item) hurry.current = null;
        if ('msg' in item) await present(item.msg, alive);
        else await item.fx(alive);
      }
      if (!alive()) return;
      running.current = false;
      hurry.current = null;
      commit({ busy: false });
    };

    api.current = {
      enqueue: (item, urgent) => {
        queue.current.push(item);
        // Your own move must never wait for decoration that is still playing.
        if (urgent && (running.current || queue.current.length > 1)) rush(item);
        const mine = epoch.current;
        setTimeout(() => {
          if (epoch.current !== mine || !queue.current.includes(item)) return;
          rush(queue.current[queue.current.length - 1]!);
        }, MAX_LAG_MS);
        void run();
      },
      reset: () => {
        epoch.current++;
        queue.current = [];
        running.current = false;
        hurry.current = null;
        waiter.current?.();
        seen.current = null;
        commit({ ...EMPTY, dealKey: ref.current.dealKey, trickId: ref.current.trickId + 1 });
      },
    };

    // Development only: stage the rare moments with fake data, e.g. __tycoonDebug.revolution().
    if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined') {
      const push = (fx: (alive: () => boolean) => Promise<void>) =>
        api.current!.enqueue({ at: performance.now(), fx: async (alive) => { commit({ busy: true }); await fx(alive); } }, false);
      const SUITS = ['S', 'H', 'D', 'C'] as const;
      (window as unknown as { __tycoonDebug?: unknown }).__tycoonDebug = {
        stage: () => ref.current,
        revolution: (active = !ref.current.revolution) => push((alive) => beat(active, alive)),
        sweep: (reason: SweepReason = 'allPassed', lead?: PlayerId) =>
          push((alive) => sweep(reason, lead ?? ref.current.shown?.view.you ?? '', alive)),
        /** Fake plays of `count` cards, one from each seat in turn. */
        plays: (n = 4, count = 1) => {
          for (let k = 0; k < n; k++) {
            push(async (alive) => {
              const shown = ref.current.shown;
              if (!shown) return;
              const seq = ++counter.current;
              const by = shown.seats[seq % shown.seats.length]!.id;
              const rank = 3 + (seq % 12);
              const cards: Card[] = Array.from({ length: count }, (_, i) => ({ id: `dbg${seq}-${i}`, rank, suit: SUITS[(seq + i) % 4]! }));
              hooks.current.capture?.({ player: by, cards });
              commit({ trick: [...ref.current.trick, { key: `dbg.${seq}`, by, cards }].slice(-MAX_TRICK_PLAYS) });
              await land(alive);
            });
          }
        },
      };
    }
  }

  useEffect(() => {
    if (!live) {
      if (ref.current.shown || queue.current.length) api.current!.reset();
      return;
    }
    if (seen.current === live) return;
    seen.current = live;
    const mine = live.events.some((e) => e.type === 'played' && e.player === live.view.you);
    api.current!.enqueue({ at: performance.now(), msg: live }, mine);
  }, [live]);

  useEffect(
    () => () => {
      epoch.current++;
      queue.current = [];
      running.current = false;
      seen.current = null;
    },
    [],
  );

  return stage;
}
