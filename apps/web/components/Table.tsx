'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { JOKER_RANK, analyzeSet, beats, isWheel, titlesFor, type PlayerId, type Title } from '@tycoon/engine';
import { tierFor, type BotLevel, type Emote, type Mode, type Rounds, type Visibility } from '@tycoon/protocol';
import { HTTP_SERVER } from '../lib/config';
import { ratingOf, useAccount } from './account';
import { Art, artUrl, backImage, feltImage } from './Art';
import { CardMotifs, CardView } from './CardView';
import { Cutscene } from './Cutscene';
import { EMOTE_LABEL, Emotes } from './Emotes';
import { nextSuggestion, playableIds, suggestGives, suggestPlays, unseenByRank } from './hints';
import { angleOf, prefersReducedMotion, type Origin } from './motion';
import { avatarSlot, RankBadge, Stars } from './parts';
import { Pile } from './Pile';
import { NameGate, Rejected, Room } from './Room';
import { Seat } from './Seat';
import { chips, en, tierName } from './strings';
import { LogSheet, RoundInfo } from './Sheets';
import { initSound, isMuted, playSfx, setMuted } from './sound';
import { Tracker } from './Tracker';
import { useStage, type StageHooks } from './useStage';
import { useTable, type TableState } from './useTable';

const TITLE_LABEL: Record<Title, string> = {
  tycoon: en.titleTycoon,
  rich: en.titleRich,
  commoner: en.titleCommoner,
  poor: en.titlePoor,
  beggar: en.titleBeggar,
};

const ERROR_TEXT: Record<string, string> = {
  tooWeak: en.errTooWeak,
  wrongCount: en.errWrongCount,
  invalidSet: en.errInvalidSet,
  notYourTurn: en.errNotYourTurn,
  cannotPassOnLead: en.errCannotPassOnLead,
  cardNotInHand: en.errCardNotInHand,
  wrongPhase: en.errWrongPhase,
  nothingToGive: en.errNothingToGive,
  badMessage: en.errBadMessage,
  notHost: en.errNotHost,
  wheelNotTradable: en.wheelLocked,
};

/**
 * Re-renders the calling component four times a second while `active`. Only the small parts that show a
 * clock use it: a running turn timer must not re-render the whole table (hand, pile, seats) with it.
 */
function useTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [active]);
}

const secondsUntil = (deadline: number) => Math.max(0, Math.ceil((deadline - Date.now()) / 1000));

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** After a click with the pointer the button lets go of the focus, so Enter keeps meaning "play". Keyboard users keep it. */
const unfocus = (event: MouseEvent<HTMLElement>) => {
  if (event.detail > 0) event.currentTarget.blur();
};

/** Title a finishing place earns this round, e.g. first out of four is the tycoon. */
function titleForPlace(place: number, players: number): Title {
  const order = Array.from({ length: players }, (_, i) => (i === place - 1 ? 'x' : `#${i}`));
  return titlesFor(order)['x']!;
}

/** How long a reaction stays on screen. */
const EMOTE_SHOW_MS = 2500;
/** A turn lasts this long; the dial is full at this much time left. */
const TURN_MS = 30_000;

/** Round stopwatch: the ring drains with the time left, the seconds stand inside. `deadline` null: the clock is off. */
const Dial = memo(function Dial({ deadline, mine }: { deadline: number | null; mine: boolean }) {
  useTick(deadline !== null);
  const seconds = deadline === null ? null : secondsUntil(deadline);
  const fraction = deadline === null ? 0 : (deadline - Date.now()) / TURN_MS;
  const low = seconds !== null && seconds <= 10;
  return (
    <div
      className={`dial${seconds === null ? ' idle' : ''}${low ? ' low' : ''}${mine ? ' mine' : ''}`}
      role="timer"
      aria-label={seconds === null ? en.clockOff : en.clockLeft(seconds)}
    >
      <svg viewBox="0 0 52 56" aria-hidden>
        <path className="d-crown" d="M22 1h8v5h-8zM40.5 9.5l3.5 3.5-3 3-3.5-3.5z" />
        <circle className="d-face" cx="26" cy="31" r="21" />
        <circle className="d-track" cx="26" cy="31" r="21" />
        <circle
          className="d-ring"
          cx="26"
          cy="31"
          r="21"
          pathLength={100}
          strokeDasharray="100"
          strokeDashoffset={100 - Math.max(0, Math.min(1, fraction)) * 100}
          transform="rotate(-90 26 31)"
        />
      </svg>
      <b>{seconds ?? ''}</b>
    </div>
  );
});

/** Seconds left until `deadline`, in brackets after a button label. */
function Countdown({ deadline }: { deadline: number | null }) {
  useTick(deadline !== null);
  return deadline === null ? null : <> ({secondsUntil(deadline)})</>;
}

const ROOM_SLOT: Record<Mode, string> = { ranked: 'hero-ranked', solo: 'hero-solo', friends: 'hero-friends' };

/**
 * The room behind the table: the scene of the mode, dimmed. It is decoration, so it is only asked for once
 * the table stands and the browser is idle, at low priority, and fades in when it has arrived.
 */
const RoomArt = memo(function RoomArt({ mode }: { mode: Mode }) {
  const url = artUrl(ROOM_SLOT[mode]);
  const [wanted, setWanted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const idle = window.requestIdleCallback;
    if (idle) {
      const id = idle(() => setWanted(true), { timeout: 2500 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(() => setWanted(true), 800);
    return () => clearTimeout(timer);
  }, []);
  const show = useCallback(() => setLoaded(true), []);
  /** A picture that comes from the cache can be complete before its load event could be heard. */
  const seen = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth > 0) setLoaded(true);
  }, []);
  return (
    <div className={`room${loaded ? ' on' : ''}`} aria-hidden>
      {url && wanted && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" decoding="async" fetchPriority="low" ref={seen} onLoad={show} />
      )}
    </div>
  );
});

const SEAT_POS: Record<number, string[]> = { 1: ['mid'], 2: ['left', 'right'], 3: ['left', 'mid', 'right'] };

export function Table(props: { tableId: string; visibility: Visibility; mode?: Mode; rounds?: Rounds; level?: BotLevel }) {
  const { tableId, visibility, mode, rounds, level } = props;
  const create = useMemo(() => ({ visibility, mode, rounds, level }), [visibility, mode, rounds, level]);
  const { state, lobby, connection, needsName, rejected, error, emote, send, rejoin, leave } = useTable(tableId, create);
  const router = useRouter();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [emotesOpen, setEmotesOpen] = useState(false);
  /** Reactions on screen right now, per player. */
  const [said, setSaid] = useState<Record<PlayerId, { key: number; emote: Emote }>>({});
  /** Changes when the pass button should draw attention ("you can only pass"). */
  const [passNudge, setPassNudge] = useState(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Straight to another public table. */
  const nextQuick = useMemo(
    () => async () => {
      try {
        const response = await fetch(`${HTTP_SERVER}/quick`);
        const { tableId: next } = (await response.json()) as { tableId: string };
        if (next === tableId) return router.replace('/');
        router.replace(`/tisch/${next}?mode=ranked`);
      } catch {
        router.replace('/');
      }
    },
    [router, tableId],
  );

  // Quick play can point at a table that filled up a moment ago: look for the next one instead of a dead end.
  const quickRetries = useRef(0);
  useEffect(() => {
    if (visibility !== 'public' || (rejected !== 'full' && rejected !== 'inProgress')) return;
    if (quickRetries.current++ >= 3) return;
    const timer = setTimeout(() => void nextQuick(), 600);
    return () => clearTimeout(timer);
  }, [rejected, visibility, nextQuick]);
  const [selected, setSelected] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [muted, setMutedState] = useState(false);
  /** Latest keyboard actions; the listener itself is installed once. */
  const keys = useRef<{ enter?: () => void; pass?: () => void; clear?: () => void; tip?: () => void; close?: () => boolean }>({});

  const root = useRef<HTMLElement>(null);
  /** Where just-played cards start their flight; filled right before the screen changes, read by the pile. */
  const origins = useRef(new Map<string, Origin>());
  /** Hand positions before the last change, for closing gaps smoothly. */
  const handBefore = useRef<Map<string, DOMRect> | null>(null);
  const stageHooks = useRef<StageHooks>({});
  const stage = useStage(state, stageHooks);
  const shown = stage.shown;
  const { account } = useAccount();
  const myTier = account ? tierName(tierFor(ratingOf(account))) : undefined;
  const myId = state?.view.you;

  useEffect(() => {
    initSound();
    setMutedState(isMuted());
  }, []);

  const nameOf = useMemo(() => {
    const names = new Map(state?.seats.map((s) => [s.id, s.name]));
    return (id: PlayerId) => names.get(id) ?? '?';
  }, [state?.seats]);

  /** Every player's card back as a CSS image. */
  const backOf = useMemo(() => {
    const backs = new Map(state?.seats.map((s) => [s.id, backImage(s.look)]));
    const none = backImage(null);
    return (id: PlayerId) => backs.get(id) ?? none;
  }, [state?.seats]);

  stageHooks.current = {
    nameOf,
    tagOf: (id) => (id === myId ? myTier : undefined),
    capture: (played) => {
      const table = root.current;
      if (!table) return;
      const before = new Map<string, DOMRect>();
      table.querySelectorAll<HTMLElement>('.hand .slot[data-slot]').forEach((el) => before.set(el.dataset.slot!, el.getBoundingClientRect()));
      handBefore.current = before;
      if (!played) return;
      const mine = played.player === state?.view.you;
      const seat = mine ? null : table.querySelector<HTMLElement>(`[data-seat="${CSS.escape(played.player)}"]`);
      const fan = seat?.querySelector<HTMLElement>('.fan .mini:last-child') ?? seat;
      for (const card of played.cards) {
        const el = mine ? table.querySelector<HTMLElement>(`.hand .card-wrap[data-card="${CSS.escape(card.id)}"]`) : fan;
        if (!el) continue;
        const box = el.getBoundingClientRect();
        origins.current.set(card.id, {
          x: box.left + box.width / 2,
          y: box.top + box.height / 2,
          w: mine ? el.offsetWidth : Math.max(18, fan === seat ? 30 : el.offsetWidth),
          rot: mine ? angleOf(el) : 0,
          flip: !mine,
        });
      }
    },
  };

  // Drop selected cards that left the hand.
  const hand = state?.view.hand;
  const handNow = useRef(hand);
  handNow.current = hand;
  /** One function for every card of the hand, so a card only renders again when it changed itself. */
  const pick = useCallback(
    (id: string) =>
      setSelected((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        // The Wheel is played alone: picking it drops the rest, picking anything else drops it.
        const wheelIds = (handNow.current ?? []).filter(isWheel).map((c) => c.id);
        if (wheelIds.includes(id)) return [id];
        return [...prev.filter((x) => !wheelIds.includes(x)), id];
      }),
    [],
  );
  const seenView = shown?.view;
  const unseen = useMemo(() => (seenView ? unseenByRank(seenView) : null), [seenView]);
  useEffect(() => {
    if (!hand) return;
    setSelected((prev) => prev.filter((id) => hand.some((c) => c.id === id)));
  }, [hand]);

  // After the hand changed, the remaining cards slide from where they were (FLIP); new cards drop in.
  const shownHandKey = shown?.view.hand.map((c) => c.id).join(' ') ?? '';
  const dealtFor = useRef(-1);
  useLayoutEffect(() => {
    const before = handBefore.current;
    handBefore.current = null;
    const table = root.current;
    const fresh = dealtFor.current !== stage.dealKey;
    dealtFor.current = stage.dealKey;
    if (!before || !table || fresh || prefersReducedMotion()) return;
    table.querySelectorAll<HTMLElement>('.hand .slot[data-slot]').forEach((el) => {
      const was = before.get(el.dataset.slot!);
      const box = el.getBoundingClientRect();
      if (!was) {
        if (before.size) el.animate([{ transform: 'translateY(-46px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2, .8, .3, 1)' });
        return;
      }
      const dx = was.left - box.left;
      const dy = was.top - box.top;
      if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2, .8, .3, 1)' });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownHandKey, stage.dealKey]);

  const myTurnNow = !!state && state.view.phase === 'play' && state.view.turn === state.view.you;
  useEffect(() => {
    if (myTurnNow) playSfx('turn');
  }, [myTurnNow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const onCard = !!target?.closest('.hand .card-wrap');
      if (event.key === 'Enter') {
        // Other buttons and links keep their native Enter; on a card Enter plays, Space toggles.
        if (!onCard && target?.closest('button, a')) return;
        if (!keys.current.enter) return;
        event.preventDefault();
        if (!event.repeat) keys.current.enter();
      } else if (event.key === 'p' || event.key === 'P') {
        if (!event.repeat) keys.current.pass?.();
      } else if (event.key === 't' || event.key === 'T') {
        if (!event.repeat) keys.current.tip?.();
      } else if (event.key === 'Escape') {
        // Sheets close first; only then the selection goes.
        if (!keys.current.close?.()) keys.current.clear?.();
      } else if (onCard && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const slot = target!.closest('.slot');
        const next = event.key === 'ArrowLeft' ? slot?.previousElementSibling : slot?.nextElementSibling;
        const button = next?.querySelector<HTMLElement>('button.card-wrap');
        if (button) {
          event.preventDefault();
          button.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const flash = useMemo(
    () => (text: string) => {
      setToast(text);
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), 2200);
    },
    [],
  );
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => {
    if (error) flash(ERROR_TEXT[error.code] ?? error.code);
  }, [error, flash]);

  // A reaction shows at its sender for a moment.
  useEffect(() => {
    if (!emote) return;
    const { key, from } = emote;
    setSaid((prev) => ({ ...prev, [from]: { key, emote: emote.emote } }));
    playSfx('emote');
    const timer = setTimeout(
      () =>
        setSaid((prev) => {
          if (prev[from]?.key !== key) return prev;
          const next = { ...prev };
          delete next[from];
          return next;
        }),
      EMOTE_SHOW_MS,
    );
    // Not cleared on the next reaction: every bubble ends on its own.
    void timer;
  }, [emote]);

  useEffect(() => {
    if (!passNudge) return;
    const timer = setTimeout(() => setPassNudge(0), 1300);
    return () => clearTimeout(timer);
  }, [passNudge]);

  /** Closes whatever lies on top; false when nothing was open. */
  const closeTop = (): boolean => {
    if (emotesOpen) setEmotesOpen(false);
    else if (confirmLeave) setConfirmLeave(false);
    else if (infoOpen) setInfoOpen(false);
    else if (logOpen) setLogOpen(false);
    else return false;
    return true;
  };
  if (!state) keys.current = { close: closeTop };
  if (needsName) return <NameGate onDone={rejoin} />;
  if (rejected) return <Rejected reason={rejected} onRetry={rejoin} />;
  if (lobby) return <Room lobby={lobby} send={send} />;
  // The cutscene keeps its place next to the screen, so it survives the change from "connecting" to the table.
  const withCut = (screen: ReactNode) => (
    <>
      {screen}
      {stage.cut && <Cutscene key={stage.cut.key} cut={stage.cut} onSkip={stage.skipCut} />}
    </>
  );
  if (!state || !shown) {
    return withCut(
      <main className="stage center">{!stage.cut && <p className="status">{connection === 'closed' ? en.reconnecting : en.connecting}</p>}</main>,
    );
  }

  // `view` is the live game and decides what you may do; `seen` is what the table shows,
  // which can trail by one animation.
  const { view, deadline } = state;
  // Servers that predate the modes send none: public tables are matchmaking, private ones friends rooms.
  const tableMode: Mode = state.mode ?? (state.visibility === 'public' ? 'ranked' : 'friends');
  const seen = shown.view;
  const seats = shown.seats;
  const you = view.you;
  const me = view.players.find((p) => p.id === you)!;
  const meSeen = seen.players.find((p) => p.id === you) ?? me;
  const myIndex = seats.findIndex((s) => s.id === you);
  const others = [...seats.slice(myIndex + 1), ...seats.slice(0, myIndex)];
  const positions = SEAT_POS[others.length] ?? [];

  // Your own look: the seat carries what the table server checked; the account covers servers that send none.
  const myLook = seats[myIndex]?.look ?? account?.look;
  const felt = feltImage(myLook);
  const myPortrait = avatarSlot(myLook) ?? 'avatar-default';

  const myTurn = view.phase === 'play' && view.turn === you;
  const chosen = view.hand.filter((c) => selected.includes(c.id));
  // The Wheel goes alone and on anything; everything else is a set that has to beat the pile.
  const wheelPlay = chosen.length === 1 && isWheel(chosen[0]!);
  const set = chosen.some(isWheel) ? null : analyzeSet(chosen);
  const canPlay = myTurn && (wheelPlay || (!!set && (!view.pile || beats(chosen, view.pile, view.revolution, view.rules))));
  const canPass = myTurn && !!view.pile;
  const give = view.phase === 'exchange' ? view.yourGive : null;
  const canGive = !!give && chosen.length === give.count;

  // Hints: what cannot beat the pile is dimmed, what pairs up with the selection is marked.
  const playable = myTurn && view.pile ? playableIds(view.hand, view.pile, view.revolution, view.rules) : null;
  const chosenRanks = new Set(chosen.filter((c) => c.rank !== JOKER_RANK && !isWheel(c)).map((c) => c.rank));
  const mateRank = !give && chosenRanks.size === 1 ? [...chosenRanks][0]! : null;

  const wheelIds = view.hand.filter(isWheel).map((c) => c.id);

  // The dial runs for whoever the table is waiting for; it is yours when you are the one.
  const clockOn = !!deadline && (view.phase === 'play' || view.phase === 'exchange');
  const clockMine = myTurn || !!give;

  // Tipp: lift a good legal play; pressing again walks through the alternatives.
  const canTip = (myTurn || !!give) && !me.place && !me.bankrupt;
  const tip = () => {
    if (give) {
      const next = nextSuggestion(suggestGives(view.hand, give.count, view.rules), selected);
      if (next) setSelected(next.map((c) => c.id));
      return;
    }
    const next = nextSuggestion(suggestPlays(view), selected);
    if (next) return setSelected(next.map((c) => c.id));
    setSelected([]);
    flash(wheelIds.length ? en.keepWheel : en.onlyPass);
    setPassNudge((n) => n + 1);
  };

  const play = () => send({ type: 'play', cardIds: selected });
  const giveCards = () => send({ type: 'give', cardIds: selected });
  const pass = () => send({ type: 'pass' });
  // The result panel waits until the last card has landed.
  const overlayOpen = (seen.phase === 'roundEnd' || seen.phase === 'matchEnd') && !stage.busy && !!seen.placement;
  keys.current = overlayOpen
    ? { close: closeTop }
    : {
        enter: give ? (canGive ? giveCards : undefined) : canPlay ? play : undefined,
        pass: canPass ? pass : undefined,
        clear: () => setSelected([]),
        tip: canTip ? tip : undefined,
        close: closeTop,
      };

  // The overlap itself is computed in CSS from the real width (container units);
  // phones in portrait wrap the hand into two rows of `--half` cards.
  const count = seen.hand.length;
  const half = count > 7 ? Math.ceil(count / 2) : count;
  const sayOf = (id: PlayerId) => (said[id] ? { key: said[id]!.key, text: EMOTE_LABEL[said[id]!.emote] } : null);
  const mySay = sayOf(you);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setMutedState(next);
    if (!next) playSfx('turn');
  };

  let prompt: string;
  if (view.phase === 'exchange') {
    prompt = give ? en.giveCards(give.count, nameOf(give.to)) : en.waitingFor(view.waitingForGives.map(nameOf).join(', '));
  } else if (myTurn) {
    prompt = view.pile ? en.yourTurn : en.youLead;
  } else if (view.turn) {
    prompt = en.turnOf(nameOf(view.turn));
  } else {
    prompt = '';
  }

  const roundTitles = seen.placement ? titlesFor(seen.placement) : null;
  const rankOf = (place: number | null) =>
    place ? { place, label: TITLE_LABEL[titleForPlace(place, seats.length)] } : null;
  const myRank = rankOf(meSeen.place);
  const idle = seen.phase === 'play' ? en.newTrick : seen.phase === 'exchange' ? en.exchange : '';

  return withCut(
    <main
      ref={root}
      className={`stage table${myTurn ? ' my-turn' : ''}${give ? ' giving' : ''}${stage.revolution ? ' revolution' : ''}`}
      data-felt={myLook?.table ?? 'table-1'}
      style={{ '--felt': felt } as CSSProperties}
    >
      <RoomArt mode={tableMode} />
      <CardMotifs />
      <p className="sr-only" aria-live="polite">
        {stage.note ? `${stage.note}. ` : ''}
        {view.revolution ? `${en.noteRevolutionOn} ` : ''}
        {prompt}
      </p>

      <header className="topbar">
        <Link href="/" className="logo small">
          Tycoon
        </Link>
        <button
          type="button"
          className={`chip round${infoOpen ? ' on' : ''}`}
          onClick={() => setInfoOpen((open) => !open)}
          aria-haspopup="dialog"
          aria-expanded={infoOpen}
          title={en.roundInfo}
        >
          {en.round(view.round, view.rules.rounds)}
          <i className="caret" aria-hidden />
        </button>
        {unseen && <Tracker counts={unseen} revolution={stage.revolution} />}
        <div className="chips">
          <span className="chip stake-chip">{tableMode === 'solo' ? en.solo : tableMode === 'ranked' ? en.rankedTitle : en.friendsTitle}</span>
          {stage.revolution && <span className="chip hot">{en.revolution}</span>}
          {connection !== 'open' && <span className="chip hot">{en.connectionLost}</span>}
          <button type="button" className="chip leave" onClick={() => setConfirmLeave(true)}>
            {en.leave}
          </button>
          <button
            type="button"
            className={`chip sound${muted ? ' off' : ''}`}
            onClick={toggleMute}
            aria-pressed={!muted}
            aria-label={muted ? en.soundOn : en.soundOff}
            title={muted ? en.soundOn : en.soundOff}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
              {muted ? (
                <path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" />
              ) : (
                <path d="M16 8.5q3 3.5 0 7M18.6 6q5 6 0 12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none" />
              )}
            </svg>
          </button>
        </div>
      </header>

      <section className={`opponents n${others.length}`}>
        {others.map((seat, i) => {
          const p = seen.players.find((x) => x.id === seat.id)!;
          return (
            <Seat
              key={seat.id}
              id={seat.id}
              pos={positions[i] ?? 'mid'}
              name={seat.name}
              bot={seat.bot}
              portrait={avatarSlot(seat.look)}
              back={backOf(seat.id)}
              emote={sayOf(seat.id)}
              title={p.title ? TITLE_LABEL[p.title] : en.titleNone}
              score={p.score}
              cardCount={p.cardCount}
              active={seen.phase === 'play' && seen.turn === seat.id}
              connected={seat.connected}
              passed={stage.passed.includes(seat.id)}
              rank={rankOf(p.place)}
              bankrupt={p.bankrupt}
            />
          );
        })}
      </section>

      <section className="middle">
        <Pile trick={stage.trick} trickId={stage.trickId} sweep={stage.sweep} origins={origins} you={you} nameOf={nameOf} backOf={backOf} idle={idle} />
        {stage.banner && (
          <div className={`banner ${stage.banner.kind}`} key={stage.banner.key}>
            {stage.banner.text}
          </div>
        )}
      </section>

      <section className="me">
        <div className="me-bar">
          <div className={`me-plate${meSeen.cardCount === 1 && !myRank ? ' last' : ''}${myTurn ? ' active' : ''}`}>
            <div className="me-pic" aria-hidden>
              <Art slot={myPortrait} size="tile" fill />
            </div>
            {stage.revolution && (
              <div className="rev-note">
                <b>{en.revolution}</b> {en.revNote}
              </div>
            )}
            <div className="plate">
              <span className="title-badge">{me.title ? TITLE_LABEL[me.title] : en.titleNoneMe}</span>
              {meSeen.bankrupt ? (
                <span className="rank-badge hot">{en.bankrupt}</span>
              ) : myRank ? (
                <span className="rank-badge">
                  <b>{myRank.place}.</b> {myRank.label}
                </span>
              ) : (
                <span className="left" aria-label={en.cardsLeft(meSeen.cardCount)}>
                  <span className="k">{en.cards}</span>
                  <b className="n" key={meSeen.cardCount}>
                    {meSeen.cardCount}
                  </b>
                </span>
              )}
              <span className="score">{en.points(me.score)}</span>
            </div>
            {stage.passed.includes(you) && !myRank && !mySay && <span className="bubble">{en.passed}</span>}
            {mySay && (
              <span className="say" key={mySay.key}>
                {mySay.text}
              </span>
            )}
          </div>

          <div className="cue">
            <span className={`prompt${myTurn || give ? ' go' : ''}`} key={myTurn || give ? 'go' : 'wait'}>
              {prompt}
            </span>
            <div className="actions cluster">
              {!give && (
                <button
                  className={`btn ghost${passNudge ? ' nudge' : ''}`}
                  key={passNudge ? `nudge${passNudge}` : 'pass'}
                  disabled={!canPass}
                  onClick={pass}
                  aria-keyshortcuts="P"
                  title={en.keyPass}
                >
                  {en.pass}
                </button>
              )}
              <Dial deadline={clockOn ? deadline! : null} mine={clockMine} />
              <button className="btn ghost tip" disabled={!canTip} onClick={(event) => (unfocus(event), tip())} aria-keyshortcuts="T" title={en.keyHint}>
                {en.hint}
              </button>
              {give ? (
                <button className="btn primary" disabled={!canGive} onClick={giveCards} aria-keyshortcuts="Enter" title={en.keyEnter}>
                  {en.give}
                </button>
              ) : (
                <button className="btn primary" disabled={!canPlay} onClick={play} aria-keyshortcuts="Enter" title={en.keyEnter}>
                  {en.play}
                </button>
              )}
            </div>
          </div>

          <div className="side">
            <ul className="hints" aria-hidden>
              <li>
                <kbd>Enter</kbd> {give ? en.give : en.play}
              </li>
              {!give && (
                <li>
                  <kbd>P</kbd> {en.pass}
                </li>
              )}
              <li>
                <kbd>T</kbd> {en.hint}
              </li>
              <li>
                <kbd>Esc</kbd> {en.keyClear}
              </li>
            </ul>
            <div className="tools">
              <Emotes open={emotesOpen} onOpen={setEmotesOpen} onSend={(kind) => send({ type: 'emote', emote: kind })} />
              <button
                type="button"
                className={`tool log-btn${logOpen ? ' on' : ''}`}
                onClick={(event) => (unfocus(event), setLogOpen((open) => !open))}
                aria-expanded={logOpen}
                aria-haspopup="dialog"
                aria-label={en.logTitle}
                title={en.logTitle}
              >
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                  <path d="M5 6h2M10 6h9M5 12h2M10 12h9M5 18h2M10 18h6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" />
                </svg>
                <span className="tool-label">{en.log}</span>
              </button>
            </div>
          </div>
          {toast && (
            <div className="toast" role="alert">
              {toast}
            </div>
          )}
        </div>

        <div className="hand-wrap" data-seat={you}>
          <div
            className={`hand${stage.dealKey > 0 ? ' dealing' : ''}`}
            key={stage.dealKey}
            style={{ '--n': count, '--half': half, '--rows': count > half ? 2 : 1 } as CSSProperties}
          >
            {seen.hand.map((c, i) => (
              <div key={c.id} className="slot" data-slot={c.id} style={{ '--i': i, '--hi': i % (half || 1) } as CSSProperties}>
                <CardView
                  card={c}
                  selected={selected.includes(c.id)}
                  dim={!!playable && !playable.has(c.id)}
                  mate={mateRank !== null && c.rank === mateRank}
                  locked={!!give && isWheel(c)}
                  onPick={me.place || me.bankrupt || (give && isWheel(c)) ? undefined : pick}
                />
              </div>
            ))}
            {seen.hand.length === 0 && seen.phase === 'play' && (
              <p className="status">{meSeen.bankrupt ? en.handBankrupt : en.handEmpty}</p>
            )}
          </div>
        </div>
      </section>

      {overlayOpen && (
        <Results
          state={shown}
          nameOf={nameOf}
          titles={roundTitles!}
          deadline={deadline ?? null}
          isHost={state.hostId === you}
          onNext={() => send({ type: 'next' })}
          onRematch={() => send({ type: 'rematch' })}
          onQuick={tableMode === 'ranked' ? () => void nextQuick() : undefined}
          mode={tableMode}
        />
      )}

      {logOpen && (
        <LogSheet
          entries={stage.log}
          round={seen.round}
          you={you}
          nameOf={nameOf}
          titleOfPlace={(place) => TITLE_LABEL[titleForPlace(place, seats.length)]}
          onClose={() => setLogOpen(false)}
        />
      )}
      {infoOpen && <RoundInfo state={shown} mode={tableMode} titleLabel={TITLE_LABEL} onClose={() => setInfoOpen(false)} />}

      {confirmLeave && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="leave-title">
          <div className="panel leave-panel">
            <h2 id="leave-title">{en.leaveTitle}</h2>
            <p>
              {en.leaveBody1}
              <br />
              {tableMode === 'solo' ? '' : en.leaveBody2}
              {tableMode === 'solo' ? '' : <br />}
              {en.leaveBody3}
            </p>
            <div className="actions">
              <button className="btn ghost" onClick={() => setConfirmLeave(false)} autoFocus>
                {en.leaveStay}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  leave();
                  router.push('/');
                }}
              >
                {en.leave}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>,
  );
}

function Results(props: {
  state: TableState;
  nameOf: (id: PlayerId) => string;
  titles: Record<PlayerId, Title>;
  deadline: number | null;
  isHost: boolean;
  onNext: () => void;
  onRematch: () => void;
  onQuick?: () => void;
  mode: Mode;
}) {
  const { state, nameOf, titles, deadline, isHost, onNext, onRematch, onQuick, mode } = props;
  const { view, standings } = state;
  const matchOver = view.phase === 'matchEnd' && !!standings;
  const order = matchOver ? standings! : view.placement!;
  const score = (id: PlayerId) => view.players.find((p) => p.id === id)?.score ?? 0;
  const solo = mode === 'solo';
  const rated = matchOver && mode === 'ranked' ? (state.rating?.[view.you] ?? null) : null;
  const ratedTier = rated ? tierFor(rated.after) : null;
  const ratedDelta = rated ? rated.after - rated.before : 0;

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="result-title">
      <div className="panel">
        <h2 id="result-title">{matchOver ? en.finalScore : en.roundOver(view.round)}</h2>
        <ol className="ranking">
          {order.map((id, i) => (
            <li key={id} className={id === view.you ? 'you' : ''}>
              <span className="place">{i + 1}</span>
              <span className="name">{nameOf(id)}</span>
              {id === view.you && <span className="tag me-tag">{en.you}</span>}
              {!matchOver && <span className="tag">{TITLE_LABEL[titles[id]!]}</span>}
              <span className="points">{en.points(score(id))}</span>
            </li>
          ))}
        </ol>
        {rated && ratedTier && (
          <div className="rated">
            <RankBadge rating={rated.after} />
            <div className="rated-text">
              <span className="rated-tier">
                <b>{tierName(ratedTier)}</b>
                <Stars rating={rated.after} />
              </span>
              <span className="rated-bar" role="img" aria-label={ratedTier.next ? en.ratedToNext(ratedTier.next - rated.after) : en.ratedTopReached}>
                <i style={{ width: `${ratedTier.next ? Math.max(4, Math.min(100, ((rated.after - ratedTier.floor) / (ratedTier.next - ratedTier.floor)) * 100)) : 100}%` }} />
              </span>
              <span className="rated-next">
                <b>{en.ratedPoints(chips(rated.after))}</b> {ratedTier.next ? en.ratedNext(chips(ratedTier.next)) : en.ratedTop}
              </span>
            </div>
            <span className={`rated-delta${ratedDelta < 0 ? ' minus' : ''}`}>
              {ratedDelta > 0 ? '+' : ratedDelta < 0 ? '-' : '±'}
              {Math.abs(ratedDelta)}
            </span>
          </div>
        )}
        {matchOver ? (
          <div className="actions">
            <Link href="/" className="btn ghost">
              {en.toStart}
            </Link>
            {onQuick && (
              <button className="btn ghost" onClick={onQuick}>
                {en.findMatch}
              </button>
            )}
            {solo ? (
              <button className="btn primary" onClick={onRematch}>
                {en.again}
              </button>
            ) : isHost ? (
              <button className="btn primary" onClick={onRematch}>
                {en.backToRoom}
              </button>
            ) : (
              <span className="waiting">{en.hostReopens}</span>
            )}
          </div>
        ) : (
          <div className="actions">
            <button className="btn primary" onClick={onNext} autoFocus>
              {en.nextRound}
              <Countdown deadline={deadline} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
