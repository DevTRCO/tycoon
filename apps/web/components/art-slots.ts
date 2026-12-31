/** Every illustration slot of the app with the spec the artwork is generated to. Mirrors public/art/README.md. */
export interface ArtSpec {
  w: number;
  h: number;
  /** What the picture should show. */
  content: string;
  /** Needs a transparent background. */
  alpha: boolean;
}

const scene = (content: string): ArtSpec => ({ w: 1920, h: 1080, content, alpha: false });
const tile = (content: string): ArtSpec => ({ w: 640, h: 480, content, alpha: false });
/** Cutscene art on the red or ink plane: transparent, so the plane and its halftone show through. */
const cut = (content: string): ArtSpec => ({ w: 1920, h: 1080, content, alpha: true });
const square = (content: string, alpha = false): ArtSpec => ({ w: 512, h: 512, content, alpha });
const cardArt = (content: string): ArtSpec => ({ w: 504, h: 804, content, alpha: false });

export const ART_SLOTS = {
  'hero-start': scene('Scene: card table in a back room'),
  'hero-ranked': scene('Scene: tournament hall, table in a spotlight'),
  'hero-solo': scene('Scene: single table, lantern, night'),
  'hero-friends': scene('Scene: kitchen table, four chairs'),
  'banner-ranked': tile('Crown in a laurel wreath'),
  'banner-solo': tile('Lantern over an empty chair'),
  'banner-friends': tile('Two crossed keys'),
  'level-easy': tile('Bot round, relaxed'),
  'level-normal': tile('Bot round, focused'),
  'level-hard': tile('Bot round, merciless'),
  'rank-1': square('Emblem Dishwasher', true),
  'rank-2': square('Emblem Merchant', true),
  'rank-3': square('Emblem Banker', true),
  'rank-4': square('Emblem Magnate', true),
  'rank-5': square('Emblem Tycoon', true),
  'avatar-default': square('Character Tavin'),
  'bot-mika': square('Portrait of bot Mika'),
  'bot-juno': square('Portrait of bot Juno'),
  'bot-raban': square('Portrait of bot Raban'),
  'card-wheel': { w: 420, h: 510, content: 'Card motif: The Wheel', alpha: true },
  'deck-back-1': cardArt('Card back: Eye'),
  'deck-back-2': cardArt('Card back: Lozenge'),
  'deck-back-3': cardArt('Card back: Laurel'),
  'deck-back-4': cardArt('Card back: Midnight'),
  'deck-face-1': { w: 1200, h: 800, content: 'Faces: Tarot Black and Red, fan', alpha: false },
  'deck-face-2': { w: 1200, h: 800, content: 'Faces: Woodcut, fan', alpha: false },
  'avatar-1': square('Character Emrik'),
  'avatar-2': square('Character Sarelle'),
  'avatar-3': square('Character Brask'),
  'avatar-4': square('Character Odalie'),
  'avatar-5': square('Character Fenno'),
  'avatar-6': square('Character Ardwin'),
  'table-1': { w: 1600, h: 900, content: 'Table felt: Ink', alpha: false },
  'table-2': { w: 1600, h: 900, content: 'Table felt: Red Cloth', alpha: false },
  'table-3': { w: 1600, h: 900, content: 'Table felt: Paper', alpha: false },
  // Cutscenes: shown inside a slanted window of the staged moments at the table.
  'cut-match-start': scene('Cut: four chairs pulled up to the table'),
  'cut-round-start': scene('Cut: fresh deck fanned on the felt'),
  'cut-revolution': cut('Cut: the table flips, cards in the air'),
  'cut-counter': cut('Cut: the table lands back on its feet'),
  'cut-eight-stop': cut('Cut: open hand stops a card'),
  'cut-wheel': cut('Cut: wheel of fortune, spinning'),
  'cut-last-card': { w: 1920, h: 480, content: 'Cut: one card held close', alpha: true },
  'cut-finish': cut('Cut: empty hands, stamp and ink pad'),
  'cut-bankrupt': cut('Cut: toppled crown, scattered chips'),
  'cut-round-end': scene('Cut: ladder with four rungs'),
  'cut-rank-up': cut('Cut: rays behind the emblem'),
  'cut-rank-down': cut('Cut: cracked plate behind the emblem'),
  'cut-victory': scene('Cut: crown raised over the table'),
  'cut-defeat': scene('Cut: empty chair, lights out'),
  'cut-match-over': scene('Cut: cards gathered into a deck'),
} as const satisfies Record<string, ArtSpec>;

export type ArtSlot = keyof typeof ART_SLOTS;
