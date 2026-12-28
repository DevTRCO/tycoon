import type { CSSProperties } from 'react';

interface Props {
  id: string;
  /** left | mid | right: where the plate sits in the row, which decides where call-outs point. */
  pos: string;
  name: string;
  title: string;
  score: number;
  cardCount: number;
  active: boolean;
  connected: boolean;
  passed: boolean;
  /** Finished this round: "1. Tycoon". */
  rank: { place: number; label: string } | null;
  bankrupt: boolean;
}

const MAX_BACKS = 15;

/** Status plate of an opponent: who, which title, how many cards are left. Cards fly out of its fan. */
export function Seat(props: Props) {
  const { id, pos, name, title, score, cardCount, active, connected, passed, rank, bankrupt } = props;
  const out = !!rank || bankrupt;
  const last = !out && cardCount === 1;
  const backs = Math.min(cardCount, MAX_BACKS);
  const state = `${active ? ' active' : ''}${last ? ' last' : ''}${out ? ' done' : ''}${connected ? '' : ' off'}`;
  return (
    <div className={`seat pos-${pos}${state}`} data-seat={id}>
      {active && <span className="turn-flag">Am Zug</span>}
      <div className="who">
        <div className="name">{name}</div>
        <div className="meta">
          <span className="role">{title}</span>
          <span className="pts">{score} P.</span>
          {!connected && <span className="away">weg</span>}
        </div>
      </div>
      {bankrupt ? (
        <div className="rank-badge hot">Bankrott</div>
      ) : rank ? (
        <div className="rank-badge" key="rank">
          <b>{rank.place}.</b> {rank.label}
        </div>
      ) : (
        <div className="left" aria-label={`${cardCount} Karten`}>
          <span className="k">{last ? 'Letzte' : 'Karten'}</span>
          <b className="n" key={cardCount}>
            {cardCount}
          </b>
        </div>
      )}
      {!out && (
        <div className="fan" style={{ '--c': backs } as CSSProperties} aria-hidden>
          {Array.from({ length: backs }, (_, k) => (
            <i key={k} className="mini" style={{ '--k': k } as CSSProperties} />
          ))}
        </div>
      )}
      {passed && !out && <span className="bubble">Passt</span>}
    </div>
  );
}
