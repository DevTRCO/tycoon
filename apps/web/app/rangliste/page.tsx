'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { chips } from '../../lib/config';

interface Row {
  name: string;
  chips: number;
  matchesPlayed: number;
  matchesWon: number;
  you: boolean;
}

export default function Leaderboard() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch('/api/leaderboard')
      .then((r) => r.json() as Promise<{ rows: Row[] }>)
      .then((data) => setRows(data.rows))
      .catch(() => setFailed(true));
  }, []);

  return (
    <main className="stage home">
      <Link href="/" className="logo small">
        Tycoon
      </Link>
      <h1 className="logo mid">Rangliste</h1>
      {failed && <p className="warn">Die Rangliste konnte nicht geladen werden.</p>}
      {rows && rows.length === 0 && <p className="note">Noch hat niemand gespielt.</p>}
      {rows && rows.length > 0 && (
        <div className="board-wrap">
          <table className="board">
            <thead>
              <tr>
                <th>#</th>
                <th>Name</th>
                <th className="num">Chips</th>
                <th className="num">Matches</th>
                <th className="num">Tycoon-Quote</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className={row.you ? 'you' : ''}>
                  <td>{i + 1}</td>
                  <td>
                    {row.name}
                    {row.you ? ' (du)' : ''}
                  </td>
                  <td className="num">{chips(row.chips)}</td>
                  <td className="num">{row.matchesPlayed}</td>
                  <td className="num">
                    {row.matchesPlayed ? `${Math.round((row.matchesWon / row.matchesPlayed) * 100)} %` : '–'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
