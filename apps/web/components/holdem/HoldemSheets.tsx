'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { rankLabel, type BlindLevel, type Card, type PlayerId } from '@tycoon/holdem';
import { chips, en } from '../strings';
import type { Display, LogHand, LogLine } from './stage';

const H = en.holdem;
const SUIT_GLYPH = { S: '♠', H: '♥', D: '♦', C: '♣' } as const;

/** Cards as text: rank and suit, red suits in red. */
export function CardText({ cards }: { cards: readonly Card[] }) {
  return (
    <span className="lg-cards">
      {cards.map((c) => (
        <i key={c.id} className={c.suit === 'H' || c.suit === 'D' ? 'red' : ''}>
          {rankLabel(c.rank)}
          {SUIT_GLYPH[c.suit]}
        </i>
      ))}
    </span>
  );
}

function Close({ onClose, label }: { onClose: () => void; label: string }) {
  return (
    <button type="button" className="sheet-x" onClick={onClose} aria-label={label} title="Esc">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
        <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}

const STREET = { flop: H.flop, turn: H.turn, river: H.river } as const;
const BLIND = { small: H.logSmall, big: H.logBig, ante: H.logAnte } as const;

interface HistoryProps {
  log: LogHand[];
  you: PlayerId | null;
  nameOf: (id: PlayerId) => string;
  onClose: () => void;
}

/** Side sheet with the last hands: every action, the board, who showed what and who won. Newest at the bottom. */
export function HistorySheet({ log, you, nameOf, onClose }: HistoryProps) {
  const list = useRef<HTMLOListElement>(null);
  const size = log.reduce((sum, hand) => sum + hand.lines.length + 1, 0);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [size]);

  const who = (id: PlayerId) => <b className={`lg-who${id === you ? ' me' : ''}`}>{nameOf(id)}</b>;
  const line = (entry: LogLine): ReactNode => {
    switch (entry.kind) {
      case 'blind':
        return (
          <>
            {who(entry.by)} {H.logPosts(BLIND[entry.what], chips(entry.amount))}
          </>
        );
      case 'action':
        return (
          <>
            {who(entry.by)}{' '}
            {entry.action === 'fold'
              ? H.logFolds
              : entry.action === 'check'
                ? H.logChecks
                : entry.action === 'call'
                  ? H.logCalls(chips(entry.to))
                  : entry.action === 'bet'
                    ? H.logBets(chips(entry.to))
                    : H.logRaises(chips(entry.to))}
            {entry.allIn && <span className="lg-tag hot">{H.allIn}</span>}
          </>
        );
      case 'back':
        return (
          <>
            {who(entry.by)} {H.logBack(chips(entry.amount))}
          </>
        );
      case 'street':
        return (
          <>
            <span className="lg-set">{STREET[entry.street]}</span>
            <CardText cards={entry.board} />
          </>
        );
      case 'shown':
        return (
          <>
            {who(entry.by)} {H.logShows} <CardText cards={entry.cards} />
            {entry.hand && <span className="lg-tag">{entry.hand.name}</span>}
          </>
        );
      case 'mucked':
        return (
          <>
            {who(entry.by)} {H.logMucks}
          </>
        );
      case 'won':
        return (
          <>
            {who(entry.by)} {H.logWins(chips(entry.amount))}
            {entry.pot > 0 && <span className="lg-tag">{H.sidePot(entry.pot)}</span>}
          </>
        );
      case 'bust':
        return (
          <>
            {who(entry.by)} <span className="lg-tag hot">{H.logOut(entry.place)}</span>
          </>
        );
    }
  };

  return (
    <aside className="sheet log-sheet h-log" role="dialog" aria-label={H.historyTitle}>
      <header>
        <h2>{H.history}</h2>
        <Close onClose={onClose} label={H.historyClose} />
      </header>
      <ol ref={list} tabIndex={0}>
        {log.length === 0 && <li className="lg-empty">{H.historyEmpty}</li>}
        {log.map((hand) => (
          <li key={hand.handNo} className="h-log-hand">
            <h3>
              {H.hand(hand.handNo)} <small>{H.blindsShort(chips(hand.blinds.small), chips(hand.blinds.big))}</small>
            </h3>
            <ul>
              {hand.lines.map((entry, i) => (
                <li key={i} className={`lg-${entry.kind}${entry.kind === 'action' && (entry.action === 'fold' || entry.action === 'check') ? ' lg-pass' : ''}`}>
                  {line(entry)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </aside>
  );
}

interface InfoProps {
  display: Display;
  levels: readonly BlindLevel[];
  handsLeft: number;
  you: PlayerId | null;
  nameOf: (id: PlayerId) => string;
  onClose: () => void;
}

/** Small sheet under the hand chip: the blind levels and everybody's chips. */
export function MatchInfo({ display, levels, handsLeft, you, nameOf, onClose }: InfoProps) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus();
  }, []);
  const upcoming = levels.slice(display.level, display.level + 4);
  const ranked = [...display.seats].sort((a, b) => Number(a.out) - Number(b.out) || b.stack + b.bet - (a.stack + a.bet) || (a.place ?? 0) - (b.place ?? 0));
  return (
    <>
      <div className="sheet-veil" onClick={onClose} aria-hidden />
      <div className="sheet info-sheet" role="dialog" aria-labelledby="h-info-title" ref={box}>
        <header>
          <h2 id="h-info-title">
            {H.hand(display.handNo)} <small>{H.level(display.level + 1)}</small>
          </h2>
          <Close onClose={onClose} label={H.infoClose} />
        </header>
        <ul className="info-rules" aria-label={H.infoBlinds}>
          {upcoming.map((level, i) => (
            <li key={i} className={i === 0 ? 'on' : 'next'}>
              {H.blindsShort(chips(level.small), chips(level.big))}
            </li>
          ))}
        </ul>
        {upcoming.length > 1 && handsLeft > 0 && <p className="info-note">{H.nextBlinds(chips(upcoming[1]!.small), chips(upcoming[1]!.big), handsLeft)}</p>}
        <table className="info-scores">
          <thead>
            <tr>
              <th scope="col">{H.infoPlayer}</th>
              <th scope="col">{H.infoChips}</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((seat) => (
              <tr key={seat.id} className={seat.id === you ? 'you' : ''}>
                <th scope="row">
                  {nameOf(seat.id)}
                  {seat.id === you && <span className="lg-tag me-tag">{en.you}</span>}
                </th>
                <td>{seat.out ? H.infoOut(seat.place ?? 0) : chips(seat.stack + seat.bet)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
