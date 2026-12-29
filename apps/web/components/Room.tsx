'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { MAX_SEATS, NAME_MAX_LENGTH, tierFor, type ClientMessage, type Mode, type RejectReason } from '@tycoon/protocol';
import { chips } from '../lib/config';
import { ratingOf, useAccount } from './account';
import { Frame, SoundToggle, useGo } from './Frame';
import { Avatar, RankBadge, Stars } from './parts';
import type { LobbyState } from './useTable';

const REJECT_TEXT: Record<RejectReason, string> = {
  badTicket: 'Die Anmeldung am Tisch ist fehlgeschlagen.',
  full: 'Dieser Tisch ist schon voll.',
  inProgress: 'An diesem Tisch läuft bereits ein Match.',
  replaced: 'Du hast diesen Tisch in einem anderen Tab geöffnet.',
  noChips: 'Du hast nicht genug Chips für den Einsatz an diesem Tisch.',
};

const LEVEL_NAME = { easy: 'Locker', normal: 'Ernst', hard: 'Gnadenlos' } as const;

export function Rejected({ reason, onRetry }: { reason: RejectReason; onRetry: () => void }) {
  const { out, go } = useGo('rejected');
  return (
    <Frame
      screen="rejected"
      title="Kein Platz"
      strap="Am Tisch ist gerade nichts frei"
      scene="hero-start"
      home
      nav={go}
      out={out}
      bar={false}
      hud={<SoundToggle />}
      side={
        <div className="f-card">
          <h2>Kein Platz am Tisch</h2>
          <p>{REJECT_TEXT[reason]}</p>
        </div>
      }
      foot={
        <>
          {reason === 'replaced' && (
            <button type="button" className="f-go" onClick={onRetry}>
              Hier weiterspielen
            </button>
          )}
          <button type="button" className={reason === 'replaced' ? 'f-alt' : 'f-go'} onClick={() => go('/')}>
            Zur Startseite
          </button>
        </>
      }
    />
  );
}

/** Shown to someone who opens a room link without having picked a name yet. */
export function NameGate({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailed(false);
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    setBusy(false);
    if (response?.ok) onDone();
    else setFailed(true);
  }

  return (
    <Frame
      screen="gate"
      title="Einladung"
      strap="Ein Platz am Tisch ist für dich frei"
      scene="hero-friends"
      home
      bar={false}
      hud={<SoundToggle />}
      side={
        <form className="f-card" onSubmit={submit}>
          <h2>Du wurdest eingeladen</h2>
          <label className="f-label" htmlFor="gate-name">
            Wie heißt du am Tisch?
          </label>
          <input id="gate-name" className="f-input" value={name} maxLength={NAME_MAX_LENGTH} placeholder="Gast" autoFocus autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
          {failed && <p className="f-warn">Das hat nicht geklappt. Bitte noch einmal versuchen.</p>}
          <button className="f-go" type="submit" disabled={busy}>
            Platz nehmen
          </button>
          <p className="f-fine">Gespielt wird um Spielgeld. Chips kann man weder kaufen noch auszahlen.</p>
        </form>
      }
    />
  );
}

function Seats({ lobby, searching }: { lobby: LobbyState; searching: boolean }) {
  const free = Math.max(0, MAX_SEATS - lobby.seats.length);
  return (
    <ol className="f-seats" aria-label="Plätze am Tisch">
      {lobby.seats.map((seat) => (
        <li key={seat.id} className={`taken${seat.id === lobby.you ? ' you' : ''}`}>
          <Avatar name={seat.name} bot={seat.bot} />
          <span className="f-seat-name">{seat.name}</span>
          <span className="f-seat-tags">
            {seat.id === lobby.you && <span className="f-chip">Du</span>}
            {seat.id === lobby.hostId && !searching && <span className="f-chip hot">Host</span>}
            {!seat.connected && <span className="f-chip">Weg</span>}
          </span>
        </li>
      ))}
      {Array.from({ length: free }, (_, i) => (
        <li key={`free-${i}`} className="free">
          <span className="f-avatar empty" aria-hidden />
          <span className="f-seat-name">{searching ? 'Sucht …' : 'Frei'}</span>
          <span className="f-seat-hint">Beim Start übernimmt ein Bot</span>
        </li>
      ))}
    </ol>
  );
}

const clock = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

export function Room(props: { lobby: LobbyState; now: number; send: (m: ClientMessage) => void; chipsError: boolean }) {
  const { lobby, send, chipsError } = props;
  // Servers that predate the modes send none: public tables are matchmaking, private ones friends rooms.
  const mode: Mode = lobby.mode ?? (lobby.visibility === 'public' ? 'ranked' : 'friends');
  const { out, go } = useGo(`room-${mode}`);
  const { account } = useAccount();
  const [copied, setCopied] = useState(false);
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  const isHost = lobby.hostId === lobby.you;
  const free = Math.max(0, MAX_SEATS - lobby.seats.length);
  const secondsLeft = lobby.deadline ? Math.max(0, Math.ceil((lobby.deadline - now) / 1000)) : null;
  const start = () => send({ type: 'start' });
  const warn = chipsError && <p className="f-warn">Die Chips konnten gerade nicht gebucht werden. Bitte gleich noch einmal starten.</p>;

  async function copyLink() {
    const link = `${location.origin}/tisch/${lobby.tableId}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('Link zum Kopieren:', link);
    }
  }

  if (mode === 'solo') {
    return (
      <Frame
        screen="room-solo"
        title="Solo"
        strap={`Gegen drei Bots · ${LEVEL_NAME[lobby.level ?? 'normal']}`}
        scene="hero-solo"
        home
        nav={go}
        out={out}
        bar={false}
        hud={<SoundToggle />}
        main={
          <>
            {warn}
            <Seats lobby={lobby} searching={false} />
          </>
        }
        side={
          <div className="f-match">
            <p className="f-match-state">Die Karten werden gemischt …</p>
            <p className="f-fine on-red">Ohne Einsatz und ohne Wertung.</p>
          </div>
        }
        foot={
          <>
            {isHost && (
              <button type="button" className="f-go" onClick={start}>
                Spiel starten
              </button>
            )}
            <button type="button" className="f-alt" onClick={() => go('/?modus=solo')}>
              Verlassen
            </button>
          </>
        }
      />
    );
  }

  if (mode === 'ranked') {
    const rating = ratingOf(account);
    const tier = tierFor(rating);
    return (
      <Frame
        screen="room-ranked"
        title="Spielersuche"
        strap={`Ranglisten-Match · Einsatz ${chips(lobby.stake)}`}
        scene="hero-ranked"
        home
        nav={go}
        out={out}
        bar={false}
        hud={<SoundToggle />}
        main={
          <>
            {warn}
            <Seats lobby={lobby} searching />
          </>
        }
        side={
          <div className="f-match">
            <RankBadge rating={rating} className="big" />
            <p className="f-match-tier">{tier.name}</p>
            <Stars rating={rating} className="big" />
            <p className="f-match-points">{chips(rating)} Punkte</p>
            <p className="f-match-clock" role="timer" aria-label="Suche läuft seit">
              {clock(now - since)}
            </p>
            <p className="f-match-state" role="status">
              {free === 0 ? 'Tisch ist voll. Gleich geht es los.' : secondsLeft !== null ? `Start in ${secondsLeft} s · ${lobby.seats.length} von ${MAX_SEATS} am Tisch` : 'Mitspieler werden gesucht …'}
            </p>
          </div>
        }
        foot={
          <>
            <button type="button" className="f-go" onClick={() => go('/?modus=ranked')}>
              Abbrechen
            </button>
            {isHost && (
              <button type="button" className="f-alt" onClick={start}>
                {free > 0 ? `Sofort mit ${free} ${free === 1 ? 'Bot' : 'Bots'} starten` : 'Sofort starten'}
              </button>
            )}
          </>
        }
      />
    );
  }

  const rounds = lobby.rounds ?? 3;
  return (
    <Frame
      screen="room-friends"
      title="Freunde"
      strap="Privater Raum · Teile den Code"
      scene="hero-friends"
      home
      nav={go}
      out={out}
      bar={false}
      hud={<SoundToggle />}
      main={
        <>
          <div className="f-code">
            <span className="f-label">Raum-Code</span>
            <strong className="f-code-value">{lobby.tableId}</strong>
            <button type="button" className="btn ghost" onClick={copyLink}>
              {copied ? 'Kopiert' : 'Link kopieren'}
            </button>
          </div>
          {warn}
          <Seats lobby={lobby} searching={false} />
        </>
      }
      side={
        <div className="f-terms">
          <p className="f-fixed">
            <b>{chips(lobby.stake)}</b> Chips Einsatz pro Kopf
          </p>
          <p className="f-fixed">
            <b>{rounds === 1 ? '1 Runde' : `${rounds} Runden`}</b> pro Match
          </p>
          <p className="f-fine on-red">
            Jeder zahlt {chips(lobby.stake)} Chips in den Topf. Verteilt wird 55 / 30 / 15 / 0 % nach Endstand. Chips sind
            reines Spielgeld.
          </p>
        </div>
      }
      foot={
        <>
          {isHost ? (
            <button type="button" className="f-go" onClick={start}>
              {free > 0 ? `Mit ${free} ${free === 1 ? 'Bot' : 'Bots'} starten` : 'Spiel starten'}
            </button>
          ) : (
            <span className="f-free">Der Host startet das Spiel</span>
          )}
          <button type="button" className="f-alt" onClick={() => go('/?modus=friends')}>
            Verlassen
          </button>
        </>
      }
    />
  );
}
