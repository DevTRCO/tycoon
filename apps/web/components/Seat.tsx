import { memo, type CSSProperties } from 'react';
import { Art } from './Art';
import type { ArtSlot } from './art-slots';
import { en } from './strings';

interface Props {
  id: string;
  /** left | mid | right: where the segment sits in the row, which decides where call-outs point. */
  pos: string;
  name: string;
  bot: boolean;
  title: string;
  score: number;
  cardCount: number;
  active: boolean;
  connected: boolean;
  passed: boolean;
  /** Finished this round: place and title. */
  rank: { place: number; label: string } | null;
  bankrupt: boolean;
  /** Art slot of the portrait a human has equipped. */
  portrait?: ArtSlot;
  /** This player's card back as a CSS image (`url(...)`), shown on the fan. */
  back: string;
  /** Reaction this player just sent. */
  emote: { key: number; text: string } | null;
}

const MAX_BACKS = 15;
const BOT_SLOTS: Record<string, ArtSlot> = { Mika: 'bot-mika', Juno: 'bot-juno', Raban: 'bot-raban' };

/**
 * An opponent's stage: a slanted segment of the top row with the portrait standing on its bottom edge,
 * and the status plate (who, title, cards left) laid over its upper corner. Cards fly out of the plate's fan.
 */
function SeatView(props: Props) {
  const { id, pos, name, bot, title, score, cardCount, active, connected, passed, rank, bankrupt, emote } = props;
  const out = !!rank || bankrupt;
  const last = !out && cardCount === 1;
  const backs = Math.min(cardCount, MAX_BACKS);
  const state = `${active ? ' active' : ''}${last ? ' last' : ''}${out ? ' done' : ''}${connected ? '' : ' off'}`;
  const slot = (bot ? BOT_SLOTS[name] : props.portrait) ?? 'avatar-default';
  return (
    <div className={`seat pos-${pos}${state}`} data-seat={id} style={{ '--back': props.back } as CSSProperties}>
      <div className="seg" aria-hidden>
        <div className="seg-in">
          <div className="seg-pic">
            <Art slot={slot} size="tile" fill glyph={Array.from(name.trim())[0]?.toUpperCase() ?? '?'} />
          </div>
        </div>
      </div>
      <div className="cap">
        {active && <span className="turn-flag">{en.onTurn}</span>}
        <div className="who">
          <div className="name">{name}</div>
          <div className="meta">
            {title && !rank && !bankrupt && <span className="role">{title}</span>}
            <span className="pts">{en.points(score)}</span>
            {!connected && <span className="away">{en.away}</span>}
          </div>
        </div>
        {bankrupt ? (
          <div className="rank-badge hot">{en.bankrupt}</div>
        ) : rank ? (
          <div className="rank-badge" key="rank">
            <b>{rank.place}.</b> {rank.label}
          </div>
        ) : (
          <div className="left" aria-label={en.cardsLeft(cardCount)}>
            <span className="k">{last ? en.lastCard : en.cards}</span>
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
      </div>
      {passed && !out && <span className="bubble">{en.passed}</span>}
      {emote && (
        <span className="say" key={emote.key}>
          {emote.text}
        </span>
      )}
    </div>
  );
}

/** Memoised by value: `rank` and `emote` are built anew on every render of the table. */
export const Seat = memo(
  SeatView,
  (a, b) =>
    a.id === b.id &&
    a.pos === b.pos &&
    a.name === b.name &&
    a.bot === b.bot &&
    a.title === b.title &&
    a.score === b.score &&
    a.cardCount === b.cardCount &&
    a.active === b.active &&
    a.connected === b.connected &&
    a.passed === b.passed &&
    a.bankrupt === b.bankrupt &&
    a.portrait === b.portrait &&
    a.back === b.back &&
    a.rank?.place === b.rank?.place &&
    a.rank?.label === b.rank?.label &&
    a.emote?.key === b.emote?.key &&
    a.emote?.text === b.emote?.text,
);
