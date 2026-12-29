import { memo, type CSSProperties } from 'react';
import { JOKER_RANK, WHEEL_RANK, rankLabel, type Card } from '@tycoon/engine';
import { ART_AVAILABLE } from './art-manifest';
import { en } from './strings';

const SUIT_GLYPH = { S: '♠', H: '♥', D: '♦', C: '♣' } as const;

/** Tarot figure per rank. Placeholder line art until the generated illustrations exist. */
const FACES: Record<number, { motif: string; name: string; numeral: string }> = {
  11: { motif: 'm-jack', name: en.faceJack, numeral: 'I' },
  12: { motif: 'm-queen', name: en.faceQueen, numeral: 'III' },
  13: { motif: 'm-king', name: en.faceKing, numeral: 'IV' },
  14: { motif: 'm-ace', name: en.faceAce, numeral: 'XVII' },
  [JOKER_RANK]: { motif: 'm-fool', name: en.faceJoker, numeral: '0' },
  [WHEEL_RANK]: { motif: 'm-wheel', name: en.faceWheel, numeral: 'X' },
};

interface Props {
  card: Card;
  /** Scale relative to the 168x268 design size. Omit to inherit `--s` from CSS. */
  scale?: number;
  selected?: boolean;
  /** Makes the card a button. It is called with the card's id, so one stable function serves the whole hand. */
  onPick?: (id: string) => void;
  tilt?: number;
  /** Cannot be part of any play right now. */
  dim?: boolean;
  /** Same rank as the current selection. */
  mate?: boolean;
  /** Cannot be chosen right now (the Wheel during the exchange). */
  locked?: boolean;
}

function CardFace({ card, scale, selected, onPick, tilt, dim, mate, locked }: Props) {
  const joker = card.rank === JOKER_RANK;
  const wheel = card.rank === WHEEL_RANK;
  const red = card.suit === 'H' || card.suit === 'D';
  const face = FACES[card.rank];
  const glyph = card.suit ? SUIT_GLYPH[card.suit] : '';
  const pips = card.rank === 15 ? 2 : card.rank;
  // The figure's name is not printed on the card; it lives on in the accessible label and the tooltip.
  const label = wheel ? face!.name : joker ? `${en.joker}, ${face!.name}` : face ? `${rankLabel(card.rank)}${glyph}, ${face.name}` : `${rankLabel(card.rank)}${glyph}`;
  const index = wheel ? 'W' : joker ? '✦' : rankLabel(card.rank);
  const sub = wheel ? 'X' : joker ? 'JK' : glyph;

  const body = (
    <div className={`card${red ? ' red' : ''}${wheel ? ' wheel' : ''}`}>
      <div className="frame" />
      {face && <div className="num">{face.numeral}</div>}
      <div className="idx">
        {index}
        <span>{sub}</span>
      </div>
      <div className="idx br" aria-hidden>
        {index}
        <span>{sub}</span>
      </div>
      {wheel && ART_AVAILABLE.includes('card-wheel') ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="art" src="/art/card-wheel.webp" alt="" decoding="async" />
      ) : face ? (
        <svg className="art" viewBox="0 0 140 170" aria-hidden>
          <use href={`#${face.motif}`} />
        </svg>
      ) : (
        <div className={`pips n${pips}`} aria-hidden>
          {Array.from({ length: pips }, (_, i) => (
            <i key={i}>{glyph}</i>
          ))}
        </div>
      )}
    </div>
  );

  // Unset values fall back to whatever the surrounding layout defines in CSS.
  const style = {
    ...(scale !== undefined && { '--s': scale }),
    ...(tilt !== undefined && { '--r': `${tilt}deg` }),
  } as CSSProperties;
  const className = `card-wrap${selected ? ' selected' : ''}${dim ? ' cant' : ''}${mate && !selected ? ' mate' : ''}${locked ? ' locked' : ''}`;
  return onPick ? (
    <button type="button" className={className} style={style} onClick={() => onPick(card.id)} aria-label={label} title={face?.name} aria-pressed={!!selected} data-card={card.id}>
      {body}
    </button>
  ) : (
    <div className={className} style={style} aria-label={locked ? `${label}. ${en.wheelLocked}` : label} title={locked ? en.wheelLocked : face?.name} data-card={card.id}>
      {body}
    </div>
  );
}

/**
 * A card face. Memoised: a hand is up to 14 of these, and the table re-renders on every server message,
 * so a card only renders again when something about that card changed.
 */
export const CardView = memo(
  CardFace,
  (a, b) =>
    a.card.id === b.card.id &&
    a.card.rank === b.card.rank &&
    a.card.suit === b.card.suit &&
    a.scale === b.scale &&
    a.selected === b.selected &&
    a.onPick === b.onPick &&
    a.tilt === b.tilt &&
    a.dim === b.dim &&
    a.mate === b.mate &&
    a.locked === b.locked,
);

/** A face-down card. `image` is the equipped back as a CSS image (see `backImage`); without it the drawn back shows. */
export function CardBack({ scale, image }: { scale?: number; image?: string }) {
  const art = image && image !== 'none';
  return (
    <div className="card-wrap" style={scale !== undefined ? ({ '--s': scale } as CSSProperties) : undefined}>
      <div className={`card back${art ? ' has-art' : ''}`} style={art ? { backgroundImage: image } : undefined}>
        {!art && (
          <>
            <div className="frame" />
            <svg className="art" viewBox="0 0 140 170" aria-hidden>
              <use href="#m-back" />
            </svg>
          </>
        )}
      </div>
    </div>
  );
}

/** Shared SVG definitions; render once per page. */
export const CardMotifs = memo(function CardMotifs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden dangerouslySetInnerHTML={MOTIFS_HTML} />
  );
});

/*
 * The ink strokes are hand-wobbled in the path data itself (straight source shapes, flattened and pushed
 * around by low-frequency noise). They used to get that look from an SVG filter (feTurbulence +
 * feDisplacementMap) on every stroke, which phones had to rasterise again for each card on every repaint.
 */

const MOTIFS = `
<defs>
<g id="m-fool">
  <circle class="fy" cx="76" cy="62" r="46"/>
  <path class="fv" d="M30 104 L22 38 L52 70 L70 20 L88 70 L122 40 L112 106 Z" transform="translate(5 4)"/>
  <path class="ink" d="M29.8 103.8l-.6-5-.4-4.9-.5-5-.7-5.1-.6-5.1-.6-5.1-.7-5.1-.7-5.2-.5-4.9-.5-5-.6-5.1-.6-5.1-.7-5.1 3.4 3.6 3.4 3.6 3.4 3.6 3.2 3.5 3.1 3.3 3.2 3.4 3.4 3.6 3.4 3.7 3.3 3.5 1.7-4.5 1.6-4.5 1.7-4.6 1.7-4.4 1.7-4.5 1.8-4.4 1.6-4.6 1.6-4.6 1.5-4.6 1.6-4.7 1.7-4.4 1.5 4.5 1.7 4.5 1.6 4.6 1.6 4.4 1.4 4.4 1.6 4.5 1.6 4.5 1.7 4.6 1.8 4.7 1.7 4.6 1.7 4.6 3.6-3.6 3.7-3.3 3.9-3.2 3.9-3.2 3.8-3.4 3.7-3.4 3.7-3.4 3.7-3.4 3.8-3.3-.7 5.1-.8 5-.7 5.2-.6 5.2-.8 5.2-.8 5-.8 5-.8 5-1 5-.9 4.8-.8 5.1-.7 5.2-.6 5.2-4.1-1.4-4-1.1-3.8-.9-3.9-.8-3.9-.8-3.9-.7-4-.6-4-.4-3.9-.4-3.9-.2-3.9-.1-4.1-.1-4 0-3.9 .2-3.7 .5-3.8 .6-3.7 .7-3.9 .7-3.9 .8-3.9 .9-3.8 1.1z"/>
  <path class="ink" d="M28 33l-.3 2.1-1 1.9-1.6 1.3-2 .7-2.1 0-1.9-.8-1.7-1.3-1.1-1.9-.3-2 .3-2.1 1.1-1.8 1.6-1.3 1.9-.7 2.1 0 2 .7 1.6 1.3 1 1.8z"/><path class="ink" d="M76.2 14.2l-.4 2-1.1 1.8-1.6 1.3-2 .7-2.1 0-2-.8-1.6-1.3-1-1.8-.3-2 .4-2.1 1.1-1.7 1.6-1.3 2-.7 2 0 2 .7 1.6 1.3 1 1.8z"/><path class="ink" d="M128 35l-.3 2.1-1 1.8-1.7 1.3-2 .6-2.2-.1-2.1-.8-1.6-1.3-1-1.8-.4-2.1 .4-2 1-1.8 1.6-1.4 2-.6 2.2 0 2 .8 1.7 1.4 1 1.8z"/>
  <path class="ink" d="M34.4 118.4l3.7-1.4 3.7-1.4 3.7-1.2 3.9-.9 3.7-.9 3.8-.7 3.8-.6 3.9-.2 3.9-.1 4 .1 4 .2 4 .4 3.9 .5 3.9 .6 3.9 .7 3.9 .8 3.9 1 4 1.3 4.1 1.5M40.1 132.1l3.8-1.4 3.8-1.2 3.8-1 3.7-.9 3.7-.8 3.8-.5 3.9-.2 3.9-.1 3.8 0 3.8 .2 3.9 .4 4 .7 4 1 4 1.1 4.1 1.2 4.1 1.6"/>
  <path class="ink thin" d="M52 84l2.4-2.5 2.4-1.3 2.4-.1 2.3 1.3 2.3 2.4M78.2 84.2l2.5-2.5 2.4-1.2 2.4-.1 2.3 1.2 2.4 2.6M55.7 97.7l3.5 2.2 3.7 1.7 3.6 1.1 3.6 .4 3.5-.4 3.4-.9 3.5-1.6 3.4-2.3"/>
  <path class="ink thin" d="M10.1 150.1l3.8-4.2 3.9-4.1M124 152l2.7-3.3 2.6-3.4 2.6-3.4M5.9 75.9l4.2 1.2 4 1M127.9 79.9l4-1 4-1"/>
</g>
<g id="m-king">
  <rect class="fv" x="34" y="20" width="84" height="120" rx="42"/>
  <path class="fy" d="M26 96 L20 50 L46 74 L70 36 L94 74 L120 50 L114 96 Z" transform="translate(5 5)"/>
  <path class="ink" d="M26 96l-.6-5-.6-5.1-.7-5.1-.7-5.2-.7-5.2-.8-5.2-.6-5-.6-5.1-.6-5 3.8 3.5 3.7 3.4 3.5 3.2 3.7 3.4 3.7 3.5 3.7 3.4 3.8 3.5 2.6-4.3 2.7-4.2 2.7-4.2 2.6-4.2 2.8-4.2 2.7-4.1 2.8-4.1 2.7-4.2 2.6-4.3 2.5 4.1 2.4 4 2.5 4 2.7 4.2 2.8 4.3 2.7 4.4 2.7 4.2 2.6 4.2 2.7 4.2 3.7-3.5 3.7-3.4 3.8-3.3 3.7-3.5 3.7-3.5 3.7-3.4 3.7-3.4-.6 5.2-.5 5.2-.6 5.2-.7 5.1-.8 5-.7 5.1-.8 4.9-.8 5-.8 5-5-.1-4.8 .1-4.6 .3-4.7 .1-4.9 .1-4.9-.1-4.9 0-4.9 0-4.9 0-5.1-.2-5-.1-4.8 .1-4.8 .1-4.8 .1-4.8 0-4.9 0-4.9 0zM26 96l-.1 5.2 .1 5.4 0 5.4 5 .1 4.9 .1 4.9-.1 4.8 0 4.9 0 4.8-.1 4.8-.1 4.9 0 5 .1 5 .1 5 .1 4.9 0 4.8 0 4.8-.2 4.7-.1 4.9-.1 5 .2 5 .1-.2-5.5-.2-5.6-.2-5.5"/>
  <path class="ink" d="M76 28l-.3 2.1-1.1 1.8-1.5 1.4-1.9 .8-2 0-2-.7-1.6-1.4-1.1-1.9-.5-2.1 .4-2 1-1.9 1.6-1.3 2-.7 2.1 0 1.9 .7 1.6 1.4 1.1 1.8z"/><path class="ink" d="M23.1 44.1l-.3 1.8-.8 1.5-1.4 1.1-1.6 .5-1.8 0-1.6-.6-1.3-1.1-.9-1.5-.3-1.7 .3-1.7 .9-1.5 1.3-1.1 1.6-.7 1.7 0 1.7 .7 1.3 1.1 .9 1.5z"/><path class="ink" d="M127.2 44.2l-.4 1.6-.9 1.5-1.4 1-1.8 .5-1.8-.1-1.6-.6-1.3-1.1-.9-1.5-.3-1.7 .3-1.8 .8-1.5 1.3-1.1 1.7-.5 1.8 0 1.8 .7 1.4 1.3 .9 1.5z"/>
  <path class="ink thin" d="M39.9 103.9l4.1 .1 4 0M55.8 103.8l4 0 4.2 .2M72.1 104.1l4 0 4 0M88.1 104.1l4 0 3.9-.1"/>
  <path class="ink" d="M70 122l0 4.7-.1 4.7-.1 4.7 .1 4.8 .1 4.9 .1 4.8 0 4.7 0 4.8M58.2 134.2l4.7-.1 4.6-.2 4.7-.1 4.6-.2 4.9 .1"/>
  <path class="ink thin" d="M13.9 131.9l5 2 5 2M125.9 131.9l-4.9 2.1-4.7 2.3M30.2 12.2l1.9 3.9 1.9 3.9M109.9 11.9l-1.9 4.1-2 4"/>
</g>
<g id="m-queen">
  <circle class="fy" cx="64" cy="58" r="44"/>
  <path class="fv" d="M40 44 Q70 104 100 44 Z" transform="translate(6 5)"/>
  <path class="ink" d="M36.1 42.1l4.6-.3 4.7-.1 5 .1 5 .2 5.1 .2 4.9 .1 4.8-.1 4.6-.3 4.7-.2 4.9 .1 4.9 .1 4.9 0 4.9 0 4.9 .1-.3 5.4-.6 5-.9 4.6-1 4.4-1.1 4.1-1.1 3.9-1.2 3.9-1.3 3.5-1.4 3.2-1.6 3-1.7 2.8-1.8 2.4-2.1 2.1-2.3 1.8-2.3 1.6-2.4 1.3-2.6 1.1-2.7 .9-2.8 .6-2.9 .3-3-.4-2.9-.7-2.8-.9-2.6-1.2-2.3-1.3-2.2-1.5-2.1-1.8-1.9-2.1-1.8-2.3-1.7-2.6-1.7-3-1.6-3.2-1.4-3.5-1.2-3.7-1.2-4-1-4.3-.8-4.5-.6-4.6-.5-4.9-.5-5.3zM69.9 97.9l.2 5.3 0 5.2-.1 5 0 5.1 0 5.2 0 5.1-.2 5M46.2 140.2l3.8-1.9 3.7-1.6 3.7-1.4 3.5-1.1 3.6-.8 3.6-.4 3.5-.2 3.6 .2 3.7 .7 3.7 1 3.9 1.5 3.8 1.8 3.8 2.1-4.9-.1-5-.2-4.9-.1-4.7 .1-4.7 .1-4.7 .1-4.6 .2-4.7 .1-4.8 0z"/>
  <path class="ink thin" d="M47.8 55.8l3.5 2.4 3.4 1.9 3.4 1.6 3.5 1.2 3.4 .8 3.4 .4 3.3-.1 3.4-.5 3.3-.7 3.4-1.2 3.2-1.6 3.4-2 3.4-2.2"/>
  <path class="ink" d="M70.1 30.1l-2.6-4.3-2-3.8-1.4-3.4-.8-3-.3-2.6 .3-2.1 .9-1.8 1.5-1.3 2-1 2.5-.6 2.5 .5 1.9 1 1.4 1.5 .9 1.8 .3 2.2-.3 2.6-.9 2.9-1.5 3.4-2 3.7-2.4 4.3M70.1 30.1l-5.2-1.6-4.4-1.9-3.8-2.1-2.9-2.2-2.2-2.5-1.4-2.5-.6-2.7 .1-2.9M70.1 30.1l5-1.7 4.5-1.7 3.7-1.9 2.9-2.1 2.1-2.4 1.4-2.5 .6-2.7-.1-2.9"/>
  <path class="ink thin" d="M16.2 96.2l2.3-3.3 1.3-3.3 .4-3.4-.5-3.3-1.3-3.4-2.3-3.4-2.1 3.4-1.3 3.4-.5 3.3 .5 3.4 1.4 3.3 2.1 3.3M124.1 108.1l2.2-3.4 1.2-3.4 .3-3.5-.5-3.4-1.3-3.3-2.1-3.2-2.3 3.3-1.4 3.2-.4 3.4 .5 3.4 1.5 3.5 2.3 3.4M19.7 149.7l5 0 5.1 .1M111.9 151.9l5.1 .1 5 0"/>
</g>
<g id="m-jack">
  <path class="fy" d="M20 150 L70 10 L120 150 Z"/>
  <path class="fv" d="M64 22 h12 l4 86 h-20 z" transform="translate(5 4)"/>
  <path class="ink" d="M70.2 8.2l2 4.4 2 4.4 1.9 4.3 2 4.4 2 4.4-.3 4.7-.3 4.7-.2 4.8-.2 4.8-.1 4.9 0 5 .1 5.1 .1 5.1 0 5-.2 4.8-.2 4.8-.3 4.7-.2 4.8-.1 4.9 0 5 0 5-5.4-.1-5.4-.1-5.5-.1-.2-4.9-.3-5.1-.2-4.9 0-4.8 0-4.7 0-4.8-.1-4.8-.1-4.9-.1-4.8-.2-5-.1-4.8 0-4.8 0-4.8-.2-4.9-.2-5-.2-4.9 2-4.4 2-4.4 2.1-4.3 2.1-4.3zM44 108l5.2 0 5.1-.1 5.2 0 5.3 .1 5.3 .1 5.2 0 5.3 .1 5.3 .1 5-.2 5.1-.1M70.1 108.1l-.1 4.8 0 4.8 0 4.9 0 4.8-.1 4.8-.1 4.8 .1 4.9"/>
  <path class="ink" d="M78 150l-.4 2.8-1.3 2.5-2.1 1.8-2.7 .9-2.9-.1-2.7-1-2.1-1.8-1.3-2.3-.4-2.7 .5-2.7 1.3-2.5 2.1-1.8 2.5-1 2.8-.1 2.6 1 2.1 1.7 1.4 2.5z"/>
  <path class="ink thin" d="M70.2 34.2l0 4.9-.1 4.8-.2 4.7-.1 4.9 .1 5 .2 5.1 .1 5.1 0 4.9-.2 4.7-.1 4.9 0 4.9-.1 4.8 .1 5"/>
  <path class="ink" d="M24.1 40.1l2.9-2.9 2.8-2 2.8-1 2.8-.1 2.7 .8 2.8 1.9 2.8 2.9 2.9 3 2.9 2 2.9 1.1 3 .1 3-.9 3-1.8 2.9-2.9" transform="translate(-10 4)"/>
  <path class="ink thin" d="M104 30l1.9 4.9 2 5 4.9 1.9 5 2-4.9 2.1-4.8 2.2-2.1 4.9-2 5-1.9-4.9-2-5-5.1-2.1-5.1-2.1 5-2 5-2 2-5zM21.9 109.9l1.4 3.4 1.5 3.5 3.7 1.7 3.8 1.8-3.8 1.2-3.7 1.3-1.6 3.4-1.4 3.6-1.6-3.6-1.6-3.6-3.5-1.5-3.4-1.4 3.4-1.6 3.5-1.5 1.6-3.4z"/>
</g>
<g id="m-wheel">
  <circle class="fv" cx="76" cy="90" r="50"/>
  <path class="ink" d="M119.9 84.9l-.3 4.9-.9 4.8-1.2 4.9-1.5 4.8-2.1 4.6-2.5 4.3-3.1 4-3.3 3.6-3.7 3.4-4.1 2.8-4.4 2.5-4.7 1.9-4.9 1.4-4.9 1.1-4.8 .7-4.9 .3-4.8-.2-4.7-.7-4.8-1.3-4.7-1.9-4.4-2.3-4.2-2.7-3.8-3-3.5-3.4-3.4-4.1-3-4.2-2.4-4.4-1.9-4.6-1.4-4.7-.9-4.8-.4-4.9-.1-5 .5-5 .9-5 1.4-4.8 1.9-4.6 2.5-4.3 2.9-4 3.3-3.8 3.5-3.5 3.6-3.4 4-2.9 4.5-2.2 4.8-1.7 4.9-1.2 5.1-.7 5-.4 4.8 0 4.8 .5 4.8 1 4.7 1.6 4.6 2.1 4.4 2.5 4.2 3.1 3.7 3.3 3.3 3.5 2.8 3.8 2.7 4.4 2.3 4.6 1.7 4.7 1.3 4.9 .7 4.9z"/>
  <path class="ink" d="M107.6 84.6l-.6 4.7-.9 4.9-1.4 4.9-2.1 4.6-2.6 4.3-3.2 3.8-3.5 3.5-4.2 2.8-4.5 2.1-4.8 1.5-4.8 1-5 .3-5.1-.5-4.9-.9-4.5-1.4-4.3-2.1-4.2-2.8-3.8-3.4-3.4-3.8-2.8-4.2-2.3-4.5-1.4-4.6-.8-4.7-.4-5 .3-5 .9-5 1.5-4.7 2.2-4.5 2.7-4.2 3.2-3.8 3.7-3.3 4.2-2.7 4.6-2 4.9-1.5 4.9-.9 4.7-.6 4.8 .1 4.8 1 4.8 1.7 4.6 2.2 4.1 2.9 3.8 3.2 3.2 3.7 2.7 4.1 2.2 4.4 1.6 4.7 .9 4.9z"/>
  <path class="ink" d="M69.9 46.9l-.1 5 .1 5.1 .1 5.2 .2 5.2 0 5.1-.2 4.9-.1 5 0 5-.1 5 .1 5.2 .2 5.2 0 5.1-.1 5 0 5 0 5.1M32.1 85.1l5.1 0 5 0 5.1 0 5-.1 4.9-.1 5-.1 5.1 .1 5.2 .1 5.2 .1 5.2 .1 5 0 5-.1 4.8-.2 4.9-.3 5 0M42.8 57.8l3.6 3.6 3.7 3.7 3.6 3.6 3.6 3.6 3.7 3.7 3.5 3.5 3.6 3.6 3.6 3.6 3.6 3.6 3.6 3.6 3.6 3.6 3.7 3.7 3.7 3.7 3.5 3.5 3.6 3.6M96.9 57.9l-3.7 3.5-3.6 3.6-3.3 3.9-3.5 3.7-3.5 3.7-3.8 3.4-3.7 3.5-3.7 3.5-3.8 3.4-3.7 3.5-3.6 3.6-3.4 3.8-3.4 3.8-3.6 3.6-3.5 3.7"/>
  <circle class="fy" cx="70" cy="85" r="11"/>
  <path class="ink" d="M81.2 85.2l-.8 3.6-2 3.2-3 2.4-3.6 1.3-3.9-.1-3.7-1.4-3-2.5-1.8-3.2-.6-3.7 .8-3.6 2-3.3 2.9-2.4 3.7-1.2 3.9 0 3.6 1.4 3 2.5 1.9 3.3z"/>
  <path class="ink thin" d="M70 22l2.5 4.5 2.5 4.5-4.9 .1-5 0 2.4-4.6zM70.1 148.1l2.3-4.7 2.3-4.7-4.9 .1-4.8 .2 2.5 4.5zM7.1 85.1l4.6 2.6 4.6 2.6 0-5-.1-5.1-4.5 2.5zM132.8 84.8l-4.5 2.5-4.5 2.5 .1-4.9 .1-4.9 4.4 2.4z"/>
  <path class="ink thin" d="M18 28l3.9 2.9 4.1 3.1M121.8 27.8l-4.1 2.9-3.9 3.1M17.8 141.8l4-3 4.1-2.9M122 142l-3.8-2.8-3.9-2.9"/>
</g>
<g id="m-ace">
  <circle class="fv" cx="76" cy="90" r="44"/>
  <path class="fy" d="M70 26 L82 68 L124 80 L82 92 L70 134 L58 92 L16 80 L58 68 Z" transform="translate(5 5)"/>
  <path class="ink" d="M70 26l1.4 4.8 1.4 4.6 1.2 4.6 1.1 4.5 1.2 4.5 1.3 4.6 1.5 4.8 1.6 4.9 1.5 4.9 4.5 1.2 4.5 1.1 4.6 1.3 4.7 1.3 4.6 1.4 4.7 1.3 4.7 1.4 4.9 1.5 4.6 1.3-4.6 1.4-4.9 1.1-4.8 1.2-4.8 1.2-4.6 1.4-4.4 1.6-4.5 1.5-4.7 1.3-4.7 1.3-1.4 4.6-1.2 4.8-1.2 4.8-1.4 4.6-1.4 4.6-1.4 4.6-1.3 4.7-1.5 4.5-1.4 4.6-1.2-4.5-1.3-4.7-1.5-4.8-1.3-4.7-1.3-4.6-1.3-4.6-1.5-4.8-1.5-4.8-1.3-4.7-4.5-1.1-4.5-1.2-4.6-1.3-4.6-1.2-4.6-1.3-4.7-1.4-4.7-1.3-4.6-1.3-4.6-1.3 4.6-1.4 4.6-1.4 4.6-1.4 4.6-1.4 4.7-1.3 4.7-1.3 4.6-1.4 4.6-1.4 4.7-1.3 1.4-4.6 1.4-4.6 1.3-4.7 1.4-4.6 1.5-4.5 1.4-4.6 1.3-4.7 1.2-4.8z"/>
  <path class="ink thin" d="M70.2 6.2l0 5 0 5M70 146l.1 4.8 0 4.6 0 4.7M34.2 44.2l3.9 3.9 3.7 3.7M106.1 44.1l-4 4-4 4M34.4 118.4l3.9-4.1 3.7-4.3M106 118l-4.1-4.1-4-4"/>
  <path class="ink thin" d="M79.3 80.3l-.7 3-1.6 2.6-2.5 1.9-3 1-3.2-.1-3-1.1-2.4-2-1.5-2.6-.4-3 .5-3.1 1.7-2.6 2.4-2 3-1 3.2 .1 2.9 1.1 2.5 2 1.5 2.7z"/>
</g>
<g id="m-back">
  <circle class="fv" cx="70" cy="85" r="50"/>
  <path class="fy" d="M14 85 Q70 30 126 85 Q70 140 14 85 Z" transform="translate(4 4)"/>
  <path class="ink" d="M14.3 85.3l2.9-2.9 2.8-2.7 2.9-2.6 3-2.4 2.9-2.2 2.9-2.2 2.9-1.9 2.9-1.8 2.9-1.6 2.9-1.5 3-1.3 3-1.1 3-.9 2.9-.8 3-.7 3-.5 2.9-.4 2.9-.2 2.9-.2 2.8 0 2.9 .1 3 .4 3 .6 2.9 .7 3 .8 2.9 1 2.9 1.1 3 1.3 2.9 1.5 3 1.6 2.9 1.7 3 1.9 2.9 2.1 3 2.3 3.1 2.5 3.1 2.6 2.9 2.6 2.8 2.7-3 2.8-3 2.6-3.1 2.4-3 2.2-3.1 2.1-2.9 2.1-2.8 2-2.8 1.9-2.9 1.7-2.8 1.6-2.9 1.4-2.8 1.2-2.9 1.1-2.9 .8-3 .7-3 .5-3 .3-3 .2-3 0-3-.2-3-.3-3-.3-2.9-.5-2.9-.6-2.9-.8-2.9-1-3-1.2-2.9-1.3-3-1.5-3-1.6-3.1-1.9-2.9-1.8-2.9-2-2.8-2.1-2.9-2.3-2.8-2.4-2.9-2.6-2.9-2.8z"/>
  <path class="ink" d="M90.2 85.2l-.8 4.8-1.9 4.6-3 4-3.7 3.4-4.5 2.1-4.9 1-5.1-.4-5-1.7-4.4-2.9-3.4-3.6-2.3-4.3-1.1-4.7 .1-4.9 1.2-4.9 2.3-4.5 3.5-3.7 4.3-2.6 4.9-1.4 4.9-.4 5 1 4.6 2.2 3.8 3.2 2.9 3.9 1.9 4.7z"/><circle cx="70" cy="85" r="8" fill="#f3efe6"/>
  <path class="ink thin" d="M70.2 16.2l-.1 4.4-.1 4.4 .1 4.6 .1 4.6M69.8 135.8l.1 4.6 .1 4.6 .1 4.6 0 4.5M24.1 40.1l4.1 4.1 4.1 4.1 3.8 3.8M115.7 39.7l-3.8 4.2-3.8 4.2-4 4M23.8 129.8l4-4 4.4-3.6 4.2-3.8M116.3 130.3l-4.1-4.1-4.1-4.1-4.1-4.1"/>
</g>
</defs>`;
const MOTIFS_HTML = { __html: MOTIFS };
