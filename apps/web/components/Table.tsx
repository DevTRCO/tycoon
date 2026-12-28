'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  analyzeSet,
  beats,
  titlesFor,
  type GameEvent,
  type PlayerId,
  type Title,
} from '@tycoon/engine';
import type { Stake, Visibility } from '@tycoon/protocol';
import { chips } from '../lib/config';
import { CardBack, CardMotifs, CardView } from './CardView';
import { NameGate, Rejected, Room } from './Room';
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

function bannerFor(events: GameEvent[], nameOf: (id: PlayerId) => string): string | null {
  const find = <T extends GameEvent['type']>(type: T) =>
    events.find((e): e is Extract<GameEvent, { type: T }> => e.type === type);
  const revolution = find('revolution');
  if (revolution) return revolution.active ? 'Revolution!' : 'Konter-Revolution!';
  const bankrupt = find('bankrupt');
  if (bankrupt) return `${nameOf(bankrupt.player)} ist bankrott!`;
  const cleared = find('trickCleared');
  if (cleared?.reason === 'eightStop') return '8-Stop!';
  if (cleared?.reason === 'spadeThree') return 'Pik 3 schlägt Joker!';
  const finished = find('finished');
  if (finished) return `${nameOf(finished.player)} ist fertig · Platz ${finished.place}`;
  return null;
}

export function Table(props: { tableId: string; visibility: Visibility; stake: Stake }) {
  const { tableId, visibility, stake } = props;
  const create = useMemo(() => ({ visibility, stake }), [visibility, stake]);
  const { state, lobby, connection, needsName, rejected, passed, events, error, send, rejoin } = useTable(tableId, create);
  const [selected, setSelected] = useState<string[]>([]);
  const [banner, setBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const now = useNow(!!(state?.deadline ?? lobby?.deadline));

  const nameOf = useMemo(() => {
    const names = new Map(state?.seats.map((s) => [s.id, s.name]));
    return (id: PlayerId) => names.get(id) ?? '?';
  }, [state?.seats]);

  // Drop selected cards that left the hand.
  const hand = state?.view.hand;
  useEffect(() => {
    if (!hand) return;
    setSelected((prev) => prev.filter((id) => hand.some((c) => c.id === id)));
  }, [hand]);

  useEffect(() => {
    const text = bannerFor(events.list, nameOf);
    if (!text) return;
    setBanner(text);
    const timer = setTimeout(() => setBanner(null), 1900);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events.key]);

  useEffect(() => {
    if (!error) return;
    setToast(ERROR_TEXT[error.code] ?? error.code);
    const timer = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(timer);
  }, [error]);

  if (needsName) return <NameGate onDone={rejoin} />;
  if (rejected) return <Rejected reason={rejected} onRetry={rejoin} />;
  if (lobby) return <Room lobby={lobby} now={now} send={send} chipsError={error?.code === 'chipsUnavailable'} />;
  if (!state) {
    return (
      <main className="stage center">
        <p className="status">{connection === 'closed' ? 'Keine Verbindung zum Tisch. Neuer Versuch …' : 'Verbinde mit dem Tisch …'}</p>
      </main>
    );
  }

  const { view, seats, deadline } = state;
  const you = view.you;
  const me = view.players.find((p) => p.id === you)!;
  const myIndex = seats.findIndex((s) => s.id === you);
  const others = [...seats.slice(myIndex + 1), ...seats.slice(0, myIndex)];
  const info = (id: PlayerId) => view.players.find((p) => p.id === id)!;

  const myTurn = view.phase === 'play' && view.turn === you;
  const chosen = view.hand.filter((c) => selected.includes(c.id));
  const set = analyzeSet(chosen);
  const canPlay =
    myTurn && !!set && (!view.pile || beats(chosen, view.pile, view.revolution, view.rules));
  const canPass = myTurn && !!view.pile;
  const give = view.phase === 'exchange' ? view.yourGive : null;
  const canGive = !!give && chosen.length === give.count;

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const secondsLeft = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  const showTimer = secondsLeft !== null && (myTurn || !!give);

  const step = view.hand.length > 1 ? Math.min(74, (860 - 101) / (view.hand.length - 1)) : 0;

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

  const roundTitles = view.placement ? titlesFor(view.placement) : null;

  return (
    <main className="stage table">
      <CardMotifs />

      <header className="topbar">
        <Link href="/" className="logo small">
          Tycoon
        </Link>
        <div className="chips">
          <span className="chip">Einsatz {chips(state.stake)}</span>
          <span className="chip">Runde {view.round}/{view.rules.rounds}</span>
          {view.revolution && <span className="chip hot">Revolution</span>}
          {connection !== 'open' && <span className="chip hot">Verbindung weg …</span>}
        </div>
      </header>

      <section className="opponents">
        {others.map((seat) => {
          const p = info(seat.id);
          const active = view.turn === seat.id;
          return (
            <div key={seat.id} className={`seat${active ? ' active' : ''}${p.place || p.bankrupt ? ' done' : ''}`}>
              <div className="avatar">{seat.name[0]?.toUpperCase()}</div>
              <div className="who">
                <div className="name">
                  {seat.name}
                  {!seat.connected && <span className="away"> · weg</span>}
                </div>
                <div className="meta">
                  {p.title ? TITLE_LABEL[p.title] : 'Neu'} · {p.score} P.
                </div>
              </div>
              <div className="count">
                {p.bankrupt ? (
                  <span className="tag hot">Bankrott</span>
                ) : p.place ? (
                  <span className="tag">Platz {p.place}</span>
                ) : (
                  <>
                    <CardBack scale={0.2} />
                    <b>{p.cardCount}</b>
                  </>
                )}
              </div>
              {passed.includes(seat.id) && !p.place && <span className="bubble">Passt</span>}
            </div>
          );
        })}
      </section>

      <section className="middle">
        {view.pile ? (
          <div className="pile">
            <div className="pile-cards">
              {view.pile.cards.map((c, i) => (
                <CardView key={c.id} card={c} scale={0.62} tilt={(i - (view.pile!.cards.length - 1) / 2) * 5} />
              ))}
            </div>
            <div className="pile-by">von {view.pile.by === you ? 'dir' : nameOf(view.pile.by)}</div>
          </div>
        ) : (
          <div className="pile empty">{view.phase === 'play' ? 'Neuer Stich' : ''}</div>
        )}
        {banner && (
          <div className="banner" key={events.key}>
            {banner}
          </div>
        )}
      </section>

      <section className="me">
        <div className="me-bar">
          <span className="title-badge">{me.title ? TITLE_LABEL[me.title] : 'Neu am Tisch'}</span>
          <span className="prompt">{prompt}</span>
          <span className="score">{me.score} Punkte</span>
        </div>
        {showTimer && (
          <div className="timer" aria-label={`Noch ${secondsLeft} Sekunden`}>
            <i style={{ width: `${Math.min(100, ((deadline! - now) / 30000) * 100)}%` }} />
            <b>{secondsLeft}s</b>
          </div>
        )}

        <div className="hand">
          {view.hand.map((c, i) => (
            <div key={c.id} className="slot" style={{ marginLeft: i === 0 ? 0 : step - 101 }}>
              <CardView
                card={c}
                scale={0.6}
                tilt={(i - (view.hand.length - 1) / 2) * 1.6}
                selected={selected.includes(c.id)}
                onClick={me.place || me.bankrupt ? undefined : () => toggle(c.id)}
              />
            </div>
          ))}
          {view.hand.length === 0 && view.phase === 'play' && (
            <p className="status">{me.bankrupt ? 'Bankrott – du setzt diese Runde aus.' : 'Du hast alle Karten gespielt.'}</p>
          )}
        </div>

        <div className="actions">
          {give ? (
            <button className="btn primary" disabled={!canGive} onClick={() => send({ type: 'give', cardIds: selected })}>
              Abgeben
            </button>
          ) : (
            <>
              <button className="btn ghost" disabled={!canPass} onClick={() => send({ type: 'pass' })}>
                Passen
              </button>
              <button className="btn primary" disabled={!canPlay} onClick={() => send({ type: 'play', cardIds: selected })}>
                Legen
              </button>
            </>
          )}
        </div>
        {toast && <div className="toast">{toast}</div>}
      </section>

      {(view.phase === 'roundEnd' || view.phase === 'matchEnd') && view.placement && (
        <Results
          state={state}
          nameOf={nameOf}
          titles={roundTitles!}
          secondsLeft={secondsLeft}
          isHost={state.hostId === you}
          onNext={() => send({ type: 'next' })}
          onRematch={() => send({ type: 'rematch' })}
        />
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
}) {
  const { state, nameOf, titles, secondsLeft, isHost, onNext, onRematch } = props;
  const { view, standings } = state;
  const matchOver = view.phase === 'matchEnd' && !!standings;
  const order = matchOver ? standings! : view.placement!;
  const score = (id: PlayerId) => view.players.find((p) => p.id === id)?.score ?? 0;

  return (
    <div className="overlay">
      <div className="panel">
        <h2>{matchOver ? 'Endstand' : `Runde ${view.round} vorbei`}</h2>
        <ol className="ranking">
          {order.map((id, i) => (
            <li key={id} className={id === view.you ? 'you' : ''}>
              <span className="place">{i + 1}</span>
              <span className="name">{nameOf(id)}{id === view.you ? ' (du)' : ''}</span>
              {!matchOver && <span className="tag">{TITLE_LABEL[titles[id]!]}</span>}
              <span className="points">{score(id)} P.</span>
              {matchOver && state.net && id in state.net && (
                <span className={`net${state.net[id]! < 0 ? ' minus' : ''}`}>
                  {state.net[id]! > 0 ? '+' : ''}
                  {chips(state.net[id]!)}
                </span>
              )}
            </li>
          ))}
        </ol>
        {matchOver ? (
          <div className="actions">
            <Link href="/" className="btn ghost">
              Zur Startseite
            </Link>
            {isHost ? (
              <button className="btn primary" onClick={onRematch}>
                Zurück in den Raum
              </button>
            ) : (
              <span className="waiting">Der Host öffnet den Raum wieder</span>
            )}
          </div>
        ) : (
          <div className="actions">
            <button className="btn primary" onClick={onNext}>
              Nächste Runde{secondsLeft !== null ? ` (${secondsLeft})` : ''}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
