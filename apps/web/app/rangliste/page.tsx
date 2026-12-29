'use client';

import { useEffect, useState } from 'react';
import { START_RATING, tierFor } from '@tycoon/protocol';
import { useAccount } from '../../components/account';
import { Frame, Hud, useGo } from '../../components/Frame';
import { Avatar, RankBadge, Stars } from '../../components/parts';
import { chips, en, tierName } from '../../components/strings';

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
          {failed && <p className="f-warn">{en.boardFailed}</p>}
          {rows && rows.length === 0 && <p className="f-note">{en.boardEmpty}</p>}
          {!rows && !failed && <div className="f-board skeleton" aria-hidden />}
          {rows && rows.length > 0 && (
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
