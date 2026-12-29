'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { MAX_SEATS, NAME_MAX_LENGTH, tierFor, type ClientMessage, type Mode, type RejectReason } from '@tycoon/protocol';
import { ratingOf, useAccount } from './account';
import { Frame, SoundToggle, useGo } from './Frame';
import { Avatar, avatarSlot, RankBadge, Stars } from './parts';
import { chips, en, tierName } from './strings';
import type { LobbyState } from './useTable';

const REJECT_TEXT: Record<RejectReason, string> = {
  badTicket: en.rejectBadTicket,
  full: en.rejectFull,
  inProgress: en.rejectInProgress,
  replaced: en.rejectReplaced,
  noChips: en.rejectNoChips,
};

const LEVEL_NAME = { easy: en.levelEasy, normal: en.levelNormal, hard: en.levelHard } as const;

export function Rejected({ reason, onRetry }: { reason: RejectReason; onRetry: () => void }) {
  const { out, go } = useGo('rejected');
  return (
    <Frame
      screen="rejected"
      title={en.rejectTitle}
      strap={en.rejectStrap}
      scene="hero-start"
      home
      nav={go}
      out={out}
      bar={false}
      hud={<SoundToggle />}
      side={
        <div className="f-card">
          <h2>{en.rejectHead}</h2>
          <p>{REJECT_TEXT[reason]}</p>
        </div>
      }
      foot={
        <>
          {reason === 'replaced' && (
            <button type="button" className="f-go" onClick={onRetry}>
              {en.rejectPlayHere}
            </button>
          )}
          <button type="button" className={reason === 'replaced' ? 'f-alt' : 'f-go'} onClick={() => go('/')}>
            {en.toHome}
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
      title={en.gateTitle}
      strap={en.gateStrap}
      scene="hero-friends"
      home
      bar={false}
      hud={<SoundToggle />}
      side={
        <form className="f-card" onSubmit={submit}>
          <h2>{en.gateHead}</h2>
          <label className="f-label" htmlFor="gate-name">
            {en.nameLabel}
          </label>
          <input id="gate-name" className="f-input" value={name} maxLength={NAME_MAX_LENGTH} placeholder={en.namePlaceholder} autoFocus autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
          {failed && <p className="f-warn">{en.saveFailed}</p>}
          <button className="f-go" type="submit" disabled={busy}>
            {en.gateGo}
          </button>
          <p className="f-fine">{en.playMoney}</p>
        </form>
      }
    />
  );
}

function Seats({ lobby, searching }: { lobby: LobbyState; searching: boolean }) {
  const free = Math.max(0, MAX_SEATS - lobby.seats.length);
  return (
    <ol className="f-seats" aria-label={en.seatsLabel}>
      {lobby.seats.map((seat) => (
        <li key={seat.id} className={`taken${seat.id === lobby.you ? ' you' : ''}`}>
          <Avatar name={seat.name} bot={seat.bot} slot={avatarSlot(seat.look)} />
          <span className="f-seat-name">{seat.name}</span>
          <span className="f-seat-tags">
            {seat.id === lobby.you && <span className="f-chip">{en.seatYou}</span>}
            {seat.id === lobby.hostId && !searching && <span className="f-chip hot">{en.seatHost}</span>}
            {!seat.connected && <span className="f-chip">{en.seatAway}</span>}
          </span>
        </li>
      ))}
      {Array.from({ length: free }, (_, i) => (
        <li key={`free-${i}`} className="free">
          <span className="f-avatar empty" aria-hidden />
          <span className="f-seat-name">{searching ? en.seatSearching : en.seatOpen}</span>
          <span className="f-seat-hint">{en.seatBotHint}</span>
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
  const warn = chipsError && <p className="f-warn">{en.roomChipsWarn}</p>;

  async function copyLink() {
    const link = `${location.origin}/tisch/${lobby.tableId}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt(en.roomCopyPrompt, link);
    }
  }

  if (mode === 'solo') {
    return (
      <Frame
        screen="room-solo"
        title={en.soloTitle}
        strap={en.soloStrap}
        tags={[LEVEL_NAME[lobby.level ?? 'normal']]}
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
            <p className="f-match-state">{en.roomShuffling}</p>
            <p className="f-fine on-red">{en.roomNoRating}</p>
          </div>
        }
        foot={
          <>
            {isHost && (
              <button type="button" className="f-go" onClick={start}>
                {en.startGame}
              </button>
            )}
            <button type="button" className="f-alt" onClick={() => go('/?modus=solo')}>
              {en.roomLeave}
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
        title={en.matchTitle}
        strap={en.matchStrap}
        tags={[en.matchStake(chips(lobby.stake))]}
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
            <p className="f-match-tier">{tierName(tier)}</p>
            <Stars rating={rating} className="big" />
            <p className="f-match-points">{en.matchPoints(chips(rating))}</p>
            <p className="f-match-clock" role="timer" aria-label={en.matchTimer}>
              {clock(now - since)}
            </p>
            <p className="f-match-state" role="status">
              {free === 0 ? en.matchFull : secondsLeft !== null ? en.matchStartIn(secondsLeft) : en.matchSearching}
            </p>
            {free > 0 && <p className="f-match-points">{en.matchSeated(lobby.seats.length, MAX_SEATS)}</p>}
          </div>
        }
        foot={
          <>
            <button type="button" className="f-go" onClick={() => go('/?modus=ranked')}>
              {en.roomCancel}
            </button>
            {isHost && (
              <button type="button" className="f-alt" onClick={start}>
                {free > 0 ? en.matchStartBots(free) : en.matchStartNow}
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
      title={en.friendsTitle}
      strap={en.friendsStrap}
      tags={[en.friendsShare]}
      scene="hero-friends"
      home
      nav={go}
      out={out}
      bar={false}
      hud={<SoundToggle />}
      main={
        <>
          <div className="f-code">
            <span className="f-label">{en.roomCode}</span>
            <strong className="f-code-value">{lobby.tableId}</strong>
            <button type="button" className="btn ghost" onClick={copyLink}>
              {copied ? en.friendsCopied : en.friendsCopy}
            </button>
          </div>
          {warn}
          <Seats lobby={lobby} searching={false} />
        </>
      }
      side={
        <div className="f-terms">
          <p className="f-fixed">
            <b>{chips(lobby.stake)}</b> {en.friendsStakeEach}
          </p>
          <p className="f-fixed">
            <b>{en.roundsCount(rounds)}</b> {en.friendsPerMatch}
          </p>
          <p className="f-fine on-red">
            {en.friendsPayout}
            <br />
            {en.playMoney}
          </p>
        </div>
      }
      foot={
        <>
          {isHost ? (
            <button type="button" className="f-go" onClick={start}>
              {free > 0 ? en.matchStartBots(free) : en.startGame}
            </button>
          ) : (
            <span className="f-free">{en.friendsHostStarts}</span>
          )}
          <button type="button" className="f-alt" onClick={() => go('/?modus=friends')}>
            {en.roomLeave}
          </button>
        </>
      }
    />
  );
}
