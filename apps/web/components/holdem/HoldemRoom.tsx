'use client';

import { useEffect, useState } from 'react';
import { HOLDEM_MIN_SEATS, type HoldemClientMessage } from '@tycoon/protocol';
import { Frame, SoundToggle, useGo } from '../Frame';
import { Avatar } from '../parts';
import { chips, en } from '../strings';
import { portraitOf } from './portrait';
import type { HoldemLobby } from './useHoldemTable';

const H = en.holdem;
const RULES = '/regeln?game=holdem';

function Seats({ lobby, searching, openHint = en.seatBotHint }: { lobby: HoldemLobby; searching: boolean; openHint?: string }) {
  const free = Math.max(0, lobby.settings.seats - lobby.seats.length);
  return (
    <ol className="f-seats h-room-seats" aria-label={en.seatsLabel}>
      {lobby.seats.map((seat) => (
        <li key={seat.id} className={`taken${seat.id === lobby.you ? ' you' : ''}`}>
          <Avatar name={seat.name} bot={seat.bot} slot={portraitOf(seat)} />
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
          <span className="f-seat-hint">{openHint}</span>
        </li>
      ))}
    </ol>
  );
}

/** The lobby of a Hold'em table: who sits, what is played, and the way in for friends. */
export function HoldemRoom({ lobby, send, onLeave }: { lobby: HoldemLobby; send: (m: HoldemClientMessage) => void; onLeave: () => void }) {
  const { mode, settings } = lobby;
  const { out, go } = useGo(`holdem-room-${mode}`);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  const isHost = lobby.hostId === lobby.you;
  const free = Math.max(0, settings.seats - lobby.seats.length);
  const secondsLeft = lobby.deadline ? Math.max(0, Math.ceil((lobby.deadline - now) / 1000)) : null;
  const start = () => send({ type: 'start' });
  const quit = (href: string) => {
    onLeave();
    go(href);
  };
  const facts = H.roomFacts(chips(settings.startingStack), settings.handsPerLevel);

  async function copyLink() {
    const link = `${location.origin}/holdem/${lobby.tableId}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt(en.roomCopyPrompt, link);
    }
  }

  const common = { home: true, nav: go, out, bar: false, helpHref: RULES, hud: <SoundToggle /> } as const;

  if (mode === 'solo') {
    return (
      <Frame
        {...common}
        screen="holdem-room-solo"
        title={H.name}
        strap={H.soloStrap}
        scene="hero-solo"
        main={<Seats lobby={lobby} searching={false} />}
        side={
          <div className="f-match">
            <p className="f-match-state">{en.roomShuffling}</p>
            <p className="f-fine on-red">{facts}</p>
          </div>
        }
        foot={
          <>
            {isHost && (
              <button type="button" className="f-go" onClick={start}>
                {en.startGame}
              </button>
            )}
            <button type="button" className="f-alt" onClick={() => quit('/?game=holdem&modus=solo')}>
              {en.roomLeave}
            </button>
          </>
        }
      />
    );
  }

  if (mode === 'ranked') {
    return (
      <Frame
        {...common}
        screen="holdem-room-ranked"
        title={en.matchTitle}
        strap={H.rankedStrap}
        scene="hero-ranked"
        main={<Seats lobby={lobby} searching />}
        side={
          <div className="f-match">
            <p className="f-match-state" role="status">
              {free === 0 ? en.matchFull : secondsLeft !== null ? en.matchStartIn(secondsLeft) : en.matchSearching}
            </p>
            <p className="f-match-points">{H.roomSeated(lobby.seats.length, settings.seats)}</p>
            <p className="f-fine on-red">{facts}</p>
          </div>
        }
        foot={
          <>
            <button type="button" className="f-go" onClick={() => quit('/?game=holdem&modus=ranked')}>
              {en.roomCancel}
            </button>
            {isHost && (
              <button type="button" className="f-alt" onClick={start}>
                {free > 0 ? H.roomStartBots(free) : en.matchStartNow}
              </button>
            )}
          </>
        }
      />
    );
  }

  return (
    <Frame
      {...common}
      screen="holdem-room-friends"
      title={H.name}
      strap={H.friendsStrap}
      tags={[en.friendsShare]}
      scene="hero-friends"
      main={
        <>
          <div className="f-code">
            <span className="f-label">{en.roomCode}</span>
            <strong className="f-code-value">{lobby.tableId}</strong>
            <button type="button" className="btn ghost" onClick={copyLink}>
              {copied ? en.friendsCopied : en.friendsCopy}
            </button>
          </div>
          <Seats lobby={lobby} searching={false} openHint={H.roomOpenHint} />
          {isHost && (
            <div className="h-room-bots">
              <button type="button" className="btn ghost" onClick={() => send({ type: 'addBot' })} disabled={free === 0}>
                {H.roomAddBot}
              </button>
              <button type="button" className="btn ghost" onClick={() => send({ type: 'removeBot' })} disabled={!lobby.seats.some((seat) => seat.bot)}>
                {H.roomRemoveBot}
              </button>
            </div>
          )}
        </>
      }
      side={
        <div className="f-terms">
          <p className="f-fixed">
            <b>{H.seatsCount(settings.seats)}</b> {H.stackValue(chips(settings.startingStack))}
          </p>
          <p className="f-fine on-red">
            {H.levelValue(settings.handsPerLevel)}. {H.unratedNote}
          </p>
        </div>
      }
      foot={
        <>
          {isHost ? (
            <button type="button" className="f-go" onClick={start}>
              {lobby.seats.length < HOLDEM_MIN_SEATS ? H.roomStartBots(1) : en.startGame}
            </button>
          ) : (
            <span className="f-free">{en.friendsHostStarts}</span>
          )}
          <button type="button" className="f-alt" onClick={() => quit('/?game=holdem&modus=friends')}>
            {en.roomLeave}
          </button>
        </>
      }
    />
  );
}
