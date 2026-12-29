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
const square = (content: string, alpha = false): ArtSpec => ({ w: 512, h: 512, content, alpha });
const cardArt = (content: string): ArtSpec => ({ w: 504, h: 804, content, alpha: false });

export const ART_SLOTS = {
  'hero-start': scene('Szene: Kartentisch im Hinterzimmer'),
  'hero-ranked': scene('Szene: Turniersaal, Tisch im Scheinwerfer'),
  'hero-solo': scene('Szene: Einzelner Tisch, Laterne, Nacht'),
  'hero-friends': scene('Szene: Küchentisch, vier Stühle'),
  'banner-ranked': tile('Krone im Lorbeer'),
  'banner-solo': tile('Laterne über leerem Stuhl'),
  'banner-friends': tile('Zwei Schlüssel, gekreuzt'),
  'level-easy': tile('Bot-Runde, entspannt'),
  'level-normal': tile('Bot-Runde, konzentriert'),
  'level-hard': tile('Bot-Runde, gnadenlos'),
  'rank-1': square('Emblem Tellerwäscher', true),
  'rank-2': square('Emblem Händler', true),
  'rank-3': square('Emblem Bankier', true),
  'rank-4': square('Emblem Magnat', true),
  'rank-5': square('Emblem Tycoon', true),
  'avatar-default': square('Standard-Porträt'),
  'bot-mika': square('Porträt Bot Mika'),
  'bot-juno': square('Porträt Bot Juno'),
  'bot-raban': square('Porträt Bot Raban'),
  'card-wheel': { w: 420, h: 510, content: 'Card motif: The Wheel', alpha: true },
  'deck-back-1': cardArt('Kartenrücken: Auge'),
  'deck-back-2': cardArt('Kartenrücken: Raute'),
  'deck-back-3': cardArt('Kartenrücken: Lorbeer'),
  'deck-back-4': cardArt('Kartenrücken: Mitternacht'),
  'deck-face-1': { w: 1200, h: 800, content: 'Blatt: Tarot Schwarz-Rot, Fächer', alpha: false },
  'deck-face-2': { w: 1200, h: 800, content: 'Blatt: Holzschnitt, Fächer', alpha: false },
  'avatar-1': square('Porträt 1'),
  'avatar-2': square('Porträt 2'),
  'avatar-3': square('Porträt 3'),
  'avatar-4': square('Porträt 4'),
  'avatar-5': square('Porträt 5'),
  'avatar-6': square('Porträt 6'),
  'table-1': { w: 1600, h: 900, content: 'Tischfilz: Tinte', alpha: false },
  'table-2': { w: 1600, h: 900, content: 'Tischfilz: Rotes Tuch', alpha: false },
  'table-3': { w: 1600, h: 900, content: 'Tischfilz: Papier', alpha: false },
} as const satisfies Record<string, ArtSpec>;

export type ArtSlot = keyof typeof ART_SLOTS;
