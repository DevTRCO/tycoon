'use client';

import { useEffect, type CSSProperties } from 'react';
import type { PlayerId, Title } from '@tycoon/engine';
import { tierFor } from '@tycoon/protocol';
import { Art } from './Art';
import type { ArtSlot } from './art-slots';
import { avatarSlot, RankBadge } from './parts';
import type { Sfx } from './sound';
import { en, tierName } from './strings';
import type { TableState } from './useTable';

/**
 * Staged moments at the table. The stage (useStage) decides when a scene plays and for how long;
 * this file only knows what a scene shows. Every scene is derived from state the table already has.
 */
export type CutName =
  | 'match-start'
  | 'round-start'
  | 'revolution'
  | 'counter'
  | 'eight-stop'
  | 'wheel'
  | 'last-card'
  | 'finish'
  | 'bankrupt'
  | 'round-end'
  | 'rank-up'
  | 'rank-down'
  | 'victory'
  | 'defeat'
  | 'match-over';

export const CUT_NAMES: CutName[] = [
  'match-start',
  'round-start',
  'revolution',
  'counter',
  'eight-stop',
  'wheel',
  'last-card',
  'finish',
  'bankrupt',
  'round-end',
  'rank-up',
  'rank-down',
  'victory',
  'defeat',
  'match-over',
];

/** full: the staged scene. banner: a plate that never takes input. still: a static card for reduced motion. */
export type CutVariant = 'full' | 'banner' | 'still';

export interface CutPlayer {
  id: PlayerId;
  name: string;
  bot: boolean;
  you: boolean;
  /** Art slot of the portrait a human has equipped. */
  portrait?: ArtSlot;
  /** Small label under the name: tier, title, bot level. */
  tag?: string;
  /** Second label, e.g. the points of the round. */
  note?: string;
  /** Row this player starts in when the scene reorders the table (0-based). */
  from?: number;
}

export interface CutScene {
  name: CutName;
  title: string;
  sub?: string;
  /** Roster, title list or ranking, already in the order shown. */
  players?: CutPlayer[];
  /** The one player the scene is about. */
  who?: CutPlayer;
  place?: number;
  /** Larger staging, used when the scene is about you. */
  big?: boolean;
  rating?: { before: number; after: number };
}

export interface CutState {
  key: number;
  scene: CutScene;
  variant: CutVariant;
  ms: number;
}

/** Length of the full scene in ms. Banners are capped at BANNER_MS, the reduced-motion card shows for STILL_MS. */
export const CUT_MS: Record<CutName, number> = {
  'match-start': 1600,
  'round-start': 900,
  revolution: 900,
  counter: 900,
  'eight-stop': 500,
  wheel: 500,
  'last-card': 600,
  finish: 800,
  bankrupt: 800,
  'round-end': 1200,
  'rank-up': 1400,
  'rank-down': 1400,
  victory: 1600,
  defeat: 1600,
  'match-over': 900,
};
export const BANNER_MS = 700;
export const STILL_MS = 400;

export const CUT_SLOT: Record<CutName, ArtSlot> = {
  'match-start': 'cut-match-start',
  'round-start': 'cut-round-start',
  revolution: 'cut-revolution',
  counter: 'cut-counter',
  'eight-stop': 'cut-eight-stop',
  wheel: 'cut-wheel',
  'last-card': 'cut-last-card',
  finish: 'cut-finish',
  bankrupt: 'cut-bankrupt',
  'round-end': 'cut-round-end',
  'rank-up': 'cut-rank-up',
  'rank-down': 'cut-rank-down',
  victory: 'cut-victory',
  defeat: 'cut-defeat',
  'match-over': 'cut-match-over',
};

/** Cue played when the scene opens; null where the stage already plays one for the event itself. */
export const CUT_SFX: Record<CutName, Sfx | null> = {
  'match-start': 'intro',
  'round-start': 'whoosh',
  revolution: 'revolution',
  counter: 'revolution',
  'eight-stop': 'slash',
  wheel: 'slash',
  'last-card': 'warn',
  finish: 'stamp',
  bankrupt: 'bust',
  'round-end': 'roundEnd',
  'rank-up': 'rankUp',
  'rank-down': 'rankDown',
  victory: 'win',
  defeat: 'lose',
  'match-over': 'roundEnd',
};

type Kind = 'roster' | 'card' | 'band' | 'stamp' | 'order' | 'rank';

function kindOf(scene: CutScene): Kind {
  switch (scene.name) {
    case 'match-start':
      return 'roster';
    case 'last-card':
      return 'band';
    case 'finish':
      return scene.big ? 'stamp' : 'band';
    case 'bankrupt':
      return 'stamp';
    case 'round-end':
      return 'order';
    case 'rank-up':
    case 'rank-down':
      return 'rank';
    default:
      return 'card';
  }
}

/** A band lies across the table without covering it, so it never takes a click. */
export const cutBlocks = (cut: CutState) => cut.variant === 'full' && kindOf(cut.scene) !== 'band';

const BOT_SLOTS: Record<string, ArtSlot> = { Mika: 'bot-mika', Juno: 'bot-juno', Raban: 'bot-raban' };

function Portrait({ player, size = 'tile' }: { player: CutPlayer; size?: 'tile' | 'mini' }) {
  const slot = (player.bot ? BOT_SLOTS[player.name] : player.portrait) ?? 'avatar-default';
  return (
    <span className="cs-pic">
      <Art slot={slot} size={size} fill glyph={Array.from(player.name.trim())[0]?.toUpperCase() ?? '?'} />
    </span>
  );
}

function Stars({ rating }: { rating: { before: number; after: number } }) {
  const before = tierFor(rating.before);
  const after = tierFor(rating.after);
  const up = rating.after >= rating.before;
  // Across a tier the new row starts empty (up) or full (down) and settles on the new count.
  const was = before.id === after.id ? before.stars : up ? 0 : after.maxStars;
  return (
    <span className="cs-stars">
      {Array.from({ length: after.maxStars }, (_, i) => {
        const on = i < after.stars;
        const lit = i < was;
        const change = on === lit ? '' : on ? ' fill' : ' drain';
        return <i key={i} className={`${lit ? 'was' : ''}${change}`} style={{ '--i': i } as CSSProperties} />;
      })}
    </span>
  );
}

function Rows({ players, numbered }: { players: CutPlayer[]; numbered?: boolean }) {
  return (
    <ol className={`cs-rows${numbered ? ' numbered' : ''}`}>
      {players.map((p, i) => (
        <li
          key={p.id}
          className={p.you ? 'you' : ''}
          style={{ '--i': i, '--move': p.from === undefined ? 0 : p.from - i } as CSSProperties}
        >
          {numbered && <b className="cs-no">{i + 1}</b>}
          <span className="cs-row">
            <Portrait player={p} size="mini" />
            <span className="cs-name">{p.name}</span>
            {p.tag && <span className="cs-tag">{p.tag}</span>}
            {p.note && <span className="cs-note">{p.note}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function Cutscene({ cut, onSkip }: { cut: CutState; onSkip: () => void }) {
  const { scene, variant, ms } = cut;
  const kind = kindOf(scene);
  const blocking = cutBlocks(cut);

  // Esc, Enter and Space end the scene before the table sees the key.
  useEffect(() => {
    if (!blocking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      onSkip();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [blocking, onSkip]);

  const words = scene.title.split(' ');
  const style = { '--ms': `${ms}ms`, '--len': scene.title.length, '--word': Math.max(...words.map((w) => w.length)) } as CSSProperties;

  if (variant !== 'full') {
    return (
      <div className={`cs v-${variant} n-${scene.name}`} style={style} data-cut={scene.name} data-variant={variant} aria-hidden>
        <div className="cs-plate">
          <b>{scene.title}</b>
          {(scene.sub || scene.who) && <small>{scene.who ? `${scene.who.name}${scene.sub ? `. ${scene.sub}` : ''}` : scene.sub}</small>}
        </div>
      </div>
    );
  }

  // Where the title a player earned is stamped on, it is not repeated as the tag.
  const stamped = kind === 'stamp' && scene.place !== undefined;
  const title = (
    <div className="cs-head">
      <b className="cs-title">{scene.title}</b>
      {scene.sub && !stamped && <small className="cs-sub">{scene.sub}</small>}
    </div>
  );
  const art = (
    <div className="cs-art">
      <Art slot={CUT_SLOT[scene.name]} size="scene" fill />
    </div>
  );

  let body;
  if (kind === 'roster') {
    body = (
      <>
        {art}
        {title}
        <ol className="cs-roster">
          {scene.players?.map((p, i) => (
            <li key={p.id} className={p.you ? 'you' : ''} style={{ '--i': i } as CSSProperties}>
              <Portrait player={p} />
              <span className="cs-name">{p.name}</span>
              {p.tag && <span className="cs-tag">{p.tag}</span>}
            </li>
          ))}
        </ol>
      </>
    );
  } else if (kind === 'band') {
    body = (
      <div className="cs-band">
        <div className="cs-art">
          <Art slot={CUT_SLOT[scene.name]} size="tile" fill />
        </div>
        {scene.who && <Portrait player={scene.who} />}
        {scene.place !== undefined && <b className="cs-place">{scene.place}</b>}
        <div className="cs-head">
          <b className="cs-title">{scene.title}</b>
          {scene.who && <small className="cs-sub">{scene.who.name}</small>}
        </div>
        {scene.sub && <span className="cs-stamp">{scene.sub}</span>}
      </div>
    );
  } else if (kind === 'stamp') {
    body = (
      <>
        {art}
        {scene.who && (
          <div className="cs-who">
            <Portrait player={scene.who} />
            <span className="cs-name">{scene.who.name}</span>
          </div>
        )}
        {scene.place !== undefined && <b className="cs-place">{scene.place}</b>}
        {title}
        {scene.sub && scene.place !== undefined && <span className="cs-stamp">{scene.sub}</span>}
      </>
    );
  } else if (kind === 'order') {
    body = (
      <>
        {art}
        {title}
        {scene.players && <Rows players={scene.players} numbered />}
      </>
    );
  } else if (kind === 'rank') {
    const rating = scene.rating!;
    const swap = tierFor(rating.before).id !== tierFor(rating.after).id;
    body = (
      <>
        {art}
        <div className={`cs-emblem${swap ? ' swap' : ''}`}>
          {swap && <RankBadge rating={rating.before} className="old" />}
          <RankBadge rating={rating.after} className="new" />
        </div>
        <Stars rating={rating} />
        {title}
      </>
    );
  } else {
    body = (
      <>
        {art}
        {scene.who && (
          <div className="cs-who">
            <Portrait player={scene.who} />
            <span className="cs-name">{scene.who.name}</span>
          </div>
        )}
        {title}
        {scene.players && <Rows players={scene.players} numbered={scene.name !== 'round-start'} />}
      </>
    );
  }

  return (
    <div
      className={`cs v-full k-${kind} n-${scene.name}${scene.big ? ' big' : ''}${blocking ? '' : ' through'}`}
      style={style}
      data-cut={scene.name}
      data-variant={variant}
      onClick={blocking ? onSkip : undefined}
    >
      <div className="cs-in" aria-hidden>
        {kind !== 'band' && (
          <>
            <i className="cs-plane a" />
            <i className="cs-plane b" />
            <i className="cs-plane c" />
          </>
        )}
        {body}
      </div>
      {blocking && ms >= 900 && (
        <button type="button" className="cs-skip" tabIndex={-1} title={en.cutSkipHint}>
          {en.cutSkip}
        </button>
      )}
    </div>
  );
}

// ---------- Scene builders: table state in, scene out ----------

export const TITLE_LABEL: Record<Title, string> = {
  tycoon: en.titleTycoon,
  rich: en.titleRich,
  commoner: en.titleCommoner,
  poor: en.titlePoor,
  beggar: en.titleBeggar,
};
const TITLE_ORDER: Title[] = ['tycoon', 'rich', 'commoner', 'poor', 'beggar'];
const LEVEL_LABEL = { easy: en.levelEasy, normal: en.levelNormal, hard: en.levelHard } as const;
const MODE_LABEL = { ranked: en.modeRanked, friends: en.modeFriends, solo: en.modeSolo } as const;

/** Extra knowledge the table has about a player, e.g. your own tier. */
export type TagOf = (id: PlayerId) => string | undefined;

function playerOf(msg: TableState, id: PlayerId, tag?: string, note?: string): CutPlayer {
  const seat = msg.seats.find((s) => s.id === id);
  return { id, name: seat?.name ?? '?', bot: !!seat?.bot, you: id === msg.view.you, portrait: avatarSlot(seat?.look), tag, note };
}

/** Seats as you see them: yourself first, then clockwise. */
function seatOrder(msg: TableState): PlayerId[] {
  const ids = msg.seats.map((s) => s.id);
  const mine = Math.max(0, ids.indexOf(msg.view.you));
  return [...ids.slice(mine), ...ids.slice(0, mine)];
}

const titleOf = (msg: TableState, id: PlayerId) => msg.view.players.find((p) => p.id === id)?.title ?? null;
const modeOf = (msg: TableState) => msg.mode ?? (msg.visibility === 'public' ? 'ranked' : 'friends');

export const scenes = {
  matchStart(msg: TableState, tagOf?: TagOf): CutScene {
    const level = msg.level ? LEVEL_LABEL[msg.level] : undefined;
    return {
      name: 'match-start',
      title: en.cutRound(1),
      sub: MODE_LABEL[modeOf(msg)],
      players: seatOrder(msg).map((id) => {
        const p = playerOf(msg, id);
        p.tag = tagOf?.(id) ?? (p.bot ? (modeOf(msg) === 'solo' && level ? level : en.cutBot) : en.cutPlayer);
        return p;
      }),
    };
  },
  roundStart(msg: TableState): CutScene {
    const ids = [...seatOrder(msg)].sort((a, b) => {
      const ta = titleOf(msg, a);
      const tb = titleOf(msg, b);
      return (ta ? TITLE_ORDER.indexOf(ta) : 9) - (tb ? TITLE_ORDER.indexOf(tb) : 9);
    });
    return {
      name: 'round-start',
      title: en.cutRoundOf(msg.view.round, msg.view.rules.rounds),
      sub: en.cutDeal,
      players: ids.map((id) => {
        const title = titleOf(msg, id);
        return playerOf(msg, id, title ? TITLE_LABEL[title] : en.titleNone);
      }),
    };
  },
  revolution(active: boolean): CutScene {
    return active
      ? { name: 'revolution', title: en.beatRevolution, sub: en.beatRevolutionSub }
      : { name: 'counter', title: en.beatCounter, sub: en.beatCounterSub };
  },
  eightStop(): CutScene {
    return { name: 'eight-stop', title: en.cutEightStop, sub: en.cutEightStopSub };
  },
  wheel(): CutScene {
    return { name: 'wheel', title: en.cutWheel, sub: en.cutWheelSub };
  },
  lastCard(msg: TableState, id: PlayerId): CutScene {
    return { name: 'last-card', title: id === msg.view.you ? en.cutLastCardYou : en.cutLastCard, who: playerOf(msg, id) };
  },
  finish(msg: TableState, id: PlayerId, place: number, title: string): CutScene {
    return { name: 'finish', title: en.cutOut, sub: title, who: playerOf(msg, id), place, big: id === msg.view.you };
  },
  bankrupt(msg: TableState, id: PlayerId): CutScene {
    return { name: 'bankrupt', title: en.cutBankrupt, sub: en.cutBankruptSub, who: playerOf(msg, id), big: id === msg.view.you };
  },
  /** `before`: the order the table stood in when the round began. */
  roundEnd(msg: TableState, placement: PlayerId[], titles: Record<PlayerId, Title>, before: PlayerId[]): CutScene {
    return {
      name: 'round-end',
      title: en.cutRoundEnd(msg.view.round),
      players: placement.map((id) => {
        const p = playerOf(msg, id, titles[id] ? TITLE_LABEL[titles[id]!] : undefined);
        const from = before.indexOf(id);
        p.from = from < 0 ? undefined : from;
        return p;
      }),
    };
  },
  rank(rating: { before: number; after: number }): CutScene {
    const up = rating.after > rating.before;
    const before = tierFor(rating.before);
    const after = tierFor(rating.after);
    const tier = before.id !== after.id;
    return {
      name: up ? 'rank-up' : 'rank-down',
      title: up ? (tier ? en.cutRankUp : en.cutStarUp) : tier ? en.cutRankDown : en.cutStarDown,
      sub: tierName(after),
      rating,
    };
  },
  matchEnd(msg: TableState, standings: PlayerId[]): CutScene {
    const you = msg.view.you;
    const place = standings.indexOf(you) + 1;
    const players = standings.map((id) => playerOf(msg, id, undefined, en.points(msg.view.players.find((p) => p.id === id)?.score ?? 0)));
    if (place === 1) return { name: 'victory', title: en.cutVictory, sub: en.cutVictorySub, players, big: true };
    if (place === standings.length) return { name: 'defeat', title: en.cutDefeat, sub: en.cutDefeatSub, players };
    return { name: 'match-over', title: en.cutMatchOver, sub: place > 0 ? en.cutPlace(place) : undefined, players };
  },
};

/** Did the rank a player sees change: another tier or another star count. */
export function rankChanged(rating: { before: number; after: number }): boolean {
  const before = tierFor(rating.before);
  const after = tierFor(rating.after);
  return before.id !== after.id || before.stars !== after.stars;
}

/** A scene with made-up content, for the dev hook `__tycoonDebug.cut(name)`. */
export function sampleScene(name: CutName, msg: TableState | null, opts: { you?: boolean } = {}): CutScene {
  const fake: CutPlayer[] = [
    { id: 'a', name: 'You', bot: false, you: true },
    { id: 'b', name: 'Mika', bot: true, you: false },
    { id: 'c', name: 'Juno', bot: true, you: false },
    { id: 'd', name: 'Raban', bot: true, you: false },
  ];
  const list = msg ? seatOrder(msg).map((id) => playerOf(msg, id)) : fake;
  const me = list.find((p) => p.you) ?? list[0]!;
  const other = list.find((p) => !p.you) ?? list[0]!;
  const who = opts.you ? me : other;
  const titles: Title[] = ['tycoon', 'rich', 'poor', 'beggar'];
  const ranked = [list[2] ?? other, me, list[3] ?? other, list[1] ?? other].map((p, i) => ({ ...p, tag: TITLE_LABEL[titles[i]!], from: list.indexOf(p) }));
  const scored = ranked.map((p, i) => ({ ...p, tag: undefined, from: undefined, note: en.points([7, 5, 4, 2][i]!) }));
  switch (name) {
    case 'match-start':
      return { name, title: en.cutRound(1), sub: msg ? MODE_LABEL[modeOf(msg)] : en.modeSolo, players: list.map((p) => ({ ...p, tag: p.bot ? en.cutBot : tierName(tierFor(1000)) })) };
    case 'round-start':
      return { name, title: en.cutRoundOf(2, 3), sub: en.cutDeal, players: ranked.map((p) => ({ ...p, from: undefined })) };
    case 'revolution':
      return scenes.revolution(true);
    case 'counter':
      return scenes.revolution(false);
    case 'eight-stop':
      return scenes.eightStop();
    case 'wheel':
      return scenes.wheel();
    case 'last-card':
      return { name, title: who.you ? en.cutLastCardYou : en.cutLastCard, who };
    case 'finish':
      return { name, title: en.cutOut, sub: en.titleTycoon, who, place: 1, big: who.you };
    case 'bankrupt':
      return { name, title: en.cutBankrupt, sub: en.cutBankruptSub, who, big: who.you };
    case 'round-end':
      return { name, title: en.cutRoundEnd(2), players: ranked };
    case 'rank-up':
      return scenes.rank(opts.you ? { before: 1040, after: 1070 } : { before: 1280, after: 1310 });
    case 'rank-down':
      return scenes.rank(opts.you ? { before: 1110, after: 1080 } : { before: 1010, after: 980 });
    case 'victory':
      return { name, title: en.cutVictory, sub: en.cutVictorySub, players: [me, ...list.filter((p) => p !== me)].map((p, i) => ({ ...p, note: en.points([8, 6, 3, 1][i]!) })), big: true };
    case 'defeat':
      return { name, title: en.cutDefeat, sub: en.cutDefeatSub, players: [...list.filter((p) => p !== me), me].map((p, i) => ({ ...p, note: en.points([8, 6, 3, 1][i]!) })) };
    case 'match-over':
      return { name, title: en.cutMatchOver, sub: en.cutPlace(2), players: scored };
  }
}
