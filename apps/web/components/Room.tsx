'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { MAX_SEATS, NAME_MAX_LENGTH, type ClientMessage, type RejectReason } from '@tycoon/protocol';
import { chips } from '../lib/config';
import type { LobbyState } from './useTable';

const REJECT_TEXT: Record<RejectReason, string> = {
  badTicket: 'Die Anmeldung am Tisch ist fehlgeschlagen.',
  full: 'Dieser Tisch ist schon voll.',
  inProgress: 'An diesem Tisch läuft bereits ein Match.',
  replaced: 'Du hast diesen Tisch in einem anderen Tab geöffnet.',
  noChips: 'Du hast nicht genug Chips für den Einsatz an diesem Tisch.',
};

export function Rejected({ reason, onRetry }: { reason: RejectReason; onRetry: () => void }) {
  return (
    <main className="stage center">
      <div className="notice">
        <h2>Kein Platz am Tisch</h2>
        <p>{REJECT_TEXT[reason]}</p>
        <div className="actions">
          <Link href="/" className="btn ghost">
            Zur Startseite
          </Link>
          {reason === 'replaced' && (
            <button className="btn primary" onClick={onRetry}>
              Hier weiterspielen
            </button>
          )}
        </div>
      </div>
    </main>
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
    <main className="stage center">
      <form className="notice" onSubmit={submit}>
        <h2>Du wurdest eingeladen</h2>
        <label htmlFor="gate-name">Wie heißt du am Tisch?</label>
        <input id="gate-name" value={name} maxLength={NAME_MAX_LENGTH} placeholder="Gast" autoFocus onChange={(e) => setName(e.target.value)} />
        {failed && <p className="warn">Das hat nicht geklappt. Bitte noch einmal versuchen.</p>}
        <div className="actions">
          <button className="btn primary" type="submit" disabled={busy}>
            Platz nehmen
          </button>
        </div>
      </form>
    </main>
  );
}

export function Room(props: { lobby: LobbyState; now: number; send: (m: ClientMessage) => void; chipsError: boolean }) {
  const { lobby, now, send, chipsError } = props;
  const [copied, setCopied] = useState(false);
  const isHost = lobby.hostId === lobby.you;
  const free = MAX_SEATS - lobby.seats.length;
  const secondsLeft = lobby.deadline ? Math.max(0, Math.ceil((lobby.deadline - now) / 1000)) : null;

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

  return (
    <main className="stage room">
      <header className="topbar">
        <Link href="/" className="logo small">
          Tycoon
        </Link>
        <div className="chips">
          <span className="chip">{lobby.visibility === 'public' ? 'Schnellspiel' : 'Privater Raum'}</span>
          <span className="chip hot">Einsatz {chips(lobby.stake)}</span>
        </div>
      </header>

      <section className="room-body">
        {lobby.visibility === 'private' ? (
          <div className="code-box">
            <span className="label">Raum-Code</span>
            <strong className="code">{lobby.tableId}</strong>
            <button className="btn ghost" onClick={copyLink}>
              {copied ? 'Kopiert' : 'Link kopieren'}
            </button>
          </div>
        ) : (
          <div className="code-box">
            <span className="label">Mitspieler werden gesucht</span>
            <strong className="code">{secondsLeft !== null ? `Start in ${secondsLeft}s` : 'Gleich geht es los'}</strong>
          </div>
        )}

        <ol className="room-seats">
          {lobby.seats.map((seat) => (
            <li key={seat.id} className="taken">
              <span className="avatar">{seat.name[0]?.toUpperCase()}</span>
              <span className="name">
                {seat.name}
                {seat.id === lobby.you ? ' (du)' : ''}
              </span>
              {seat.id === lobby.hostId && <span className="tag">Host</span>}
            </li>
          ))}
          {Array.from({ length: free }, (_, i) => (
            <li key={`free-${i}`} className="free">
              <span className="avatar">?</span>
              <span className="name">Frei – beim Start übernimmt ein Bot</span>
            </li>
          ))}
        </ol>

        {chipsError && <p className="warn">Die Chips konnten gerade nicht gebucht werden. Bitte gleich noch einmal starten.</p>}
        <div className="actions">
          <Link href="/" className="btn ghost">
            Verlassen
          </Link>
          {isHost ? (
            <button className="btn primary" onClick={() => send({ type: 'start' })}>
              {free > 0 ? `Mit ${free} ${free === 1 ? 'Bot' : 'Bots'} starten` : 'Match starten'}
            </button>
          ) : (
            <span className="waiting">Der Host startet das Match</span>
          )}
        </div>
        <p className="fineprint">
          Jeder zahlt {chips(lobby.stake)} Chips in den Pot. Verteilt wird 55 / 30 / 15 / 0 % nach Endstand. Chips sind
          reines Spielgeld.
        </p>
      </section>
    </main>
  );
}
