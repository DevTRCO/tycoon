import type { ReactNode } from 'react';
import { tierFor, type Tier } from '@tycoon/protocol';
import { Art } from './Art';
import { ART_AVAILABLE } from './art-manifest';
import { ART_SLOTS, type ArtSlot } from './art-slots';
import { en, tierName } from './strings';

const TIER_IDS = ['dishwasher', 'merchant', 'banker', 'magnate', 'tycoon'];
const FRAMES = [
  'M32 5a27 27 0 1 0 0 54a27 27 0 1 0 0-54Z',
  'M32 4 60 32 32 60 4 32Z',
  'M32 4 56 18V46L32 60 8 46V18Z',
  'M8 8H56V36L32 60 8 36Z',
  'M8 15 20 23 32 5 44 23 56 15V38L32 60 8 38Z',
];

/** 0-based position of a tier among the five ranks. */
export function tierIndex(tier: Tier): number {
  return Math.max(0, TIER_IDS.indexOf(tier.id));
}

/** Rank emblem: the artwork of slot `rank-N`, until it exists the tier initial in a frame that gains corners per rank. */
export function RankBadge({ rating, className }: { rating: number; className?: string }) {
  const tier = tierFor(rating);
  const index = tierIndex(tier);
  const slot = `rank-${index + 1}` as ArtSlot;
  return (
    <span className={`f-badge t${index + 1}${className ? ` ${className}` : ''}`} role="img" aria-label={en.rankLabel(tierName(tier))}>
      {ART_AVAILABLE.includes(slot) ? (
        <Art slot={slot} size="mini" fill />
      ) : (
        <svg viewBox="0 0 68 68" aria-hidden>
          <path className="sh" d={FRAMES[index]} transform="translate(5 5)" />
          <path className="fr" d={FRAMES[index]} />
          <path className="in" d={FRAMES[index]} transform="translate(32 32) scale(.78) translate(-32 -32)" />
          <text x="32" y={index === 3 ? 39 : index === 4 ? 46 : 42} textAnchor="middle">
            {tierName(tier)[0]}
          </text>
        </svg>
      )}
    </span>
  );
}

/** Star row of a rank, drawn with our lozenge mark. */
export function Stars({ rating, className }: { rating: number; className?: string }) {
  const tier = tierFor(rating);
  return (
    <span className={`f-stars${className ? ` ${className}` : ''}`} role="img" aria-label={en.starsLabel(tier.stars, tier.maxStars)}>
      {Array.from({ length: tier.maxStars }, (_, i) => (
        <i key={i} className={i < tier.stars ? 'on' : ''} />
      ))}
    </span>
  );
}

const BOT_SLOTS: Record<string, ArtSlot> = { Mika: 'bot-mika', Juno: 'bot-juno', Raban: 'bot-raban' };

/** The art slot of the portrait a player has equipped; undefined for bots and looks the app has no slot for. */
export const avatarSlot = (look: { avatar: string } | null | undefined): ArtSlot | undefined =>
  look && look.avatar in ART_SLOTS ? (look.avatar as ArtSlot) : undefined;

/** Player portrait slot; the placeholder carries the initial of the name. */
export function Avatar({ name, bot, slot, className }: { name: string; bot?: boolean; slot?: ArtSlot; className?: string }) {
  const use = slot ?? (bot ? BOT_SLOTS[name] : undefined) ?? 'avatar-default';
  return (
    <span className={`f-avatar${className ? ` ${className}` : ''}`}>
      <Art slot={use} size="mini" fill glyph={Array.from(name.trim())[0]?.toUpperCase() ?? '?'} />
    </span>
  );
}

export type IconName = 'back' | 'home' | 'help' | 'board' | 'goals' | 'deck' | 'look' | 'shop' | 'rules' | 'sound' | 'mute' | 'chip' | 'lock' | 'check' | 'gift';

const ICONS: Record<IconName, ReactNode> = {
  back: <path d="M14 5 6 12l8 7M7 12h12" />,
  home: <path d="M4 11 12 4l8 7M6.5 10v9h11v-9M10.5 19v-5h3v5" />,
  help: <path d="M8.5 9a3.5 3.5 0 1 1 5.2 3c-1.2.7-1.7 1.4-1.7 2.6M12 18.4v.1" />,
  board: <path d="M4 20V11h5v9M9.5 20V5h5v15M15 20v-6h5v6M3 20h18" />,
  goals: <path d="M12 3a9 9 0 1 0 9 9M12 8a4 4 0 1 0 4 4M12 12l8-8M17 4h3v3" />,
  deck: <path d="M8 4h9a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM4.5 7v11.5a2 2 0 0 0 2 2M12.5 9l2 2.5-2 2.5-2-2.5Z" />,
  look: <path d="M5 5h14v14H5ZM5 15l4-4 4 4 2-2 4 4M14.5 9.5h.1" />,
  shop: <path d="M5 8h14l-1.2 12H6.2ZM9 8V7a3 3 0 0 1 6 0v1M12 12.5l1.6 2-1.6 2-1.6-2Z" />,
  rules: <path d="M6 4h10l3 3v13H6ZM16 4v3h3M9 11h7M9 14.5h7M9 18h4" />,
  sound: <path d="M4 9.5h3.5L12 6v12l-4.500-3.500H4ZM15.500 9q2.500 3 0 6M18 6.500q4.500 5.500 0 11" />,
  mute: <path d="M4 9.5h3.5L12 6v12l-4.500-3.500H4ZM16 9.500l4.500 5M20.500 9.500l-4.500 5" />,
  chip: <path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18ZM12 8.500l2.600 3.500-2.600 3.500-2.600-3.500ZM12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21" />,
  lock: <path d="M6.500 11h11v9h-11ZM9 11V8a3 3 0 0 1 6 0v3" />,
  check: <path d="M5 12.500l4.500 4.500L19 7.500" />,
  gift: <path d="M4.5 11h15v9h-15ZM3.5 7.5h17V11h-17ZM12 7.5V20M12 7.5C10 3.500 6.500 4.500 7.500 6.500 8 7.500 10 7.500 12 7.500ZM12 7.500c2-4 5.500-3 4.500-1-.5 1-2.500 1-4.500 1Z" />,
};

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg className="f-icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      {ICONS[name]}
    </svg>
  );
}
