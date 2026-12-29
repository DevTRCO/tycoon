/**
 * Sample content for the screens whose backend comes in the next phase (Ziele, Deck, Look, Tausch).
 * The screens in Meta.tsx only take these shapes as props; wiring real data means replacing this file's
 * exports with API results.
 */
import type { ArtSlot } from './art-slots';

export interface Goal {
  id: string;
  title: string;
  progress: number;
  target: number;
  /** Chip reward. */
  reward: number;
  claimed?: boolean;
}

export interface SeasonStep {
  level: number;
  /** Short name of the reward. */
  reward: string;
  kind: 'chips' | 'cosmetic';
  reached: boolean;
}

export interface Season {
  name: string;
  endsIn: string;
  level: number;
  progress: number;
  target: number;
  steps: SeasonStep[];
}

export type ItemState = 'equipped' | 'owned' | 'locked';

export interface CosmeticItem {
  id: string;
  name: string;
  art: ArtSlot;
  state: ItemState;
  /** How a locked item is unlocked. */
  hint?: string;
}

export interface CosmeticGroup {
  id: string;
  title: string;
  note: string;
  /** Shape of the tiles. */
  shape: 'card' | 'wide' | 'square';
  items: CosmeticItem[];
}

export interface ShopItem {
  id: string;
  name: string;
  category: string;
  art: ArtSlot;
  shape: 'card' | 'wide' | 'square';
  price: number;
  state: 'buy' | 'owned' | 'equipped';
}

export const SAMPLE_DAILY_GOALS: Goal[] = [
  { id: 'd1', title: 'Spiele 3 Matches', progress: 2, target: 3, reward: 300 },
  { id: 'd2', title: 'Beende eine Runde als Tycoon', progress: 1, target: 1, reward: 500, claimed: true },
  { id: 'd3', title: 'Lege 5 Paare', progress: 3, target: 5, reward: 200 },
];

export const SAMPLE_WEEKLY_GOALS: Goal[] = [
  { id: 'w1', title: 'Gewinne 5 Ranglisten-Matches', progress: 2, target: 5, reward: 2_500 },
  { id: 'w2', title: 'Löse 2 Revolutionen aus', progress: 1, target: 2, reward: 1_500 },
  { id: 'w3', title: 'Stoppe 10 Stiche mit einer 8', progress: 6, target: 10, reward: 1_000 },
  { id: 'w4', title: 'Spiele mit Freunden in einem Raum', progress: 0, target: 1, reward: 800 },
];

export const SAMPLE_SEASON: Season = {
  name: 'Saison 1 · Hinterzimmer',
  endsIn: 'noch 23 Tage',
  level: 3,
  progress: 140,
  target: 400,
  steps: [
    { level: 1, reward: '500 Chips', kind: 'chips', reached: true },
    { level: 2, reward: 'Rücken „Raute“', kind: 'cosmetic', reached: true },
    { level: 3, reward: '1.000 Chips', kind: 'chips', reached: true },
    { level: 4, reward: 'Porträt 4', kind: 'cosmetic', reached: false },
    { level: 5, reward: '2.500 Chips', kind: 'chips', reached: false },
    { level: 6, reward: 'Filz „Rotes Tuch“', kind: 'cosmetic', reached: false },
    { level: 7, reward: '5.000 Chips', kind: 'chips', reached: false },
    { level: 8, reward: 'Blatt „Holzschnitt“', kind: 'cosmetic', reached: false },
  ],
};

export const SAMPLE_DECK: CosmeticGroup[] = [
  {
    id: 'back',
    title: 'Kartenrücken',
    note: 'So sehen die anderen deine Karten.',
    shape: 'card',
    items: [
      { id: 'back-1', name: 'Auge', art: 'deck-back-1', state: 'equipped' },
      { id: 'back-2', name: 'Raute', art: 'deck-back-2', state: 'owned' },
      { id: 'back-3', name: 'Lorbeer', art: 'deck-back-3', state: 'locked', hint: 'Im Tausch' },
      { id: 'back-4', name: 'Mitternacht', art: 'deck-back-4', state: 'locked', hint: 'Rang Bankier' },
    ],
  },
  {
    id: 'face',
    title: 'Blatt',
    note: 'Die Vorderseiten deiner Karten.',
    shape: 'wide',
    items: [
      { id: 'face-1', name: 'Tarot Schwarz-Rot', art: 'deck-face-1', state: 'equipped' },
      { id: 'face-2', name: 'Holzschnitt', art: 'deck-face-2', state: 'locked', hint: 'Saison Stufe 8' },
    ],
  },
];

export const SAMPLE_LOOK: CosmeticGroup[] = [
  {
    id: 'avatar',
    title: 'Porträt',
    note: 'Dein Gesicht am Tisch und in der Rangliste.',
    shape: 'square',
    items: [
      { id: 'avatar-1', name: 'Porträt 1', art: 'avatar-1', state: 'equipped' },
      { id: 'avatar-2', name: 'Porträt 2', art: 'avatar-2', state: 'owned' },
      { id: 'avatar-3', name: 'Porträt 3', art: 'avatar-3', state: 'owned' },
      { id: 'avatar-4', name: 'Porträt 4', art: 'avatar-4', state: 'locked', hint: 'Saison Stufe 4' },
      { id: 'avatar-5', name: 'Porträt 5', art: 'avatar-5', state: 'locked', hint: 'Im Tausch' },
      { id: 'avatar-6', name: 'Porträt 6', art: 'avatar-6', state: 'locked', hint: 'Rang Magnat' },
    ],
  },
  {
    id: 'table',
    title: 'Tischfilz',
    note: 'Der Untergrund, auf dem du spielst.',
    shape: 'wide',
    items: [
      { id: 'table-1', name: 'Tinte', art: 'table-1', state: 'equipped' },
      { id: 'table-2', name: 'Rotes Tuch', art: 'table-2', state: 'locked', hint: 'Saison Stufe 6' },
      { id: 'table-3', name: 'Papier', art: 'table-3', state: 'locked', hint: 'Im Tausch' },
    ],
  },
];

export const SAMPLE_SHOP: ShopItem[] = [
  { id: 's1', name: 'Rücken „Lorbeer“', category: 'Kartenrücken', art: 'deck-back-3', shape: 'card', price: 12_000, state: 'buy' },
  { id: 's2', name: 'Rücken „Raute“', category: 'Kartenrücken', art: 'deck-back-2', shape: 'card', price: 6_000, state: 'owned' },
  { id: 's3', name: 'Rücken „Auge“', category: 'Kartenrücken', art: 'deck-back-1', shape: 'card', price: 0, state: 'equipped' },
  { id: 's4', name: 'Porträt 5', category: 'Porträt', art: 'avatar-5', shape: 'square', price: 8_000, state: 'buy' },
  { id: 's5', name: 'Porträt 2', category: 'Porträt', art: 'avatar-2', shape: 'square', price: 4_000, state: 'owned' },
  { id: 's6', name: 'Filz „Papier“', category: 'Tischfilz', art: 'table-3', shape: 'wide', price: 20_000, state: 'buy' },
  { id: 's7', name: 'Filz „Rotes Tuch“', category: 'Tischfilz', art: 'table-2', shape: 'wide', price: 45_000, state: 'buy' },
  { id: 's8', name: 'Blatt „Holzschnitt“', category: 'Blatt', art: 'deck-face-2', shape: 'wide', price: 60_000, state: 'buy' },
];
