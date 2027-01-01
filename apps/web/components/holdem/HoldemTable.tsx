'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { evaluate, type Card, type LegalActions, type PlayerId } from '@tycoon/holdem';
import type { Emote, HoldemMode, HoldemSeat, HoldemTableSettings, Visibility } from '@tycoon/protocol';
import { HTTP_SERVER } from '../../lib/config';
import { useAccount } from '../account';
import { Art, artUrl, backImage, feltImage } from '../Art';
import { ART_SLOTS } from '../art-slots';
import { CardBack, CardMotifs, CardView } from '../CardView';
import { EMOTE_LABEL, Emotes } from '../Emotes';
import { NameGate, Rejected } from '../Room';
import { initSound, isMuted, playSfx, setMuted } from '../sound';
import { chips, en } from '../strings';
import { HoldemRoom } from './HoldemRoom';
import { portraitOf } from './portrait';
import { HistorySheet, MatchInfo } from './HoldemSheets';
import type { Display, DSeat } from './stage';
import { useHoldemStage } from './useHoldemStage';
import { useHoldemTable, type HoldemState } from './useHoldemTable';

const H = en.holdem;
const EMOTE_SHOW_MS = 2500;
const RULES_HREF = '/regeln?game=holdem';

function useTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [active]);
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(TEXTAREA|SELECT)$/.test(target.tagName) || (target instanceof HTMLInputElement && target.type !== 'range'));

const unfocus = (event: MouseEvent<HTMLElement>) => {
  if (event.detail > 0) event.currentTarget.blur();
};

// ---------------------------------------------------------------------------
// Where the seats stand. Percent of the table area; x/y for phones in portrait, wx/wy for wide screens.
// ---------------------------------------------------------------------------

interface Spot {
  x: number;
  y: number;
  /** Where this seat's bet lies: pixels from the middle of the seat, towards the table. */
  dx: number;
  dy: number;
  side: 'l' | 'r' | 'm';
}

const SLOT = {
  BL: { x: 11.5, y: 77, dx: 76, dy: 12, side: 'l' },
  ML: { x: 11.5, y: 39.5, dx: 76, dy: 12, side: 'l' },
  TL: { x: 11.5, y: 10.5, dx: 0, dy: 56, side: 'l' },
  T: { x: 50, y: 9.5, dx: 0, dy: 56, side: 'm' },
  TR: { x: 88.5, y: 10.5, dx: 0, dy: 56, side: 'r' },
  MR: { x: 88.5, y: 39.5, dx: -76, dy: 12, side: 'r' },
  BR: { x: 88.5, y: 77, dx: -76, dy: 12, side: 'r' },
} as const satisfies Record<string, Spot>;

/** Clockwise from your left hand. */
const PHONE: Record<number, (keyof typeof SLOT)[]> = {
  1: ['T'],
  2: ['TL', 'TR'],
  3: ['ML', 'T', 'MR'],
  4: ['ML', 'TL', 'TR', 'MR'],
  5: ['ML', 'TL', 'T', 'TR', 'MR'],
  6: ['BL', 'ML', 'TL', 'TR', 'MR', 'BR'],
  7: ['BL', 'ML', 'TL', 'T', 'TR', 'MR', 'BR'],
};

/** Your own bet lies on the near rim; your winnings fly on to your plate below it. */
const MY_BET = { x: 50, y: 100, wx: 50, wy: 100, dx: 0, dy: -18, wdx: 0, wdy: -22 };
const MY_SEAT = { x: 50, y: 108, wx: 50, wy: 108 };

/** Half the box a wide seat takes plus half a bet: the bet lies just outside of it, on the line to the middle. */
const WIDE_REACH = { x: 112, y: 76 };

function wide(i: number, n: number): { wx: number; wy: number; wdx: number; wdy: number } {
  const angle = (2 * Math.PI * (i + 1)) / (n + 1);
  const wx = 50 - 42 * Math.sin(angle);
  const wy = 47 + 35 * Math.cos(angle);
  // Direction to the middle in rough pixels of a wide felt, cut where it leaves the seat's box.
  const px = (50 - wx) * 12;
  const py = (50 - wy) * 4.6;
  const t = Math.min(WIDE_REACH.x / Math.max(1, Math.abs(px)), WIDE_REACH.y / Math.max(1, Math.abs(py)));
  return { wx, wy, wdx: Math.round(px * t), wdy: Math.round(py * t) };
}

function place(i: number, n: number) {
  const slot: Spot = SLOT[(PHONE[n] ?? PHONE[7]!)[i] ?? 'T'];
  return { ...slot, ...wide(i, n) };
}

const at = (x: number, y: number, wx: number, wy: number) => ({ '--x': x, '--y': y, '--wx': wx.toFixed(2), '--wy': wy.toFixed(2) }) as CSSProperties;
const betAt = (p: { x: number; y: number; wx: number; wy: number; dx: number; dy: number; wdx: number; wdy: number }) =>
  ({ ...at(p.x, p.y, p.wx, p.wy), '--dx': p.dx, '--dy': p.dy, '--wdx': p.wdx, '--wdy': p.wdy }) as CSSProperties;

// ---------------------------------------------------------------------------
// Small parts
// ---------------------------------------------------------------------------

/** The ring that drains with the time left, the seconds inside. */
const Clock = memo(function Clock({ deadline, total }: { deadline: number; total: number }) {
  useTick(true);
  const left = Math.max(0, deadline - Date.now());
  const seconds = Math.ceil(left / 1000);
  const fraction = Math.min(1, left / (total * 1000));
  return (
    <span className={`h-clock${seconds <= 5 ? ' low' : ''}`} role="timer" aria-label={H.seconds(seconds)}>
      <svg viewBox="0 0 36 36" aria-hidden>
        <circle className="t" cx="18" cy="18" r="15" />
        <circle className="r" cx="18" cy="18" r="15" pathLength={100} strokeDasharray="100" strokeDashoffset={100 - fraction * 100} transform="rotate(-90 18 18)" />
      </svg>
      <b>{seconds}</b>
    </span>
  );
});

function ChipIcon() {
  return (
    <svg className="h-chip-ic" viewBox="0 0 20 20" aria-hidden>
      <circle cx="10" cy="10" r="8.5" />
      <path d="M10 1.5v3.2M10 15.3v3.2M1.5 10h3.2M15.3 10h3.2" />
      <circle className="in" cx="10" cy="10" r="3.6" />
    </svg>
  );
}

function lastLabel(seat: DSeat): { text: string; tone: 'plain' | 'hot' | 'dim' } | null {
  if (seat.out) return { text: seat.place ? H.place(seat.place) : H.out, tone: 'dim' };
  if (!seat.inHand) return null;
  if (seat.folded) return { text: H.fold, tone: 'dim' };
  if (seat.allIn) return { text: H.allIn, tone: 'hot' };
  const last = seat.last;
  if (!last) return null;
  switch (last.kind) {
    case 'check':
      return { text: H.check, tone: 'plain' };
    case 'call':
      return { text: H.callAmount(chips(last.amount)), tone: 'plain' };
    case 'bet':
      return { text: H.betAmount(chips(last.amount)), tone: 'plain' };
    case 'raise':
      return { text: H.raiseTo(chips(last.amount)), tone: 'plain' };
    default:
      return null;
  }
}

/** A face-up card of the table. `win` lifts it, `lose` steps it back once the winning five are marked. */
function TableCard({ card, win, lose }: { card: Card; win?: boolean; lose?: boolean }) {
  return (
    <span className={`h-card${win ? ' win' : ''}${lose ? ' lose' : ''}`}>
      <CardView card={card} />
    </span>
  );
}

interface PodProps {
  seat: DSeat;
  info: HoldemSeat | undefined;
  pos: ReturnType<typeof place>;
  back: string;
  active: boolean;
  deadline: number | null;
  turnSeconds: number;
  dealer: boolean;
  blind: 'sb' | 'bb' | null;
  equity: number | null;
  winCards: string[];
  dealIndex: number;
  dealKey: number;
  say: { key: number; text: string } | null;
}

/** An opponent: portrait, cards, name and chips, and what they just did. */
const Pod = memo(function Pod(props: PodProps) {
  const { seat, info, pos, active, deadline, turnSeconds, dealer, blind, equity, winCards, say } = props;
  const name = info?.name ?? '?';
  const label = lastLabel(seat);
  const marking = winCards.length > 0;
  const state = `${active ? ' active' : ''}${seat.folded || !seat.inHand ? ' folded' : ''}${seat.allIn && !seat.folded && !seat.out ? ' allin' : ''}${seat.out ? ' out' : ''}${info && (!info.connected || info.away) ? ' off' : ''}${seat.won > 0 ? ' winner' : ''}`;
  return (
    <div
      className={`h-seat side-${pos.side}${state}`}
      data-seat={seat.id}
      style={{ ...at(pos.x, pos.y, pos.wx, pos.wy), '--back': props.back, '--di': props.dealIndex } as CSSProperties}
      role="group"
      aria-label={H.seatLabel(name, chips(seat.stack))}
    >
      <div className="h-pic">
        <Art slot={portraitOf({ id: seat.id, name, bot: info?.bot ?? false, look: info?.look })} size="mini" fill glyph={Array.from(name.trim())[0]?.toUpperCase() ?? '?'} />
        {active && deadline !== null && <Clock deadline={deadline} total={turnSeconds} />}
        {dealer && (
          <b className="h-dealer" title={H.dealer} aria-label={H.dealer}>
            {H.dealerShort}
          </b>
        )}
      </div>
      {seat.cards > 0 && (
        <div className={`h-hole${seat.hole ? ' up' : ''}`} key={seat.hole ? 'up' : `down-${props.dealKey}`}>
          {seat.hole
            ? seat.hole.map((c) => <TableCard key={c.id} card={c} win={marking && winCards.includes(c.id)} lose={marking && !winCards.includes(c.id)} />)
            : [0, 1].map((k) => (
                <span key={k} className="h-card back" style={{ '--k': k } as CSSProperties} aria-label={H.cardHidden}>
                  <CardBack image={props.back} />
                </span>
              ))}
        </div>
      )}
      <div className="h-plate">
        <span className="h-name">{name}</span>
        <span className="h-stack">
          {seat.out ? H.out : chips(seat.stack)}
          {blind && (
            <i className={`h-blind ${blind}`} title={blind === 'sb' ? H.smallBlind : H.bigBlind}>
              {blind === 'sb' ? H.smallBlindShort : H.bigBlindShort}
            </i>
          )}
        </span>
      </div>
      {equity !== null ? (
        <span className="h-tag eq" aria-label={H.winChanceLabel(name, equity)}>
          {H.winChance(equity)}
        </span>
      ) : seat.won > 0 ? (
        <span className="h-tag won">{H.won(chips(seat.won))}</span>
      ) : info && (info.away || !info.connected) && !seat.out && !label ? (
        <span className="h-tag dim">{H.away}</span>
      ) : (
        label && (
          <span className={`h-tag ${label.tone}`} key={label.text}>
            {label.text}
          </span>
        )
      )}
      {say && (
        <span className="h-say" key={say.key}>
          {say.text}
        </span>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Bet sizer
// ---------------------------------------------------------------------------

interface Range {
  min: number;
  max: number;
  step: number;
}

function rangeOf(legal: LegalActions, bigBlind: number): Range | null {
  if (!legal.canBet && !legal.canRaise) return null;
  const max = legal.maxRaiseTo;
  const min = Math.min(max, legal.canBet ? legal.minBet : legal.minRaiseTo);
  if (max <= 0) return null;
  return { min, max, step: Math.max(1, Math.round(bigBlind / 2)) };
}

const clamp = (value: number, range: Range) => Math.max(range.min, Math.min(range.max, Math.round(value)));

/** "Raise to" for a share of the pot: the call first, then that share of what the pot holds after it. */
function potSized(legal: LegalActions, share: number): number {
  return legal.currentBet + Math.round((legal.pot + legal.callAmount) * share);
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

export function HoldemTable(props: { tableId: string; visibility: Visibility; mode: HoldemMode; settings: HoldemTableSettings | null; mock?: { scene: string | null } | null }) {
  const { tableId, visibility, mode, settings } = props;
  const { account } = useAccount();
  const mockScene = props.mock ? props.mock.scene : undefined;
  const accountName = account?.name;
  const accountLook = account?.look;
  // The dev mock starts once the account is known, so the seat carries the real name and look.
  const create = useMemo(
    () => ({ visibility, mode, settings, mock: mockScene === undefined ? null : { scene: mockScene, name: accountName ?? 'You', look: accountLook } }),
    [visibility, mode, settings, mockScene, accountName, accountLook],
  );
  const { state, inbox, inboxKey, lobby, connection, needsName, rejected, error, emote, send, rejoin, leave } = useHoldemTable(tableId, create);
  const stage = useHoldemStage(inbox, inboxKey, !!lobby);
  const router = useRouter();

  const [confirmLeave, setConfirmLeave] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [emotesOpen, setEmotesOpen] = useState(false);
  const [said, setSaid] = useState<Record<PlayerId, { key: number; emote: Emote }>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [muted, setMutedState] = useState(false);
  const [sizerOpen, setSizerOpen] = useState(false);
  const [amount, setAmount] = useState(0);
  const [pre, setPre] = useState<'checkFold' | 'callAny' | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const slider = useRef<HTMLInputElement>(null);
  const keys = useRef<{ fold?: () => void; call?: () => void; raise?: () => void; enter?: () => void; close?: () => boolean }>({});

  useEffect(() => {
    initSound();
    setMutedState(isMuted());
  }, []);

  /** Straight to another public table. */
  const nextQuick = useCallback(async () => {
    try {
      const response = await fetch(`${HTTP_SERVER}/holdem/quick`);
      const { tableId: next } = (await response.json()) as { tableId: string };
      if (!next || next === tableId) return router.replace('/?game=holdem');
      router.replace(`/holdem/${next}?mode=ranked`);
    } catch {
      router.replace('/?game=holdem');
    }
  }, [router, tableId]);

  // Quick play can point at a table that filled up a moment ago: look for the next one instead of a dead end.
  const quickRetries = useRef(0);
  useEffect(() => {
    if (visibility !== 'public' || (rejected !== 'full' && rejected !== 'inProgress')) return;
    if (quickRetries.current++ >= 3) return;
    const timer = setTimeout(() => void nextQuick(), 600);
    return () => clearTimeout(timer);
  }, [rejected, visibility, nextQuick]);

  const seatInfo = useMemo(() => new Map(state?.seats.map((s) => [s.id, s])), [state?.seats]);
  const nameOf = useCallback((id: PlayerId) => seatInfo.get(id)?.name ?? '?', [seatInfo]);

  const flash = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2200);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => {
    if (error) flash(H.errors[error.code] ?? error.code);
  }, [error, flash]);

  // A reaction shows at its sender for a moment.
  useEffect(() => {
    if (!emote) return;
    const { key, from } = emote;
    setSaid((prev) => ({ ...prev, [from]: { key, emote: emote.emote } }));
    playSfx('emote');
    setTimeout(
      () =>
        setSaid((prev) => {
          if (prev[from]?.key !== key) return prev;
          const next = { ...prev };
          delete next[from];
          return next;
        }),
      EMOTE_SHOW_MS,
    );
  }, [emote]);

  const view = state?.view ?? null;
  const d = stage.display;
  const you = view?.you ?? null;
  // You act on the live state, and only once the table on screen has caught up with it.
  const legal = view && !stage.busy && view.phase === 'betting' && view.turn === you ? view.legal : null;
  const bigBlind = view?.blinds.big ?? 0;
  const range = useMemo(() => (legal ? rangeOf(legal, bigBlind) : null), [legal, bigBlind]);
  const myTurn = !!legal;
  const handNo = view?.handNo ?? 0;

  useEffect(() => {
    if (myTurn) playSfx('turn');
  }, [myTurn]);

  // A new turn starts with the sizer closed and the smallest legal amount.
  const turnKey = legal ? `${handNo}-${view?.street}-${legal.currentBet}-${legal.bet}` : '';
  useEffect(() => {
    setSizerOpen(false);
    if (range) setAmount(range.min);
  }, [turnKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setPre(null), [handNo]);

  const act = useCallback(
    (action: 'fold' | 'check' | 'call' | 'allIn') => {
      send({ type: 'action', action });
      setSizerOpen(false);
      setPre(null);
    },
    [send],
  );

  // What you chose ahead of your turn is played the moment the turn arrives.
  useEffect(() => {
    if (!legal || !pre) return;
    if (legal.canCheck) act('check');
    else if (pre === 'callAny' && legal.canCall) act('call');
    else if (pre === 'checkFold' && legal.canFold) act('fold');
    else setPre(null);
  }, [legal, pre, act]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const key = event.key.toLowerCase();
      if (event.key === 'Escape') {
        keys.current.close?.();
      } else if (event.repeat) {
        return;
      } else if (key === 'f') {
        keys.current.fold?.();
      } else if (key === 'c') {
        keys.current.call?.();
      } else if (key === 'r') {
        if (keys.current.raise) {
          event.preventDefault();
          keys.current.raise();
        }
      } else if (event.key === 'Enter') {
        // Buttons and links keep their own Enter; anywhere else it confirms the open bet.
        if (target?.closest('button, a')) return;
        if (!keys.current.enter) return;
        event.preventDefault();
        keys.current.enter();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeTop = (): boolean => {
    if (emotesOpen) setEmotesOpen(false);
    else if (confirmLeave) setConfirmLeave(false);
    else if (infoOpen) setInfoOpen(false);
    else if (logOpen) setLogOpen(false);
    else if (sizerOpen) setSizerOpen(false);
    else return false;
    return true;
  };
  keys.current = { close: closeTop };

  if (needsName) return <NameGate onDone={rejoin} />;
  if (rejected) return <Rejected reason={rejected} onRetry={rejoin} />;
  if (lobby) return <HoldemRoom lobby={lobby} send={send} onLeave={leave} />;
  if (!state || !view || !d) {
    return (
      <main className="stage center">
        <p className="status">{connection === 'closed' ? en.reconnecting : en.connecting}</p>
      </main>
    );
  }

  const tableMode = state.mode;
  const seats = d.seats;
  const myIndex = Math.max(0, seats.findIndex((s) => s.id === you));
  const me = seats[myIndex]!;
  const mine = me.id === you;
  const others = [...seats.slice(myIndex + 1), ...seats.slice(0, myIndex)];
  const myInfo = seatInfo.get(me.id);
  const myLook = myInfo?.look ?? account?.look;
  const felt = feltImage(myLook);
  const noBack = backImage(null);
  const backOf = (id: PlayerId) => (seatInfo.get(id)?.look ? backImage(seatInfo.get(id)!.look) : noBack);

  const synced = !stage.busy;
  const betting = d.phase === 'betting';
  const turnId = betting ? d.turn : null;
  const deadline = synced && state.deadline && view.phase === 'betting' ? state.deadline : null;
  const turnSeconds = state.settings.turnSeconds;
  const bets = seats.reduce((sum, s) => sum + s.bet, 0);
  const potTotal = d.pot + bets;
  const pots = synced && view.phase === 'betting' ? view.pots : !betting && view.lastHand && view.lastHand.handNo === d.handNo ? view.lastHand.pots : [];
  const marking = d.winCards.length > 0;
  const blindOf = (seat: DSeat): 'sb' | 'bb' | null => (seat.inHand || d.phase === 'betting' ? (seat.seat === d.bbSeat ? 'bb' : seat.seat === d.sbSeat ? 'sb' : null) : null);
  const sayOf = (id: PlayerId) => (said[id] ? { key: said[id]!.key, text: EMOTE_LABEL[said[id]!.emote] } : null);

  // Your own hand in words, from the flop on. Computed here so it follows the board on screen, not the one still to come.
  const myHand = me.hole && me.hole.length === 2 && d.board.length >= 3 && !me.folded ? evaluate([...me.hole, ...d.board]).name : null;
  const myLabel = lastLabel(me);
  const myEquity = d.equity?.[me.id] ?? null;

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setMutedState(next);
    if (!next) playSfx('turn');
  };

  // ----- acting -----
  const sized = range ? clamp(amount, range) : 0;
  const confirmBet = () => {
    if (!legal || !range) return;
    if (sized >= range.max) send({ type: 'action', action: 'allIn' });
    else send({ type: 'action', action: legal.canBet ? 'bet' : 'raise', amount: sized });
    setSizerOpen(false);
    setPre(null);
  };
  const openSizer = () => {
    if (!range) return;
    setSizerOpen(true);
    setAmount((now) => clamp(now || range.min, range));
    requestAnimationFrame(() => slider.current?.focus());
  };
  const callOrCheck = legal ? (legal.canCheck ? () => act('check') : legal.canCall ? () => act('call') : undefined) : undefined;
  const overlayOpen = d.phase === 'matchEnd' && synced && !!state.standings;
  keys.current = overlayOpen
    ? { close: closeTop }
    : {
        fold: legal?.canFold ? () => act('fold') : undefined,
        call: callOrCheck,
        raise: range ? openSizer : undefined,
        enter: sizerOpen && range ? confirmBet : undefined,
        close: closeTop,
      };

  // Only while the hand is really still being played: not under the result of a hand that is already over.
  const canPre = mine && betting && view.phase === 'betting' && view.handNo === d.handNo && d.spot?.kind !== 'win' && !myTurn && me.inHand && !me.folded && !me.allIn && !me.out && !d.runout;
  const waitingName = turnId && turnId !== you ? nameOf(turnId) : null;
  const betLabel = !legal || !range ? '' : sized >= range.max ? H.allInAmount(chips(range.max)) : legal.canBet ? H.betAmount(chips(sized)) : H.raiseTo(chips(sized));

  let spotText: { head: string; sub?: string | null; tone: string } | null = null;
  if (d.spot?.kind === 'win') {
    const winners = d.spot.players;
    spotText =
      winners.length === 1
        ? { head: winners[0] === you ? H.youWin(chips(d.spot.amount)) : H.wins(nameOf(winners[0]!), chips(d.spot.amount)), sub: d.spot.hand, tone: winners[0] === you ? 'mine' : 'win' }
        : { head: H.splitPot, sub: `${H.splitNames(winners.map((w) => (w === you ? H.you : nameOf(w))).join(' and '), chips(d.spot.amount))}${d.spot.hand ? `. ${d.spot.hand}` : ''}`, tone: 'win' };
  } else if (d.spot?.kind === 'bust') {
    spotText = { head: d.spot.player === you ? H.youBusted(d.spot.place) : H.busted(nameOf(d.spot.player), d.spot.place), tone: 'bust brief' };
  } else if (d.spot?.kind === 'level') {
    spotText = { head: H.levelUp(chips(d.spot.blinds.small), chips(d.spot.blinds.big)), tone: 'brief' };
  } else if (d.spot?.kind === 'runout') {
    spotText = { head: H.allInRunout, tone: 'brief' };
  }

  const next = view.nextBlinds;

  return (
    <main
      className={`stage table holdem n${others.length}${myTurn ? ' my-turn' : ''}${sizerOpen && range ? ' sizing' : ''}${d.collecting ? ' collecting' : ''}`}
      data-felt={myLook?.table ?? 'table-1'}
      style={{ '--felt': felt } as CSSProperties}
    >
      <RoomArt mode={tableMode} />
      <CardMotifs />
      <p className="sr-only" aria-live="polite">
        {spotText ? `${spotText.head}. ` : ''}
        {myTurn ? H.yourTurn : waitingName ? H.waitingFor(waitingName) : ''}
      </p>

      <header className="topbar h-top">
        <Link href="/?game=holdem" className="logo small">
          {H.name}
        </Link>
        <button
          type="button"
          className={`chip round${infoOpen ? ' on' : ''}`}
          onClick={() => setInfoOpen((open) => !open)}
          aria-haspopup="dialog"
          aria-expanded={infoOpen}
          title={H.info}
        >
          {H.hand(d.handNo)}
          <i className="caret" aria-hidden />
        </button>
        <span className="chip h-level">{H.blinds(chips(d.blinds.small), chips(d.blinds.big))}</span>
        <span className="chip h-next">{next ? H.nextBlinds(chips(next.small), chips(next.big), view.handsLeftOnLevel) : H.lastLevel}</span>
        <div className="chips">
          {connection !== 'open' && <span className="chip hot">{en.connectionLost}</span>}
          <a className="chip h-help" href={RULES_HREF} target="_blank" rel="noreferrer" aria-label={H.rules} title={H.rules}>
            ?
          </a>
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

      <section className="h-felt">
        <div className="h-oval" aria-hidden />

        {others.map((seat, i) => (
          <Pod
            key={seat.id}
            seat={seat}
            info={seatInfo.get(seat.id)}
            pos={place(i, others.length)}
            back={backOf(seat.id)}
            active={turnId === seat.id}
            deadline={turnId === seat.id ? deadline : null}
            turnSeconds={turnSeconds}
            dealer={d.button === seat.seat}
            blind={blindOf(seat)}
            equity={d.equity?.[seat.id] ?? null}
            winCards={d.winCards}
            dealIndex={i + 1}
            dealKey={d.dealKey}
            say={sayOf(seat.id)}
          />
        ))}

        {others.map((seat, i) => {
          if (!seat.bet) return null;
          const pos = place(i, others.length);
          return (
            <span key={seat.id} className="h-bet" style={betAt(pos)}>
              <ChipIcon />
              {chips(seat.bet)}
            </span>
          );
        })}
        {me.bet > 0 && (
          <span className="h-bet mine" style={betAt(MY_BET)}>
            <ChipIcon />
            {chips(me.bet)}
          </span>
        )}

        <div className="h-pot" aria-live="off">
          {potTotal > 0 && (
            <b className="h-pot-total" key={d.collecting ? 'c' : 'p'}>
              <ChipIcon />
              {H.potAmount(chips(potTotal))}
            </b>
          )}
          {pots.length > 1 && (
            <ul className="h-pots">
              {pots.map((pot, i) => (
                <li key={i}>
                  <span>{i === 0 ? H.mainPot : H.sidePot(i)}</span> <b>{chips(pot.amount)}</b>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={`h-board${marking ? ' marking' : ''}`} role="group" aria-label={H.board}>
          {[0, 1, 2, 3, 4].map((i) => {
            const card = d.board[i];
            return card ? (
              <TableCard key={card.id} card={card} win={marking && d.winCards.includes(card.id)} lose={marking && !d.winCards.includes(card.id)} />
            ) : (
              <span key={`e${i}`} className="h-card empty" aria-hidden />
            );
          })}
        </div>

        {spotText && d.spot && (
          <div className={`h-spot ${spotText.tone}`} key={d.spot.key} role="status">
            <b>{spotText.head}</b>
            {spotText.sub && <span>{spotText.sub}</span>}
          </div>
        )}

        {d.awards.map((award) => {
          const i = others.findIndex((s) => s.id === award.player);
          const pos = i < 0 ? MY_SEAT : place(i, others.length);
          return (
            <span key={award.key} className="h-award" style={at(pos.x, pos.y, pos.wx, pos.wy)} aria-hidden>
              <ChipIcon />
              {chips(award.amount)}
            </span>
          );
        })}
      </section>

      <section className={`h-me${mine && turnId === you ? ' active' : ''}${me.folded || !me.inHand ? ' folded' : ''}${me.won > 0 ? ' winner' : ''}${me.out ? ' out' : ''}`} data-seat={me.id}>
        <div className={`h-seat me${mine && turnId === you ? ' active' : ''}${me.folded || !me.inHand ? ' folded' : ''}${me.allIn && !me.folded && !me.out ? ' allin' : ''}${me.won > 0 ? ' winner' : ''}${me.out ? ' out' : ''}`}>
          <div className="h-pic">
            <Art slot={portraitOf({ id: me.id, name: myInfo?.name ?? '', bot: myInfo?.bot ?? false, look: myLook })} size="mini" fill glyph={Array.from((myInfo?.name ?? '?').trim())[0]?.toUpperCase() ?? '?'} />
            {mine && turnId === you && deadline !== null && <Clock deadline={deadline} total={turnSeconds} />}
            {d.button === me.seat && (
              <b className="h-dealer" title={H.dealer} aria-label={H.dealer}>
                {H.dealerShort}
              </b>
            )}
          </div>
          <div className="h-plate">
            <span className="h-name">{myInfo?.name ?? H.you}</span>
            <span className="h-stack">
              {me.out ? (me.place ? H.place(me.place) : H.out) : chips(me.stack)}
              {blindOf(me) && <i className={`h-blind ${blindOf(me)}`}>{blindOf(me) === 'sb' ? H.smallBlindShort : H.bigBlindShort}</i>}
            </span>
          </div>
          {myEquity !== null ? (
            <span className="h-tag eq">{H.winChance(myEquity)}</span>
          ) : me.won > 0 ? (
            <span className="h-tag won">{H.won(chips(me.won))}</span>
          ) : (
            myLabel && !me.out && <span className={`h-tag ${myLabel.tone}`}>{myLabel.text}</span>
          )}
          {sayOf(me.id) && (
            <span className="h-say" key={sayOf(me.id)!.key}>
              {sayOf(me.id)!.text}
            </span>
          )}
        </div>

        <div className={`h-mycards${me.hole ? '' : ' none'}`} key={`deal-${d.dealKey}-${me.hole ? 1 : 0}`} aria-label={H.yourCards}>
          {me.hole?.map((c) => <TableCard key={c.id} card={c} win={marking && d.winCards.includes(c.id)} lose={marking && !d.winCards.includes(c.id)} />)}
          {myHand && <span className="h-hand-name">{myHand}</span>}
        </div>

        <div className="tools h-tools">
          <Emotes open={emotesOpen} onOpen={setEmotesOpen} onSend={(kind) => send({ type: 'emote', emote: kind })} />
          <button
            type="button"
            className={`tool log-btn${logOpen ? ' on' : ''}`}
            onClick={(event) => (unfocus(event), setLogOpen((open) => !open))}
            aria-expanded={logOpen}
            aria-haspopup="dialog"
            aria-label={H.historyTitle}
            title={H.historyTitle}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <path d="M5 6h2M10 6h9M5 12h2M10 12h9M5 18h2M10 18h6" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" />
            </svg>
            <span className="tool-label">{H.history}</span>
          </button>
        </div>
        {toast && (
          <div className="toast" role="alert">
            {toast}
          </div>
        )}
      </section>

      <section className="h-actions">
        {legal && range && sizerOpen && (
          <div className="h-sizer" role="group" aria-label={H.sizer}>
            <div className="h-quick">
              <button type="button" onClick={() => setAmount(range.min)} aria-pressed={sized === range.min}>
                {H.sizerMin}
              </button>
              <button type="button" onClick={() => setAmount(clamp(potSized(legal, 0.5), range))}>
                {H.sizerHalf}
              </button>
              <button type="button" onClick={() => setAmount(clamp(potSized(legal, 1), range))}>
                {H.sizerPot}
              </button>
              <button type="button" className="max" onClick={() => setAmount(range.max)} aria-pressed={sized === range.max}>
                {H.sizerMax}
              </button>
            </div>
            <div className="h-slide">
              <button type="button" onClick={() => setAmount(clamp(sized - range.step * 2, range))} disabled={sized <= range.min} aria-label={H.sizerLess}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                  <path d="M5 12h14" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                </svg>
              </button>
              <input
                ref={slider}
                type="range"
                min={range.min}
                max={range.max}
                step={range.step}
                value={sized}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  // The last notch is always the whole stack, whatever the step.
                  setAmount(value + range.step > range.max ? range.max : clamp(value, range));
                }}
                aria-label={H.sizer}
                aria-valuetext={betLabel}
                style={{ '--fill': `${range.max > range.min ? ((sized - range.min) / (range.max - range.min)) * 100 : 100}%` } as CSSProperties}
              />
              <button type="button" onClick={() => setAmount(clamp(sized + range.step * 2, range))} disabled={sized >= range.max} aria-label={H.sizerMore}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
                  <path d="M5 12h14M12 5v14" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          </div>
        )}

        {legal ? (
          <div className="h-bar">
            <button type="button" className="btn ghost h-fold" disabled={!legal.canFold} onClick={() => act('fold')} aria-keyshortcuts="F">
              {H.fold}
            </button>
            <button type="button" className="btn primary h-call" disabled={!callOrCheck} onClick={callOrCheck} aria-keyshortcuts="C">
              {legal.canCheck ? H.check : legal.callIsAllIn ? H.allInAmount(chips(legal.callAmount)) : H.callAmount(chips(legal.callAmount))}
            </button>
            {range ? (
              sizerOpen ? (
                <button type="button" className="btn primary h-raise go" onClick={confirmBet} aria-keyshortcuts="Enter">
                  {betLabel}
                </button>
              ) : range.min >= range.max ? (
                <button type="button" className="btn primary h-raise" onClick={() => act('allIn')} aria-keyshortcuts="R">
                  {H.allInAmount(chips(range.max))}
                </button>
              ) : (
                <button type="button" className="btn primary h-raise" onClick={openSizer} aria-keyshortcuts="R" aria-expanded={false}>
                  {legal.canBet ? H.bet : H.raise}
                </button>
              )
            ) : (
              <span className="h-bar-gap" aria-hidden />
            )}
          </div>
        ) : mine && myInfo?.away && !me.out && d.phase !== 'matchEnd' ? (
          // Sitting out comes first: the way back has to be on screen whenever it is not your turn.
          <div className="h-bar idle">
            <span className="h-wait">{H.sittingOut}</span>
            <button type="button" className="btn primary" onClick={() => send({ type: 'sitIn' })}>
              {H.sitIn}
            </button>
          </div>
        ) : canPre ? (
          <div className="h-bar pre" role="group" aria-label={H.preLabel}>
            <span className="h-wait">{waitingName ? H.waitingFor(waitingName) : ''}</span>
            <button type="button" className="btn ghost" aria-pressed={pre === 'checkFold'} onClick={() => setPre((now) => (now === 'checkFold' ? null : 'checkFold'))}>
              {H.preCheckFold}
            </button>
            <button type="button" className="btn ghost" aria-pressed={pre === 'callAny'} onClick={() => setPre((now) => (now === 'callAny' ? null : 'callAny'))}>
              {H.preCallAny}
            </button>
          </div>
        ) : (
          <div className="h-bar idle">
            <span className="h-wait">{me.out ? H.watching : !betting && d.phase !== 'matchEnd' ? H.nextHand : waitingName ? H.waitingFor(waitingName) : ''}</span>
          </div>
        )}
        <p className="h-keys" aria-hidden>
          {H.keysHint}
        </p>
      </section>

      {overlayOpen && (
        <Standings
          state={state}
          nameOf={nameOf}
          isHost={state.hostId === you}
          onRematch={() => send({ type: 'rematch' })}
          onQuick={tableMode === 'ranked' ? () => void nextQuick() : undefined}
        />
      )}

      {logOpen && <HistorySheet log={stage.log} you={you} nameOf={nameOf} onClose={() => setLogOpen(false)} />}
      {infoOpen && <MatchInfo display={d} levels={view.settings.levels} handsLeft={view.handsLeftOnLevel} you={you} nameOf={nameOf} onClose={() => setInfoOpen(false)} />}

      {confirmLeave && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="h-leave-title">
          <div className="panel leave-panel">
            <h2 id="h-leave-title">{H.leaveTitle}</h2>
            <p>
              {H.leaveBody}
              {tableMode === 'ranked' && (
                <>
                  <br />
                  {H.leaveBodyRated}
                </>
              )}
            </p>
            <div className="actions">
              <button className="btn ghost" onClick={() => setConfirmLeave(false)} autoFocus>
                {en.leaveStay}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  leave();
                  router.push('/?game=holdem');
                }}
              >
                {en.leave}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

const ROOM_SLOT: Record<HoldemMode, string> = { ranked: 'hero-ranked', solo: 'hero-solo', friends: 'hero-friends' };

/** The room behind the table: the scene of the mode, dimmed. Decoration, so it loads late and fades in. */
const RoomArt = memo(function RoomArt({ mode }: { mode: HoldemMode }) {
  const url = artUrl(ROOM_SLOT[mode] in ART_SLOTS ? ROOM_SLOT[mode] : 'hero-start');
  const [wanted, setWanted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWanted(true), 600);
    return () => clearTimeout(timer);
  }, []);
  const seen = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth > 0) setLoaded(true);
  }, []);
  return (
    <div className={`room${loaded ? ' on' : ''}`} aria-hidden>
      {url && wanted && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" decoding="async" fetchPriority="low" ref={seen} onLoad={() => setLoaded(true)} />
      )}
    </div>
  );
});

function Standings(props: { state: HoldemState; nameOf: (id: PlayerId) => string; isHost: boolean; onRematch: () => void; onQuick?: () => void }): ReactNode {
  const { state, nameOf, isHost, onRematch, onQuick } = props;
  const { view, standings, mode } = state;
  const order = standings ?? [];
  const rated = mode === 'ranked' && view.you ? (state.rating?.[view.you] ?? null) : null;
  const delta = rated ? rated.after - rated.before : 0;
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="h-result-title">
      <div className="panel h-final">
        <h2 id="h-result-title">{H.finalTitle}</h2>
        <ol className="ranking">
          {order.map((id, i) => (
            <li key={id} className={id === view.you ? 'you' : ''}>
              <span className="place">{i + 1}</span>
              <span className="name">{nameOf(id)}</span>
              {id === view.you && <span className="tag me-tag">{en.you}</span>}
              {i === 0 && <span className="tag lg-tag hot">{H.winner}</span>}
            </li>
          ))}
        </ol>
        {rated && (
          <div className="rated h-rated">
            <div className="rated-text">
              <span className="rated-tier">
                <b>{H.ratingLabel}</b>
              </span>
              <span className="rated-next">
                <b>{H.ratingPoints(chips(rated.after))}</b>
              </span>
            </div>
            <span className={`rated-delta${delta < 0 ? ' minus' : ''}`}>
              {delta > 0 ? '+' : delta < 0 ? '-' : '±'}
              {Math.abs(delta)}
            </span>
          </div>
        )}
        <div className="actions">
          <Link href="/?game=holdem" className="btn ghost">
            {en.toStart}
          </Link>
          {mode === 'ranked' ? (
            // A ranked table has no room to go back to: the next match is another table.
            onQuick && (
              <button className="btn primary" onClick={onQuick}>
                {en.findMatch}
              </button>
            )
          ) : mode === 'solo' ? (
            <button className="btn primary" onClick={onRematch}>
              {H.again}
            </button>
          ) : isHost ? (
            <button className="btn primary" onClick={onRematch}>
              {en.backToRoom}
            </button>
          ) : (
            <span className="waiting">{en.hostReopens}</span>
          )}
        </div>
      </div>
    </div>
  );
}
