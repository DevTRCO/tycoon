import type { CSSProperties } from 'react';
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
  onClick?: () => void;
  tilt?: number;
  /** Cannot be part of any play right now. */
  dim?: boolean;
  /** Same rank as the current selection. */
  mate?: boolean;
  /** Cannot be chosen right now (the Wheel during the exchange). */
  locked?: boolean;
}

export function CardView({ card, scale, selected, onClick, tilt, dim, mate, locked }: Props) {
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
  return onClick ? (
    <button type="button" className={className} style={style} onClick={onClick} aria-label={label} title={face?.name} aria-pressed={!!selected} data-card={card.id}>
      {body}
    </button>
  ) : (
    <div className={className} style={style} aria-label={locked ? `${label}. ${en.wheelLocked}` : label} title={locked ? en.wheelLocked : face?.name} data-card={card.id}>
      {body}
    </div>
  );
}

export function CardBack({ scale }: { scale?: number }) {
  return (
    <div className="card-wrap" style={scale !== undefined ? ({ '--s': scale } as CSSProperties) : undefined}>
      <div className="card back">
        <div className="frame" />
        <svg className="art" viewBox="0 0 140 170" aria-hidden>
          <use href="#m-back" />
        </svg>
      </div>
    </div>
  );
}

/** Shared SVG definitions; render once per page. */
export function CardMotifs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden dangerouslySetInnerHTML={{ __html: MOTIFS }} />
  );
}

const MOTIFS = `
<filter id="wobble"><feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="3.2"/></filter>
<defs>
<g id="m-fool">
  <circle class="fy" cx="76" cy="62" r="46"/>
  <path class="fv" d="M30 104 L22 38 L52 70 L70 20 L88 70 L122 40 L112 106 Z" transform="translate(5 4)"/>
  <path class="ink" d="M30 104 L22 38 L52 70 L70 20 L88 70 L122 40 L112 106 Q70 92 30 104 Z"/>
  <circle class="ink" cx="22" cy="33" r="6"/><circle class="ink" cx="70" cy="14" r="6"/><circle class="ink" cx="122" cy="35" r="6"/>
  <path class="ink" d="M34 118 Q70 104 108 118 M40 132 Q70 120 102 132"/>
  <path class="ink thin" d="M52 84 q6 -8 12 0 M78 84 q6 -8 12 0 M56 98 q14 10 28 0"/>
  <path class="ink thin" d="M10 150 l8 -8 M124 152 l8 -10 M6 76 l8 2 M128 80 l8 -2"/>
</g>
<g id="m-king">
  <rect class="fv" x="34" y="20" width="84" height="120" rx="42"/>
  <path class="fy" d="M26 96 L20 50 L46 74 L70 36 L94 74 L120 50 L114 96 Z" transform="translate(5 5)"/>
  <path class="ink" d="M26 96 L20 50 L46 74 L70 36 L94 74 L120 50 L114 96 Z M26 96 L26 112 L114 112 L114 96"/>
  <circle class="ink" cx="70" cy="28" r="6"/><circle class="ink" cx="18" cy="44" r="5"/><circle class="ink" cx="122" cy="44" r="5"/>
  <path class="ink thin" d="M40 104 h8 M56 104 h8 M72 104 h8 M88 104 h8"/>
  <path class="ink" d="M70 122 V160 M58 134 H82"/>
  <path class="ink thin" d="M14 132 l10 4 M126 132 l-10 4 M30 12 l4 8 M110 12 l-4 8"/>
</g>
<g id="m-queen">
  <circle class="fy" cx="64" cy="58" r="44"/>
  <path class="fv" d="M40 44 Q70 104 100 44 Z" transform="translate(6 5)"/>
  <path class="ink" d="M36 42 H104 Q100 96 70 98 Q40 96 36 42 Z M70 98 V134 M46 140 Q70 126 94 140 Z"/>
  <path class="ink thin" d="M48 56 q22 16 44 0"/>
  <path class="ink" d="M70 30 q-14 -22 0 -24 q14 2 0 24 M70 30 q-22 -6 -20 -18 M70 30 q22 -6 20 -18"/>
  <path class="ink thin" d="M16 96 q8 -10 0 -20 q-8 10 0 20 M124 108 q8 -10 0 -20 q-8 10 0 20 M20 150 h10 M112 152 h10"/>
</g>
<g id="m-jack">
  <path class="fy" d="M20 150 L70 10 L120 150 Z"/>
  <path class="fv" d="M64 22 h12 l4 86 h-20 z" transform="translate(5 4)"/>
  <path class="ink" d="M70 8 L80 30 L78 108 H62 L60 30 Z M44 108 H96 M70 108 V142"/>
  <circle class="ink" cx="70" cy="150" r="8"/>
  <path class="ink thin" d="M70 34 V98"/>
  <path class="ink" d="M24 40 q10 -12 20 0 q10 12 20 0" transform="translate(-10 4)"/>
  <path class="ink thin" d="M104 30 l4 10 l10 4 l-10 4 l-4 10 l-4 -10 l-10 -4 l10 -4 z M22 110 l3 7 l7 3 l-7 3 l-3 7 l-3 -7 l-7 -3 l7 -3 z"/>
</g>
<g id="m-wheel">
  <circle class="fv" cx="76" cy="90" r="50"/>
  <circle class="ink" cx="70" cy="85" r="50"/>
  <circle class="ink" cx="70" cy="85" r="38"/>
  <path class="ink" d="M70 47 V123 M32 85 H108 M43 58 L97 112 M97 58 L43 112"/>
  <circle class="fy" cx="70" cy="85" r="11"/>
  <circle class="ink" cx="70" cy="85" r="11"/>
  <path class="ink thin" d="M70 22 l5 9 h-10 z M70 148 l5 -9 h-10 z M7 85 l9 5 v-10 z M133 85 l-9 5 v-10 z"/>
  <path class="ink thin" d="M18 28 l8 6 M122 28 l-8 6 M18 142 l8 -6 M122 142 l-8 -6"/>
</g>
<g id="m-ace">
  <circle class="fv" cx="76" cy="90" r="44"/>
  <path class="fy" d="M70 26 L82 68 L124 80 L82 92 L70 134 L58 92 L16 80 L58 68 Z" transform="translate(5 5)"/>
  <path class="ink" d="M70 26 L82 68 L124 80 L82 92 L70 134 L58 92 L16 80 L58 68 Z"/>
  <path class="ink thin" d="M70 6 V16 M70 146 V160 M34 44 l8 8 M106 44 l-8 8 M34 118 l8 -8 M106 118 l-8 -8"/>
  <circle class="ink thin" cx="70" cy="80" r="9"/>
</g>
<g id="m-back">
  <circle class="fv" cx="70" cy="85" r="50"/>
  <path class="fy" d="M14 85 Q70 30 126 85 Q70 140 14 85 Z" transform="translate(4 4)"/>
  <path class="ink" d="M14 85 Q70 30 126 85 Q70 140 14 85 Z"/>
  <circle class="ink" cx="70" cy="85" r="20"/><circle cx="70" cy="85" r="8" fill="#f3efe6"/>
  <path class="ink thin" d="M70 16 V34 M70 136 V154 M24 40 l12 12 M116 40 l-12 12 M24 130 l12 -12 M116 130 l-12 -12"/>
</g>
</defs>`;
