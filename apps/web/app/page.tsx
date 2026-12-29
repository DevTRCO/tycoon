'use client';

import { activeTable, forgetActiveTable } from '../components/useTable';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import type { Account } from '@tycoon/db';
import { NAME_MAX_LENGTH, STAKES, TABLE_ID_PATTERN, type Stake } from '@tycoon/protocol';
import { HTTP_SERVER, chips } from '../lib/config';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const roomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

interface SessionResponse {
  account: Account;
  refilled: boolean;
}

export default function Home() {
  const router = useRouter();
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [name, setName] = useState('');
  const [stake, setStake] = useState<Stake>(STAKES[0]);
  const [code, setCode] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [resume, setResume] = useState<string | null>(null);
  useEffect(() => setResume(activeTable()), []);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/session')
      .then((r) => (r.ok ? (r.json() as Promise<SessionResponse>) : null))
      .then((data) => {
        setAccount(data?.account ?? null);
        if (data?.account) setName(data.account.name);
        if (data?.refilled) setNote('Du warst pleite. Wir haben dein Konto kostenlos aufgefüllt.');
      })
      .catch(() => setAccount(null));
  }, []);

  async function saveName(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    setBusy(false);
    if (!response?.ok) return setNote('Das hat nicht geklappt. Bitte noch einmal versuchen.');
    const data = (await response.json()) as SessionResponse;
    setAccount(data.account);
    setName(data.account.name);
    setNote(null);
  }

  async function claimBonus() {
    const response = await fetch('/api/bonus', { method: 'POST' }).catch(() => null);
    if (!response?.ok) return;
    const data = (await response.json()) as { granted: boolean; account: Account };
    setAccount(data.account);
    setNote(data.granted ? 'Tagesbonus gutgeschrieben.' : 'Der Tagesbonus ist noch nicht wieder verfügbar.');
  }

  async function quickPlay() {
    setBusy(true);
    try {
      const response = await fetch(`${HTTP_SERVER}/quick?stake=${stake}`);
      const { tableId } = (await response.json()) as { tableId: string };
      router.push(`/tisch/${tableId}?v=public&stake=${stake}`);
    } catch {
      setBusy(false);
      setNote('Der Tisch-Server ist gerade nicht erreichbar.');
    }
  }

  function joinRoom(event: FormEvent) {
    event.preventDefault();
    const id = code.trim().toUpperCase();
    if (!TABLE_ID_PATTERN.test(id)) return setNote('Bitte einen gültigen Raum-Code eingeben.');
    router.push(`/tisch/${id}`);
  }

  if (account === undefined) return <main className="stage home" />;

  if (account === null) {
    return (
      <main className="stage home">
        <h1 className="logo">Tycoon</h1>
        <p className="tagline">Werde alle Karten los. Steig auf. Bleib oben.</p>
        <form onSubmit={saveName} className="start">
          <label htmlFor="name">Dein Name</label>
          <input id="name" value={name} maxLength={NAME_MAX_LENGTH} placeholder="Gast" onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" type="submit" disabled={busy}>
            Loslegen
          </button>
        </form>
        {note && <p className="note">{note}</p>}
        <p className="fineprint">Gespielt wird um Spielgeld. Chips kann man weder kaufen noch auszahlen.</p>
      </main>
    );
  }

  const bonusReady = account.nextBonusAt === null || account.nextBonusAt <= Date.now();
  const affordable = account.chips >= stake;

  return (
    <main className="stage home">
      <h1 className="logo">Tycoon</h1>

      <section className="wallet">
        <div>
          <span className="label">{account.name}</span>
          <strong className="balance">{chips(account.chips)} Chips</strong>
        </div>
        <button className="btn ghost" onClick={claimBonus} disabled={!bonusReady}>
          {bonusReady ? 'Tagesbonus holen' : 'Bonus schon geholt'}
        </button>
      </section>
      {note && <p className="note">{note}</p>}

      {resume && (
        <div className="resume">
          <span>Du sitzt noch in einem laufenden Match.</span>
          <span className="actions left">
            <button className="btn primary" onClick={() => router.push(`/tisch/${resume}`)}>
              Zurück zum Tisch
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                forgetActiveTable();
                setResume(null);
              }}
            >
              Ausblenden
            </button>
          </span>
        </div>
      )}

      <section className="panel-dark">
        <span className="label">Einsatz pro Match</span>
        <div className="stakes" role="radiogroup" aria-label="Einsatz">
          {STAKES.map((value) => (
            <button
              key={value}
              role="radio"
              aria-checked={stake === value}
              className={`stake${stake === value ? ' on' : ''}`}
              disabled={account.chips < value}
              onClick={() => setStake(value)}
            >
              {chips(value)}
            </button>
          ))}
        </div>
        {!affordable && <p className="warn">Dafür reichen deine Chips nicht.</p>}
        <div className="actions left">
          <button className="btn primary" onClick={quickPlay} disabled={busy || !affordable}>
            Schnellspiel
          </button>
          <button className="btn ghost" onClick={() => router.push(`/tisch/${roomCode()}?stake=${stake}`)} disabled={!affordable}>
            Privaten Raum öffnen
          </button>
        </div>
      </section>

      <form className="panel-dark join" onSubmit={joinRoom}>
        <label className="label" htmlFor="code">
          Raum beitreten
        </label>
        <div className="row">
          <input id="code" value={code} placeholder="Raum-Code" maxLength={32} onChange={(e) => setCode(e.target.value)} />
          <button className="btn ghost" type="submit">
            Beitreten
          </button>
        </div>
      </form>

      <form className="rename" onSubmit={saveName}>
        <label className="label" htmlFor="rename">
          Name ändern
        </label>
        <input id="rename" value={name} maxLength={NAME_MAX_LENGTH} onChange={(e) => setName(e.target.value)} />
        <button className="link" type="submit" disabled={busy || name.trim() === account.name}>
          Speichern
        </button>
        <Link className="link" href="/rangliste">
          Rangliste ansehen
        </Link>
      </form>
      <p className="fineprint">Gespielt wird um Spielgeld. Chips kann man weder kaufen noch auszahlen.</p>
    </main>
  );
}
