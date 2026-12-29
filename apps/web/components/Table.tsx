'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { JOKER_RANK, analyzeSet, beats, titlesFor, type PlayerId, type Title } from '@tycoon/engine';
import { tierFor, type BotLevel, type Mode, type Rounds, type Stake, type Visibility } from '@tycoon/protocol';
import { HTTP_SERVER, chips } from '../lib/config';
import { CardMotifs, CardView } from './CardView';
import { playableIds } from './hints';
import { angleOf, prefersReducedMotion, type Origin } from './motion';
import { RankBadge, Stars } from './parts';
import { Pile } from './Pile';
import { NameGate, Rejected, Room } from './Room';
import { Seat } from './Seat';
import { initSound, isMuted, playSfx, setMuted } from './sound';
import { useStage, type StageHooks } from './useStage';
import { useTable, type TableState } from './useTable';

const TITLE_LABEL: Record<Title, string> = {
  tycoon: 'Tycoon',
  rich: 'Reich',
  commoner: 'Bürger',
  poor: 'Arm',
  beggar: 'Bettler',
};

const ERROR_TEXT: Record<string, string> = {
  tooWeak: 'Zu schwach für den Stapel',
  wrongCount: 'Falsche Anzahl Karten',
  invalidSet: 'Keine gültige Kombination',
  notYourTurn: 'Du bist nicht dran',
  cannotPassOnLead: 'Du eröffnest, Passen geht nicht',
  cardNotInHand: 'Karte nicht auf der Hand',
  wrongPhase: 'Gerade nicht möglich',
  nothingToGive: 'Du musst nichts abgeben',
  badMessage: 'Ungültige Anfrage',
  notHost: 'Das kann nur der Host',
  chipsUnavailable: 'Chips konnten nicht gebucht werden',
};

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** Title a finishing place earns this round, e.g. first out of four is the tycoon. */
function titleForPlace(place: number, players: number): Title {
  const order = Array.from({ length: players }, (_, i) => (i === place - 1 ? 'x' : `#${i}`));
  return titlesFor(order)['x']!;
}

const SEAT_POS: Record<number, string[]> = { 1: ['mid'], 2: ['left', 'right'], 3: ['left', 'mid', 'right'] };

export function Table(props: { tableId: string; visibility: Visibility; stake: Stake; mode?: Mode; rounds?: Rounds; level?: BotLevel }) {
  const { tableId, visibility, stake, mode, rounds, level } = props;
  const create = useMemo(() => ({ visibility, stake, mode, rounds, level }), [visibility, stake, mode, rounds, level]);
  const { state, lobby, connection, needsName, rejected, error, send, rejoin, leave } = useTable(tableId, create);
  const router = useRouter();
  const [confirmLeave, setConfirmLeave] = useState(false);

  /** Straight to another public table at this stake. */
  const nextQuick = useMemo(
    () => async () => {
      try {
        const response = await fetch(`${HTTP_SERVER}/quick?stake=${stake}`);
        const { tableId: next } = (await response.json()) as { tableId: string };
        if (next === tableId) return router.replace('/');
        router.replace(`/tisch/${next}?mode=ranked&stake=${stake}`);
      } catch {
        router.replace('/');
      }
    },
    [router, stake, tableId],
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
  const now = useNow(!!(state?.deadline ?? lobby?.deadline));
  /** Latest keyboard actions; the listener itself is installed once. */
  const keys = useRef<{ enter?: () => void; pass?: () => void; clear?: () => void }>({});

  const root = useRef<HTMLElement>(null);
  /** Where just-played cards start their flight; filled right before the screen changes, read by the pile. */
  const origins = useRef(new Map<string, Origin>());
  /** Hand positions before the last change, for closing gaps smoothly. */
  const handBefore = useRef<Map<string, DOMRect> | null>(null);
  const stageHooks = useRef<StageHooks>({});
  const stage = useStage(state, stageHooks);
  const shown = stage.shown;

  useEffect(() => {
    initSound();
    setMutedState(isMuted());
  }, []);

  const nameOf = useMemo(() => {
    const names = new Map(state?.seats.map((s) => [s.id, s.name]));
    return (id: PlayerId) => names.get(id) ?? '?';
  }, [state?.seats]);

  stageHooks.current = {
    nameOf,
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
      } else if (event.key === 'Escape') {
        keys.current.clear?.();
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

  useEffect(() => {
    if (!error) return;
    setToast(ERROR_TEXT[error.code] ?? error.code);
    const timer = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(timer);
  }, [error]);

  if (!state) keys.current = {};
  if (needsName) return <NameGate onDone={rejoin} />;
  if (rejected) return <Rejected reason={rejected} onRetry={rejoin} />;
  if (lobby) return <Room lobby={lobby} now={now} send={send} chipsError={error?.code === 'chipsUnavailable'} />;
  if (!state || !shown) {
    return (
      <main className="stage center">
        <p className="status">{connection === 'closed' ? 'Keine Verbindung zum Tisch. Neuer Versuch …' : 'Verbinde mit dem Tisch …'}</p>
      </main>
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

  const myTurn = view.phase === 'play' && view.turn === you;
  const chosen = view.hand.filter((c) => selected.includes(c.id));
  const set = analyzeSet(chosen);
  const canPlay = myTurn && !!set && (!view.pile || beats(chosen, view.pile, view.revolution, view.rules));
  const canPass = myTurn && !!view.pile;
  const give = view.phase === 'exchange' ? view.yourGive : null;
  const canGive = !!give && chosen.length === give.count;

  // Hints: what cannot beat the pile is dimmed, what pairs up with the selection is marked.
  const playable = myTurn && view.pile ? playableIds(view.hand, view.pile, view.revolution, view.rules) : null;
  const chosenRanks = new Set(chosen.filter((c) => c.rank !== JOKER_RANK).map((c) => c.rank));
  const mateRank = !give && chosenRanks.size === 1 ? [...chosenRanks][0]! : null;

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const secondsLeft = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  const showTimer = secondsLeft !== null && (myTurn || !!give);

  const play = () => send({ type: 'play', cardIds: selected });
  const giveCards = () => send({ type: 'give', cardIds: selected });
  const pass = () => send({ type: 'pass' });
  // The result panel waits until the last card has landed.
  const overlayOpen = (seen.phase === 'roundEnd' || seen.phase === 'matchEnd') && !stage.busy && !!seen.placement;
  keys.current = overlayOpen
    ? {}
    : {
        enter: give ? (canGive ? giveCards : undefined) : canPlay ? play : undefined,
        pass: canPass ? pass : undefined,
        clear: () => setSelected([]),
      };

  // The overlap itself is computed in CSS from the real width (container units);
  // phones in portrait wrap the hand into two rows of `--half` cards.
  const count = seen.hand.length;
  const half = count > 7 ? Math.ceil(count / 2) : count;
  const lowTime = secondsLeft !== null && secondsLeft <= 10;

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setMutedState(next);
    if (!next) playSfx('turn');
  };

  let prompt: string;
  if (view.phase === 'exchange') {
    prompt = give
      ? `Gib ${give.count} ${give.count === 1 ? 'Karte' : 'Karten'} an ${nameOf(give.to)}`
      : `Kartentausch – warte auf ${view.waitingForGives.map(nameOf).join(', ')}`;
  } else if (myTurn) {
    prompt = view.pile ? 'Du bist dran' : 'Du eröffnest';
  } else if (view.turn) {
    prompt = me.place ? `Du bist fertig · ${nameOf(view.turn)} ist dran` : `${nameOf(view.turn)} ist dran`;
  } else {
    prompt = '';
  }

  const roundTitles = seen.placement ? titlesFor(seen.placement) : null;
  const rankOf = (place: number | null) =>
    place ? { place, label: TITLE_LABEL[titleForPlace(place, seats.length)] } : null;
  const myRank = rankOf(meSeen.place);
  const idle = seen.phase === 'play' ? 'Neuer Stich' : seen.phase === 'exchange' ? 'Kartentausch' : '';

  return (
    <main
      ref={root}
      className={`stage table${myTurn ? ' my-turn' : ''}${give ? ' giving' : ''}${stage.revolution ? ' revolution' : ''}`}
    >
      <CardMotifs />
      <p className="sr-only" aria-live="polite">
        {stage.note ? `${stage.note}. ` : ''}
        {view.revolution ? 'Revolution aktiv. ' : ''}
        {prompt}
      </p>

      <header className="topbar">
        <Link href="/" className="logo small">
          Tycoon
        </Link>
        <div className="chips">
          {tableMode === 'solo' ? <span className="chip">Solo</span> : <span className="chip">Einsatz {chips(state.stake)}</span>}
          <span className="chip">Runde {view.round}/{view.rules.rounds}</span>
          {stage.revolution && <span className="chip hot">Revolution</span>}
          {connection !== 'open' && <span className="chip hot">Verbindung weg …</span>}
          <button type="button" className="chip leave" onClick={() => setConfirmLeave(true)}>
            Verlassen
          </button>
          <button
            type="button"
            className={`chip sound${muted ? ' off' : ''}`}
            onClick={toggleMute}
            aria-pressed={!muted}
            aria-label={muted ? 'Ton einschalten' : 'Ton ausschalten'}
            title={muted ? 'Ton einschalten' : 'Ton ausschalten'}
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
              title={p.title ? TITLE_LABEL[p.title] : 'Neu'}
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
        <Pile trick={stage.trick} trickId={stage.trickId} sweep={stage.sweep} origins={origins} you={you} nameOf={nameOf} idle={idle} />
        {stage.banner && (
          <div className={`banner ${stage.banner.kind}`} key={stage.banner.key}>
            {stage.banner.text}
          </div>
        )}
      </section>

      <section className="me">
        <div className="me-bar">
          <div className={`me-plate${meSeen.cardCount === 1 && !myRank ? ' last' : ''}${myTurn ? ' active' : ''}`}>
            {stage.revolution && (
              <div className="rev-note">
                <b>Revolution</b> Stärke umgekehrt
              </div>
            )}
            <div className="plate">
              <span className="title-badge">{me.title ? TITLE_LABEL[me.title] : 'Neu am Tisch'}</span>
              {meSeen.bankrupt ? (
                <span className="rank-badge hot">Bankrott</span>
              ) : myRank ? (
                <span className="rank-badge">
                  <b>{myRank.place}.</b> {myRank.label}
                </span>
              ) : (
                <span className="left" aria-label={`${meSeen.cardCount} Karten`}>
                  <span className="k">Karten</span>
                  <b className="n" key={meSeen.cardCount}>
                    {meSeen.cardCount}
                  </b>
                </span>
              )}
              <span className="score">{me.score} P.</span>
            </div>
            {stage.passed.includes(you) && !myRank && <span className="bubble">Passt</span>}
          </div>

          <div className="cue">
            <span className={`prompt${myTurn || give ? ' go' : ''}`} key={myTurn || give ? 'go' : 'wait'}>
              {prompt}
            </span>
            {showTimer && (
              <div className={`timer${lowTime ? ' low' : ''}`} role="timer" aria-label={`Noch ${secondsLeft} Sekunden`}>
                <span className="track">
                  <i style={{ width: `${Math.max(0, Math.min(100, ((deadline! - now) / 30000) * 100))}%` }} />
                </span>
                <b>{secondsLeft}s</b>
              </div>
            )}
          </div>

          <div className="actions">
            {give ? (
              <button className="btn primary" disabled={!canGive} onClick={giveCards} aria-keyshortcuts="Enter" title="Enter">
                Abgeben
              </button>
            ) : (
              <>
                <button className="btn ghost" disabled={!canPass} onClick={pass} aria-keyshortcuts="P" title="Taste P">
                  Passen
                </button>
                <button className="btn primary" disabled={!canPlay} onClick={play} aria-keyshortcuts="Enter" title="Enter">
                  Legen
                </button>
              </>
            )}
            <ul className="hints" aria-hidden>
              <li>
                <kbd>Enter</kbd> {give ? 'Abgeben' : 'Legen'}
              </li>
              {!give && (
                <li>
                  <kbd>P</kbd> Passen
                </li>
              )}
              <li>
                <kbd>Esc</kbd> Auswahl weg
              </li>
            </ul>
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
                  onClick={me.place || me.bankrupt ? undefined : () => toggle(c.id)}
                />
              </div>
            ))}
            {seen.hand.length === 0 && seen.phase === 'play' && (
              <p className="status">{meSeen.bankrupt ? 'Bankrott – du setzt diese Runde aus.' : 'Du hast alle Karten gespielt.'}</p>
            )}
          </div>
        </div>
      </section>

      {stage.beat && (
        <div className={`rev-beat ${stage.beat.active ? 'on' : 'off'}`} key={stage.beat.key} aria-hidden>
          <div className="rev-wipe" />
          <div className="rev-band">
            <span>{stage.beat.active ? 'Revolution' : 'Konter-Revolution'}</span>
            <small>{stage.beat.active ? 'Stärke umgekehrt · 3 schlägt 2' : 'Alles wieder beim Alten'}</small>
          </div>
        </div>
      )}

      {overlayOpen && (
        <Results
          state={shown}
          nameOf={nameOf}
          titles={roundTitles!}
          secondsLeft={secondsLeft}
          isHost={state.hostId === you}
          onNext={() => send({ type: 'next' })}
          onRematch={() => send({ type: 'rematch' })}
          onQuick={tableMode === 'ranked' ? () => void nextQuick() : undefined}
          mode={tableMode}
        />
      )}

      {confirmLeave && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="leave-title">
          <div className="panel leave-panel">
            <h2 id="leave-title">Spiel verlassen?</h2>
            <p>
              Ein Bot spielt deinen Platz zu Ende. Dein Einsatz bleibt im Topf und das Ergebnis wird trotzdem
              gebucht. Über die Startseite kommst du zurück, solange das Match läuft.
            </p>
            <div className="actions">
              <button className="btn ghost" onClick={() => setConfirmLeave(false)} autoFocus>
                Weiterspielen
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  leave();
                  router.push('/');
                }}
              >
                Verlassen
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function Results(props: {
  state: TableState;
  nameOf: (id: PlayerId) => string;
  titles: Record<PlayerId, Title>;
  secondsLeft: number | null;
  isHost: boolean;
  onNext: () => void;
  onRematch: () => void;
  onQuick?: () => void;
  mode: Mode;
}) {
  const { state, nameOf, titles, secondsLeft, isHost, onNext, onRematch, onQuick, mode } = props;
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
        <h2 id="result-title">{matchOver ? 'Endstand' : `Runde ${view.round} vorbei`}</h2>
        <ol className="ranking">
          {order.map((id, i) => (
            <li key={id} className={id === view.you ? 'you' : ''}>
              <span className="place">{i + 1}</span>
              <span className="name">{nameOf(id)}{id === view.you ? ' (du)' : ''}</span>
              {!matchOver && <span className="tag">{TITLE_LABEL[titles[id]!]}</span>}
              <span className="points">{score(id)} P.</span>
              {matchOver && !solo && state.net && id in state.net && (
                <span className={`net${state.net[id]! < 0 ? ' minus' : ''}`}>
                  {state.net[id]! > 0 ? '+' : ''}
                  {chips(state.net[id]!)}
                </span>
              )}
            </li>
          ))}
        </ol>
        {rated && ratedTier && (
          <div className="rated">
            <RankBadge rating={rated.after} />
            <div className="rated-text">
              <span className="rated-tier">
                <b>{ratedTier.name}</b>
                <Stars rating={rated.after} />
              </span>
              <span className="rated-bar" role="img" aria-label={ratedTier.next ? `Noch ${ratedTier.next - rated.after} Punkte bis zum nächsten Stern` : 'Höchster Rang erreicht'}>
                <i style={{ width: `${ratedTier.next ? Math.max(4, Math.min(100, ((rated.after - ratedTier.floor) / (ratedTier.next - ratedTier.floor)) * 100)) : 100}%` }} />
              </span>
              <span className="rated-next">
                {chips(rated.after)} Punkte{ratedTier.next ? ` · nächster Stern bei ${chips(ratedTier.next)}` : ' · höchster Rang'}
              </span>
            </div>
            <span className={`rated-delta${ratedDelta < 0 ? ' minus' : ''}`}>
              {ratedDelta > 0 ? '+' : ratedDelta < 0 ? '−' : '±'}
              {Math.abs(ratedDelta)}
            </span>
          </div>
        )}
        {matchOver ? (
          <div className="actions">
            <Link href="/" className="btn ghost">
              Zur Startseite
            </Link>
            {onQuick && (
              <button className="btn ghost" onClick={onQuick}>
                Neues Match suchen
              </button>
            )}
            {solo ? (
              <button className="btn primary" onClick={onRematch}>
                Nochmal
              </button>
            ) : isHost ? (
              <button className="btn primary" onClick={onRematch}>
                Zurück in den Raum
              </button>
            ) : (
              <span className="waiting">Der Host öffnet den Raum wieder</span>
            )}
          </div>
        ) : (
          <div className="actions">
            <button className="btn primary" onClick={onNext} autoFocus>
              Nächste Runde{secondsLeft !== null ? ` (${secondsLeft})` : ''}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
