'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import type { GameEvent } from '@tycoon/holdem';
import { playSfx } from '../sound';
import { delayOf, fromView, HT, logEvent, needsCollect, reduce, type Display, type LogHand } from './stage';
import type { HoldemState } from './useHoldemTable';

/** More unplayed messages than this: the table stops animating and jumps to the present. */
const SNAP_BACKLOG = 6;
/** More than this: the animations run fast until the table has caught up. */
const HURRY_BACKLOG = 2;

function sound(event: GameEvent, you: string | null): void {
  if (event.type === 'holeDealt') playSfx('deal');
  else if (event.type === 'action') playSfx(event.action === 'fold' || event.action === 'check' ? 'pass' : event.allIn ? 'stamp' : 'card');
  else if (event.type === 'street') playSfx('card');
  else if (event.type === 'runout') playSfx('slash');
  else if (event.type === 'potAwarded') playSfx(event.winners.some((w) => w.player === you) ? 'win' : 'sweep');
  else if (event.type === 'busted') playSfx(event.player === you ? 'lose' : 'bust');
  else if (event.type === 'levelUp') playSfx('warn');
}

/**
 * Plays the server's messages onto the table one event at a time. `display` is what the table shows;
 * it trails the live state by the animations still running (`busy`). The state that came with a message
 * is authoritative: after its events have played, the table is set to exactly that state.
 */
export function useHoldemStage(inbox: RefObject<HoldemState[]>, inboxKey: number, inLobby: boolean) {
  const [display, setDisplay] = useState<Display | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<LogHand[]>([]);
  const shown = useRef<Display | null>(null);
  const history = useRef<LogHand[]>([]);
  const running = useRef(false);
  const endedAt = useRef(0);
  const alive = useRef(true);
  /** The arrival count up to which everything has been played. A message that has arrived but not started playing counts as busy too. */
  const [playedKey, setPlayedKey] = useState(inboxKey);
  const latestKey = useRef(inboxKey);
  latestKey.current = inboxKey;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Back in the lobby: the table is cleared.
  useEffect(() => {
    if (!inLobby) return;
    shown.current = null;
    history.current = [];
    setDisplay(null);
    setLog([]);
  }, [inLobby]);

  useEffect(() => {
    if (running.current) return;
    const queue = inbox.current;
    if (!queue || !queue.length) {
      setPlayedKey(inboxKey);
      return;
    }
    const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));
    const show = (next: Display) => {
      shown.current = next;
      setDisplay(next);
    };
    const record = (event: GameEvent) => {
      const next = logEvent(history.current, event);
      if (next !== history.current) {
        history.current = next;
        setLog(next);
      }
    };

    const run = async () => {
      running.current = true;
      setBusy(true);
      while (alive.current && inbox.current && inbox.current.length) {
        const msg = inbox.current.shift()!;
        const backlog = inbox.current.length;
        const you = msg.view.you;
        if (!shown.current || !msg.events.length || backlog > SNAP_BACKLOG) {
          msg.events.forEach(record);
        } else {
          for (const event of msg.events) {
            const speed = inbox.current.length > HURRY_BACKLOG ? 0.35 : 1;
            // A server that deals the next hand in the same breath: the finished one still gets its moment.
            if (event.type === 'handStarted' && endedAt.current) {
              await wait((endedAt.current + HT.rest - Date.now()) * speed);
              if (!alive.current) return;
              endedAt.current = 0;
            }
            if (event.type === 'handEnded') endedAt.current = Date.now();
            if (needsCollect(shown.current, event)) {
              show({ ...shown.current, collecting: true });
              await wait(HT.collect * speed);
              if (!alive.current) return;
            }
            show(reduce(shown.current, event, msg.view));
            record(event);
            sound(event, you);
            await wait(delayOf(event, shown.current) * speed);
            if (!alive.current) return;
          }
        }
        show(fromView(msg.view, shown.current));
      }
      running.current = false;
      if (alive.current) {
        setPlayedKey(latestKey.current);
        setBusy(false);
      }
    };
    void run();
  }, [inbox, inboxKey]);

  return { display, busy: busy || playedKey !== inboxKey, log };
}
