'use client';

import { useEffect, useRef } from 'react';
import { WHEEL_RANK, wheelCount, type PlayerId, type Title } from '@tycoon/engine';
import type { BotLevel, Mode } from '@tycoon/protocol';
import { chips } from '../lib/config';
import { setLabel } from './hints';
import { en } from './strings';
import type { LogEntry } from './useStage';
import type { TableState } from './useTable';

const SUIT_GLYPH = { S: '♠', H: '♥', D: '♦', C: '♣' } as const;
const RANK_SHORT: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' };

const MODE_LABEL: Record<Mode, string> = { ranked: en.modeRanked, friends: en.modeFriends, solo: en.modeSolo };
const LEVEL_LABEL: Record<BotLevel, string> = { easy: en.levelEasy, normal: en.levelNormal, hard: en.levelHard };

function Close({ onClose, label }: { onClose: () => void; label: string }) {
  return (
    <button type="button" className="sheet-x" onClick={onClose} aria-label={label} title="Esc">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
        <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}

interface LogProps {
  entries: LogEntry[];
  round: number;
  you: PlayerId;
  nameOf: (id: PlayerId) => string;
  titleOfPlace: (place: number) => string;
  onClose: () => void;
}

/** Side sheet with everything that happened in the current round. The game goes on behind it. */
export function LogSheet({ entries, round, you, nameOf, titleOfPlace, onClose }: LogProps) {
  const list = useRef<HTMLOListElement>(null);
  const count = entries.length;
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);

  const who = (id: PlayerId) => (
    <b className={`lg-who${id === you ? ' me' : ''}`}>{nameOf(id)}</b>
  );
  const line = (entry: LogEntry) => {
    switch (entry.kind) {
      case 'play':
        return (
          <>
            {who(entry.by)}
            <span className="lg-set">{setLabel(entry.cards) || en.logCards(entry.cards.length)}</span>
            <span className="lg-cards">
              {entry.cards.map((c) => (
                <i key={c.id} className={c.suit === 'H' || c.suit === 'D' ? 'red' : ''}>
                  {c.suit ? `${RANK_SHORT[c.rank] ?? c.rank}${SUIT_GLYPH[c.suit]}` : c.rank === WHEEL_RANK ? 'W' : '✦'}
                </i>
              ))}
            </span>
          </>
        );
      case 'pass':
        return (
          <>
            {who(entry.by)} {en.logPasses}
          </>
        );
      case 'trick':
        return entry.reason === 'allPassed' ? (
          <>
            {en.logTrickTo} {who(entry.lead)}
          </>
        ) : (
          <>
            <span className={`lg-tag${entry.reason === 'wheelStop' ? ' hot' : ''}`}>
              {entry.reason === 'wheelStop' ? en.logWheel : entry.reason === 'eightStop' ? en.logEightStop : en.logSpadeThree}
            </span>
            {who(entry.lead)} {en.logLeadsAgain}
          </>
        );
      case 'revolution':
        return <span className="lg-tag hot">{entry.active ? en.revolution : en.counterRevolution}</span>;
      case 'finished':
        return (
          <>
            {who(entry.by)} {en.logOut}
            <span className="lg-tag">{en.logPlace(entry.place)}</span>
            <span className="lg-tag">{titleOfPlace(entry.place)}</span>
          </>
        );
      case 'bankrupt':
        return (
          <>
            {who(entry.by)} <span className="lg-tag hot">{en.logBankrupt}</span>
          </>
        );
      case 'gave':
        return (
          <>
            {who(entry.from)} {en.logGives(entry.count)} {who(entry.to)}
          </>
        );
      case 'start':
        return (
          <>
            {who(entry.lead)} {en.logLeads}
          </>
        );
      case 'roundEnd':
        return <span className="lg-tag">{en.logRoundOver}</span>;
    }
  };

  return (
    <aside className="sheet log-sheet" role="dialog" aria-label={`${en.logTitle}. ${en.logRound(round)}`}>
      <header>
        <h2>
          {en.log} <small>{en.logRound(round)}</small>
        </h2>
        <Close onClose={onClose} label={en.logClose} />
      </header>
      <ol ref={list} tabIndex={0}>
        {entries.length === 0 && <li className="lg-empty">{en.logEmpty}</li>}
        {entries.map((entry) => (
          <li key={entry.key} className={`lg-${entry.kind}`}>
            {line(entry)}
          </li>
        ))}
      </ol>
    </aside>
  );
}

interface InfoProps {
  state: TableState;
  mode: Mode;
  titleLabel: Record<Title, string>;
  onClose: () => void;
}

/** Small sheet under the round chip: what is being played for, under which rules, and how it stands. */
export function RoundInfo({ state, mode, titleLabel, onClose }: InfoProps) {
  const { view, seats } = state;
  const rules = view.rules;
  const close = useRef<HTMLDivElement>(null);
  useEffect(() => {
    close.current?.querySelector<HTMLElement>('button')?.focus();
  }, []);
  const switches: [string, boolean][] = [
    [en.ruleJokers(rules.jokers), rules.jokers > 0],
    [en.ruleRevolution, rules.revolution],
    [en.ruleEightStop, rules.eightStop],
    [en.ruleSpadeThree, rules.spadeThreeBeatsJoker],
    [en.ruleExchange, rules.exchange],
    [en.ruleBankruptcy, rules.bankruptcy],
  ];
  const wheels = wheelCount(rules) > 0;
  if (wheels) switches.push([en.ruleWheel, true]);
  return (
    <>
      <div className="sheet-veil" onClick={onClose} aria-hidden />
      <div className="sheet info-sheet" role="dialog" aria-labelledby="info-title" ref={close}>
        <header>
          <h2 id="info-title">
            {en.logRound(view.round)} <small>{en.infoOf(rules.rounds)}</small>
          </h2>
          <Close onClose={onClose} label={en.infoClose} />
        </header>
        <dl className="info-facts">
          <div>
            <dt>{en.infoMode}</dt>
            <dd>{MODE_LABEL[mode]}</dd>
          </div>
          {mode === 'solo' && state.level && (
            <div>
              <dt>{en.infoBots}</dt>
              <dd>{LEVEL_LABEL[state.level] ?? state.level}</dd>
            </div>
          )}
          <div>
            <dt>{en.infoStake}</dt>
            <dd>{mode === 'solo' ? en.infoNoStake : en.infoChips(chips(state.stake))}</dd>
          </div>
        </dl>
        <ul className="info-rules" aria-label={en.infoRules}>
          {switches.map(([label, on]) => (
            <li key={label} className={on ? 'on' : 'off'}>
              <span className="sr-only">{on ? `${en.infoOn}: ` : `${en.infoOff}: `}</span>
              {label}
            </li>
          ))}
        </ul>
        {wheels && (
          <p className="info-note">
            <b>{en.ruleWheel}</b>
            {en.ruleWheelNote}
          </p>
        )}
        <table className="info-scores">
          <thead>
            <tr>
              <th scope="col">{en.infoPlayer}</th>
              <th scope="col">{en.infoTitle}</th>
              <th scope="col">{en.infoPoints}</th>
            </tr>
          </thead>
          <tbody>
            {seats.map((seat) => {
              const p = view.players.find((x) => x.id === seat.id);
              return (
                <tr key={seat.id} className={seat.id === view.you ? 'you' : ''}>
                  <th scope="row">
                    {seat.name}
                    {seat.id === view.you && <span className="lg-tag me-tag">{en.you}</span>}
                  </th>
                  <td>{p?.title ? titleLabel[p.title] : en.titleNone}</td>
                  <td>{p?.score ?? 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
