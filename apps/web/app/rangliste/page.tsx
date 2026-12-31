'use client';

import { useEffect, useState } from 'react';
import { START_RATING, tierFor } from '@tycoon/protocol';
import { useAccount } from '../../components/account';
import { Frame, Hud, useGo } from '../../components/Frame';
import { Avatar, RankBadge, Stars } from '../../components/parts';
import { chips, en, tierName } from '../../components/strings';

const H = en.holdem;
type Game = 'tycoon' | 'holdem';

/** A row of the Hold'em board. Every number may be missing on a server that predates Hold'em. */
interface HoldemRow {
  name?: string;
  holdemRating?: number;
  holdem_rating?: number;
  holdemPlayed?: number;
  holdemWon?: number;
  you?: boolean;
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function HoldemBoard() {
  const [rows, setRows] = useState<HoldemRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch('/api/leaderboard?game=holdem')
      .then((r) => r.json() as Promise<{ game?: string; rows?: HoldemRow[] }>)
      // An older server ignores the game and answers with the Tycoon board: nothing to show then.
      .then((data) => setRows(data.game === 'holdem' && Array.isArray(data.rows) ? data.rows : []))
      .catch(() => setFailed(true));
  }, []);

  const rated = (rows ?? [])
    .map((row) => ({ ...row, rating: num(row.holdemRating) ?? num(row.holdem_rating), played: num(row.holdemPlayed) ?? 0, won: num(row.holdemWon) ?? 0 }))
    .filter((row): row is typeof row & { rating: number } => row.rating !== null && row.played > 0);

  if (failed) return <p className="f-warn">{en.boardFailed}</p>;
  if (!rows) return <div className="f-board skeleton" aria-hidden />;
  if (rated.length === 0) return <p className="f-note">{H.boardNone}</p>;
  return (
    <table className="f-board">
      <thead>
        <tr>
          <th className="c-place">{en.boardPlace}</th>
          <th className="c-name">{en.boardName}</th>
          <th className="c-num">{H.boardRating}</th>
          <th className="c-num">
            <span className="wide">{en.boardWinsGames}</span>
            <abbr className="narrow" title={en.boardWinsGames}>
              {en.boardWinsGamesShort}
            </abbr>
          </th>
        </tr>
      </thead>
      <tbody>
        {rated.map((row, i) => (
          <tr key={i} className={row.you ? 'you' : ''} aria-current={row.you ? 'true' : undefined}>
            <td className="c-place">{i + 1}</td>
            <td className="c-name">
              <span className="f-board-name">
                <Avatar name={row.name ?? ''} />
                <span>{row.name ?? ''}</span>
                {row.you && <span className="f-chip hot">{en.boardYou}</span>}
              </span>
            </td>
            <td className="c-num strong">{chips(row.rating)}</td>
            <td className="c-num">
              {row.won} / {row.played}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface Row {
  name: string;
  chips: number;
  matchesPlayed: number;
  matchesWon: number;
  /** Absent on servers that predate ranked play. */
  rating?: number;
  you: boolean;
}

export default function Leaderboard() {
  const acc = useAccount();
  const { out, go } = useGo('board');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [game, setGame] = useState<Game>('tycoon');

  useEffect(() => {
    if (new URLSearchParams(location.search).get('game') === 'holdem') setGame('holdem');
  }, []);

  useEffect(() => {
    fetch('/api/leaderboard')
      .then((r) => r.json() as Promise<{ rows: Row[] }>)
      .then((data) => setRows(data.rows))
      .catch(() => setFailed(true));
  }, []);

  return (
    <Frame
      screen="board"
      variant="doc"
      title={en.boardTitle}
      strap={en.boardStrap}
      back="/"
      nav={go}
      out={out}
      hud={<Hud acc={acc} bonus={false} />}
      main={
        <div className="f-board-wrap">
          <div className="f-board-tabs" role="group" aria-label={H.boardTabs}>
            <button type="button" aria-pressed={game === 'tycoon'} onClick={() => setGame('tycoon')}>
              {H.boardTycoonTab}
            </button>
            <button type="button" aria-pressed={game === 'holdem'} onClick={() => setGame('holdem')}>
              {H.boardTab}
            </button>
          </div>
          {game === 'holdem' && <HoldemBoard />}
          {game === 'tycoon' && failed && <p className="f-warn">{en.boardFailed}</p>}
          {game === 'tycoon' && rows && rows.length === 0 && <p className="f-note">{en.boardEmpty}</p>}
          {game === 'tycoon' && !rows && !failed && <div className="f-board skeleton" aria-hidden />}
          {game === 'tycoon' && rows && rows.length > 0 && (
            <table className="f-board">
              <thead>
                <tr>
                  <th className="c-place">{en.boardPlace}</th>
                  <th className="c-name">{en.boardName}</th>
                  <th className="c-rank">{en.boardRank}</th>
                  <th className="c-num">{en.boardPoints}</th>
                  <th className="c-num">
                    <span className="wide">{en.boardWinsGames}</span>
                    <abbr className="narrow" title={en.boardWinsGames}>
                      {en.boardWinsGamesShort}
                    </abbr>
                  </th>
                  <th className="c-num">{en.boardChips}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => {
                  const rating = row.rating ?? START_RATING;
                  return (
                    <tr key={i} className={row.you ? 'you' : ''} aria-current={row.you ? 'true' : undefined}>
                      <td className="c-place">{i + 1}</td>
                      <td className="c-name">
                        <span className="f-board-name">
                          <Avatar name={row.name} />
                          <span>{row.name}</span>
                          {row.you && <span className="f-chip hot">{en.boardYou}</span>}
                        </span>
                      </td>
                      <td className="c-rank">
                        <span className="f-board-rank">
                          <RankBadge rating={rating} />
                          <span className="tier">{tierName(tierFor(rating))}</span>
                          <Stars rating={rating} />
                        </span>
                      </td>
                      <td className="c-num strong">{chips(rating)}</td>
                      <td className="c-num">
                        {row.matchesWon} / {row.matchesPlayed}
                      </td>
                      <td className="c-num">{chips(row.chips)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      }
    />
  );
}
