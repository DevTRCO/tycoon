'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useLayoutEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  DEFAULT_HOLDEM_SETTINGS,
  HOLDEM_HANDS_PER_LEVEL_OPTIONS,
  HOLDEM_MAX_SEATS,
  HOLDEM_STACK_OPTIONS,
  MODES,
  NAME_MAX_LENGTH,
  RANKED_HOLDEM_SETTINGS,
  START_RATING,
  TABLE_ID_PATTERN,
  holdemSettingsQuery,
  tierFor,
  type HoldemTableSettings,
  type Mode,
  type Rounds,
} from '@tycoon/protocol';
import { ratingOf, useAccount } from '../components/account';
import type { ArtSlot } from '../components/art-slots';
import { CharacterField, FIRST_CHARACTER } from '../components/Character';
import { Banner, Frame, Hud, Stack, Toggle, useGo } from '../components/Frame';
import { RankBadge, Stars } from '../components/parts';
import { activeHoldem, forgetActiveHoldem } from '../components/holdem/useHoldemTable';
import { activeTable, forgetActiveTable } from '../components/useTable';
import { chips, en, tierName } from '../components/strings';
import { HTTP_SERVER } from '../lib/config';
import { ModeIcon } from '../components/ModeIcon';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const roomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

const MODE_INFO: Record<Mode, { title: string; strap: string; sub: string; tag: string; scene: ArtSlot; art: ArtSlot }> = {
  ranked: {
    title: en.rankedTitle,
    strap: en.rankedStrap,
    sub: en.rankedSub,
    tag: en.rankedTag,
    scene: 'hero-ranked',
    art: 'banner-ranked',
  },
  solo: {
    title: en.soloTitle,
    strap: en.soloStrap,
    sub: en.soloSub,
    tag: en.soloTag,
    scene: 'hero-solo',
    art: 'banner-solo',
  },
  friends: {
    title: en.friendsTitle,
    strap: en.friendsStrap,
    sub: en.friendsSub,
    tag: en.friendsTag,
    scene: 'hero-friends',
    art: 'banner-friends',
  },
};
const MODE_ORDER: Mode[] = ['ranked', 'solo', 'friends'];

const H = en.holdem;
type Game = 'tycoon' | 'holdem';
const GAMES: { value: Game; label: string }[] = [
  { value: 'tycoon', label: H.gameTycoon },
  { value: 'holdem', label: H.gameHoldem },
];
const HOLDEM_INFO: Record<Mode, { strap: string; sub: string }> = {
  ranked: { strap: H.rankedStrap, sub: H.rankedSub },
  solo: { strap: H.soloStrap, sub: H.soloSub },
  friends: { strap: H.friendsStrap, sub: H.friendsSub },
};
const STACK_CHOICES = HOLDEM_STACK_OPTIONS.map((value) => ({ value, label: chips(value) }));
const LEVEL_CHOICES = HOLDEM_HANDS_PER_LEVEL_OPTIONS.map((value) => ({ value, label: String(value) }));
const OPPONENT_CHOICES = Array.from({ length: HOLDEM_MAX_SEATS - 1 }, (_, i) => ({ value: i + 1, label: String(i + 1) }));
const SEAT_CHOICES = Array.from({ length: HOLDEM_MAX_SEATS - 1 }, (_, i) => ({ value: i + 2, label: String(i + 2) }));

/** Address of a Hold'em table with the options it is created with. */
const holdemLink = (id: string, mode: Mode, settings: HoldemTableSettings) => `/holdem/${id}?${new URLSearchParams({ mode, ...holdemSettingsQuery(settings) })}`;

/** A labelled row of choices on the red plane. */
function Option<T extends string | number>(props: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; wide?: boolean }) {
  return (
    <div className={`f-option${props.wide ? ' wide' : ''}`}>
      <span className="f-label">{props.label}</span>
      <Toggle label={props.label} value={props.value} options={props.options} onChange={props.onChange} />
    </div>
  );
}

const ROUND_CHOICES: { value: Rounds; label: string }[] = [
  { value: 1, label: en.roundsCount(1) },
  { value: 3, label: en.roundsCount(3) },
];

/**
 * Reads `?modus=` and hands it up. It renders nothing and is the only part inside the Suspense boundary:
 * reading the query keeps a component out of the prerendered HTML, and this way that is just this reader,
 * while the screen itself (title, scene, navigation, loading state) is in the HTML of the first response.
 */
function ModeParam({ onChange, onGame }: { onChange: (wanted: string | null) => void; onGame: (game: Game) => void }) {
  const query = useSearchParams();
  const wanted = query.get('modus');
  const game: Game = query.get('game') === 'holdem' ? 'holdem' : 'tycoon';
  useLayoutEffect(() => {
    onGame(game);
    onChange(wanted);
  }, [wanted, game, onChange, onGame]);
  return null;
}

function Start() {
  const router = useRouter();
  /** undefined until the query has been read on the client. */
  const [wanted, setWanted] = useState<string | null | undefined>(undefined);
  const [game, setGame] = useState<Game>('tycoon');
  const holdem = game === 'holdem';
  const base = holdem ? '/?game=holdem' : '/';
  const modeLink = (m: Mode) => (holdem ? `/?game=holdem&modus=${m}` : `/?modus=${m}`);
  const acc = useAccount();
  const { note, setNote } = acc;
  // Until the query is known the screen stays in its loading state, whatever the account says.
  const account = wanted === undefined ? undefined : acc.account;
  const mode = account && (MODES as readonly string[]).includes(wanted ?? '') ? (wanted as Mode) : null;
  const screen = account === undefined ? 'loading' : account === null ? 'name' : `${holdem ? 'holdem-' : ''}${mode ?? 'start'}`;
  const { out, go } = useGo(screen);

  const [name, setName] = useState('');
  const [character, setCharacter] = useState(FIRST_CHARACTER);
  const [rounds, setRounds] = useState<Rounds>(3);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [resume, setResume] = useState<string | null>(null);
  const [resumeHoldem, setResumeHoldem] = useState<string | null>(null);
  const [opponents, setOpponents] = useState(DEFAULT_HOLDEM_SETTINGS.seats - 1);
  const [seats, setSeats] = useState(DEFAULT_HOLDEM_SETTINGS.seats);
  const [stack, setStack] = useState<number>(DEFAULT_HOLDEM_SETTINGS.startingStack);
  const [perLevel, setPerLevel] = useState<number>(DEFAULT_HOLDEM_SETTINGS.handsPerLevel);
  useEffect(() => {
    setResume(activeTable());
    setResumeHoldem(activeHoldem());
  }, []);
  useEffect(() => setBusy(false), [screen]);

  async function submitName(event: FormEvent) {
    event.preventDefault();
    await acc.saveName(name, character);
  }

  async function searchRanked() {
    setBusy(true);
    try {
      const response = await fetch(`${HTTP_SERVER}/quick`);
      const { tableId } = (await response.json()) as { tableId: string };
      go(`/tisch/${tableId}?mode=ranked`);
    } catch {
      setBusy(false);
      setNote(en.noteServerDown);
    }
  }

  function joinRoom(event: FormEvent) {
    event.preventDefault();
    const id = code.trim().toUpperCase();
    if (!TABLE_ID_PATTERN.test(id)) return setNote(en.noteBadCode);
    go(holdem ? `/holdem/${id}` : `/tisch/${id}`);
  }

  async function searchHoldem() {
    setBusy(true);
    try {
      const response = await fetch(`${HTTP_SERVER}/holdem/quick`);
      const { tableId } = (await response.json()) as { tableId: string };
      if (!tableId) throw new Error('no table');
      go(`/holdem/${tableId}?mode=ranked`);
    } catch {
      setBusy(false);
      setNote(H.quickFailed);
    }
  }

  const holdemSettings = (count: number): HoldemTableSettings => ({ ...DEFAULT_HOLDEM_SETTINGS, seats: count, startingStack: stack, handsPerLevel: perLevel });
  /** The Hold'em rating, where the account already carries one. */
  const holdemRating = (account as { holdemRating?: number } | null | undefined)?.holdemRating ?? START_RATING;
  const resumeId = holdem ? resumeHoldem : resume;
  const resumeHref = holdem ? `/holdem/${resumeHoldem}` : `/tisch/${resume}`;
  const gameSwitch = (
    <div className="f-toggle f-game" role="group" aria-label={H.gameLabel}>
      {GAMES.map((option) => (
        <button key={option.value} type="button" aria-pressed={game === option.value} onClick={() => game !== option.value && go(option.value === 'holdem' ? '/?game=holdem' : '/')}>
          {option.label}
        </button>
      ))}
    </div>
  );

  const info = mode ? MODE_INFO[mode] : null;

  const main = (
    <>
      {note && (
        <p className="f-note" role="status">
          {note}
        </p>
      )}
      {account && resumeId && (
        <div className="f-resume">
          <span>{en.resumeText}</span>
          <span className="f-resume-actions">
            <button type="button" className="btn primary" onClick={() => router.push(resumeHref)}>
              {en.resumeBack}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                if (holdem) {
                  forgetActiveHoldem();
                  setResumeHoldem(null);
                } else {
                  forgetActiveTable();
                  setResume(null);
                }
              }}
            >
              {en.resumeHide}
            </button>
          </span>
        </div>
      )}
      {account === null && (
        <p className="f-claim">
          {en.startClaim.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </p>
      )}
    </>
  );

  let side: ReactNode = null;
  let foot: ReactNode = null;

  if (account === undefined) {
    side = (
      <ul className="f-stack skeleton" aria-hidden>
        <li />
        <li />
        <li />
      </ul>
    );
  } else if (account === null) {
    side = (
      <form className="f-card" onSubmit={submitName}>
        <h2>{en.nameTitle}</h2>
        <label className="f-label" htmlFor="name">
          {en.nameLabel}
        </label>
        <input id="name" className="f-input" value={name} maxLength={NAME_MAX_LENGTH} placeholder={en.namePlaceholder} autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
        <CharacterField value={character} onChange={setCharacter} disabled={acc.busy} />
        <button className="f-go" type="submit" disabled={acc.busy}>
          {en.nameGo}
        </button>
      </form>
    );
  } else if (!mode) {
    side = (
      <>
        {gameSwitch}
        <Stack>
          {MODE_ORDER.map((m) => (
            <Banner key={m} name={MODE_INFO[m].title} sub={holdem ? HOLDEM_INFO[m].sub : MODE_INFO[m].sub} tag={MODE_INFO[m].tag} icon={<ModeIcon mode={m} />} onClick={() => go(modeLink(m))} />
          ))}
        </Stack>
      </>
    );
    foot = null;
  } else if (holdem && mode === 'ranked') {
    side = (
      <>
        <div className="f-match">
          <p className="f-match-tier">{chips(holdemRating)}</p>
          <p className="f-match-points">{H.ratingLabel}</p>
        </div>
        <p className="f-fixed">
          <b>{H.seatsCount(RANKED_HOLDEM_SETTINGS.seats)}</b> {H.stackValue(chips(RANKED_HOLDEM_SETTINGS.startingStack))}
        </p>
        <p className="f-fine on-red">
          {H.ratedNote} {H.freeChips}
        </p>
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={searchHoldem} disabled={busy}>
          {en.findGame}
        </button>
        <button type="button" className="f-alt" onClick={() => go(base)}>
          {en.back}
        </button>
      </>
    );
  } else if (holdem && mode === 'solo') {
    side = (
      <>
        <Option wide label={H.opponents} value={opponents} options={OPPONENT_CHOICES} onChange={setOpponents} />
        <Option label={H.stackLabel} value={stack} options={STACK_CHOICES} onChange={setStack} />
        <p className="f-fine on-red">
          {H.fairBots} {H.freeChips}
        </p>
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={() => go(holdemLink(roomCode(), 'solo', holdemSettings(opponents + 1)))}>
          {en.startGame}
        </button>
        <button type="button" className="f-alt" onClick={() => go(base)}>
          {en.back}
        </button>
      </>
    );
  } else if (holdem) {
    side = (
      <>
        <Option wide label={H.seatsLabel} value={seats} options={SEAT_CHOICES} onChange={setSeats} />
        <Option label={H.stackLabel} value={stack} options={STACK_CHOICES} onChange={setStack} />
        <Option label={H.levelLabel} value={perLevel} options={LEVEL_CHOICES} onChange={setPerLevel} />
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={() => go(holdemLink(roomCode(), 'friends', holdemSettings(seats)))}>
          {en.openRoom}
        </button>
        <form className="f-join" onSubmit={joinRoom}>
          <label className="sr-only" htmlFor="code">
            {en.roomCode}
          </label>
          <input id="code" className="f-input" value={code} placeholder={en.roomCode} maxLength={32} autoCapitalize="characters" autoComplete="off" onChange={(e) => setCode(e.target.value)} />
          <button className="btn ghost" type="submit">
            {en.joinRoom}
          </button>
        </form>
      </>
    );
  } else if (mode === 'ranked') {
    side = (
      <>
        {/* What a ranked match is played for: the rank the player holds right now. */}
        <div className="f-match">
          <RankBadge rating={ratingOf(account)} className="big" />
          <p className="f-match-tier">{tierName(tierFor(ratingOf(account)))}</p>
          <Stars rating={ratingOf(account)} className="big" />
          <p className="f-match-points">{en.matchPoints(chips(ratingOf(account)))}</p>
        </div>
        <p className="f-fixed">
          <b>{en.roundsCount(3)}</b> {en.rated}
        </p>
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={searchRanked} disabled={busy}>
          {en.findGame}
        </button>
        <button type="button" className="f-alt" onClick={() => go('/')}>
          {en.back}
        </button>
      </>
    );
  } else if (mode === 'solo') {
    side = (
      <>
        <Toggle label={en.roundsLabel} value={rounds} options={ROUND_CHOICES} onChange={setRounds} />
        <p className="f-fixed">{en.soloBots}</p>
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={() => go(`/tisch/${roomCode()}?mode=solo&rounds=${rounds}`)}>
          {en.startGame}
        </button>
        <button type="button" className="f-alt" onClick={() => go('/')}>
          {en.back}
        </button>
      </>
    );
  } else {
    side = (
      <Toggle label={en.roundsLabel} value={rounds} options={ROUND_CHOICES} onChange={setRounds} />
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={() => go(`/tisch/${roomCode()}?mode=friends&rounds=${rounds}`)}>
          {en.openRoom}
        </button>
        <form className="f-join" onSubmit={joinRoom}>
          <label className="sr-only" htmlFor="code">
            {en.roomCode}
          </label>
          <input id="code" className="f-input" value={code} placeholder={en.roomCode} maxLength={32} autoCapitalize="characters" autoComplete="off" onChange={(e) => setCode(e.target.value)} />
          <button className="btn ghost" type="submit">
            {en.joinRoom}
          </button>
        </form>
      </>
    );
  }

  return (
    <>
      <Suspense fallback={null}>
        <ModeParam onChange={setWanted} onGame={setGame} />
      </Suspense>
      <Frame
        screen={screen}
        headKey={`${game}-${mode ?? 'home'}`}
        title={info?.title ?? (holdem ? H.name : en.appName)}
        strap={holdem ? (mode ? HOLDEM_INFO[mode].strap : H.startStrap) : (info?.strap ?? en.startStrap)}
        scene={info?.scene ?? 'hero-start'}
        back={mode ? base : undefined}
        helpHref={holdem ? '/regeln?game=holdem' : undefined}
        nav={go}
        out={out}
        hud={<Hud acc={acc} />}
        main={main}
        side={side}
        foot={foot}
      />
    </>
  );
}

export default function Home() {
  return <Start />;
}
