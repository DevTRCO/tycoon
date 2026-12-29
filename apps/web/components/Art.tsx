import { ART_AVAILABLE } from './art-manifest';
import { ART_SLOTS, type ArtSlot } from './art-slots';

/** Address of a slot's artwork, or null while it has not been delivered. */
export const artUrl = (slot: string): string | null => (ART_AVAILABLE.includes(slot) ? `/art/${slot}.webp` : null);

/** `url(...)` of an equipped item for a CSS variable, falling back to the default item; 'none' when neither exists. */
function cssArt(id: string | undefined, fallback: ArtSlot): string {
  const url = (id && id in ART_SLOTS ? artUrl(id) : null) ?? artUrl(fallback);
  return url ? `url(${url})` : 'none';
}
/** The card back a player has equipped, as a CSS image (bots and old tickets have no look: the default back). */
export const backImage = (look: { cardBack: string } | null | undefined): string => cssArt(look?.cardBack, 'deck-back-1');
/** The table felt a player has equipped, as a CSS image. */
export const feltImage = (look: { table: string } | null | undefined): string => cssArt(look?.table, 'table-1');

interface Props {
  slot: ArtSlot;
  /** Overrides the intended content named on the placeholder. */
  label?: string;
  /** Overrides the aspect ratio of the slot spec, e.g. "16/9". */
  ratio?: string;
  /** scene: full-bleed background. tile: illustration in a banner or grid. mini: avatar or badge sized. */
  size?: 'scene' | 'tile' | 'mini';
  /** Take the size of the parent instead of the slot's aspect ratio. */
  fill?: boolean;
  /** Large letter shown on a mini placeholder, e.g. the initial of a name. */
  glyph?: string;
  className?: string;
}

/**
 * An illustration slot. Shows `/art/<slot>.webp` once the slot is listed in art-manifest.ts,
 * until then a print-proof style placeholder that names the slot and the size the artwork needs.
 */
export function Art({ slot, label, ratio, size = 'tile', fill, glyph, className }: Props) {
  const spec = ART_SLOTS[slot];
  const style = fill ? undefined : { aspectRatio: ratio ?? `${spec.w} / ${spec.h}` };
  const cls = `pic p-${size}${fill ? ' fill' : ''}${className ? ` ${className}` : ''}`;
  if (ART_AVAILABLE.includes(slot)) {
    return (
      <span className={`${cls} has`} style={style}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/art/${slot}.webp`} alt="" decoding="async" loading={size === 'scene' ? 'eager' : 'lazy'} />
      </span>
    );
  }
  return (
    <span className={`${cls} ph`} style={style} data-slot={slot} aria-hidden>
      <i className="art-marks" />
      {size === 'scene' && <i className="art-target" />}
      {glyph && <b className="art-glyph">{glyph}</b>}
      {size !== 'mini' && (
        <span className="art-cap">
          <b>{slot}</b>
          <span>
            {spec.w}×{spec.h}
          </span>
          <span className="art-what">{label ?? spec.content}</span>
        </span>
      )}
    </span>
  );
}
