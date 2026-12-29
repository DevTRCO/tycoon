'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { MODES, NAME_MAX_LENGTH, STAKES, TABLE_ID_PATTERN, type BotLevel, type Mode, type Rounds, type Stake } from '@tycoon/protocol';
import { useAccount, type Account } from '../components/account';
import type { ArtSlot } from '../components/art-slots';
import { Banner, Frame, Hud, Stack, Toggle, useGo } from '../components/Frame';
import { activeTable, forgetActiveTable } from '../components/useTable';
import { chips, en } from '../components/strings';
import { HTTP_SERVER } from '../lib/config';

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

const LEVELS: { value: BotLevel; name: string; sub: string; art: ArtSlot }[] = [
  { value: 'easy', name: en.levelEasy, sub: en.levelEasySub, art: 'level-easy' },
  { value: 'normal', name: en.levelNormal, sub: en.levelNormalSub, art: 'level-normal' },
  { value: 'hard', name: en.levelHard, sub: en.levelHardSub, art: 'level-hard' },
];

const ROUND_CHOICES: { value: Rounds; label: string }[] = [
  { value: 1, label: en.roundsCount(1) },
  { value: 3, label: en.roundsCount(3) },
];

function StakeStack({ account, stake, onChange }: { account: Account; stake: Stake; onChange: (stake: Stake) => void }) {
  return (
    <Stack label={en.stakeLabel}>
      {STAKES.map((value) => (
        <Banner
          key={value}
          name={en.stakeName(chips(value))}
          sub={account.chips < value ? en.stakeTooHigh : undefined}
          facts={account.chips < value ? undefined : [en.stakePot(chips(value * 4)), en.stakeWin(chips(Math.floor(value * 4 * 0.55) - value))]}
          figure={<i className={`f-coins n${STAKES.indexOf(value) + 1}`} />}
          checked={stake === value}
          disabled={account.chips < value}
          onClick={() => onChange(value)}
        />
      ))}
    </Stack>
  );
}

function Start() {
  const router = useRouter();
  const query = useSearchParams();
  const wanted = query.get('modus');
  const acc = useAccount();
  const { account, note, setNote } = acc;
  const mode = account && (MODES as readonly string[]).includes(wanted ?? '') ? (wanted as Mode) : null;
  const screen = account === undefined ? 'loading' : account === null ? 'name' : (mode ?? 'start');
  const { out, go } = useGo(screen);

  const [name, setName] = useState('');
  const [stake, setStake] = useState<Stake>(STAKES[0]);
  const [rounds, setRounds] = useState<Rounds>(3);
  const [level, setLevel] = useState<BotLevel>('normal');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [resume, setResume] = useState<string | null>(null);
  useEffect(() => setResume(activeTable()), []);
  useEffect(() => setBusy(false), [screen]);

  // A stake you cannot afford falls back to the highest one you can.
  const chipsNow = account?.chips;
  useEffect(() => {
    if (chipsNow === undefined || chipsNow >= stake) return;
    const best = [...STAKES].reverse().find((value) => value <= chipsNow);
    if (best && best !== stake) setStake(best);
  }, [chipsNow, stake]);

  async function submitName(event: FormEvent) {
    event.preventDefault();
    await acc.saveName(name);
  }

  async function searchRanked() {
    setBusy(true);
    try {
      const response = await fetch(`${HTTP_SERVER}/quick?stake=${stake}`);
      const { tableId } = (await response.json()) as { tableId: string };
      go(`/tisch/${tableId}?mode=ranked&stake=${stake}`);
    } catch {
      setBusy(false);
      setNote(en.noteServerDown);
    }
  }

  function joinRoom(event: FormEvent) {
    event.preventDefault();
    const id = code.trim().toUpperCase();
    if (!TABLE_ID_PATTERN.test(id)) return setNote(en.noteBadCode);
    go(`/tisch/${id}`);
  }

  const info = mode ? MODE_INFO[mode] : null;
  const affordable = !!account && account.chips >= stake;

  const main = (
    <>
      {note && (
        <p className="f-note" role="status">
          {note}
        </p>
      )}
      {account && resume && (
        <div className="f-resume">
          <span>{en.resumeText}</span>
          <span className="f-resume-actions">
            <button type="button" className="btn primary" onClick={() => router.push(`/tisch/${resume}`)}>
              {en.resumeBack}
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                forgetActiveTable();
                setResume(null);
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
        <button className="f-go" type="submit" disabled={acc.busy}>
          {en.nameGo}
        </button>
        <p className="f-fine">{en.playMoney}</p>
      </form>
    );
  } else if (!mode) {
    side = (
      <Stack>
        {MODE_ORDER.map((m) => (
          <Banner key={m} name={MODE_INFO[m].title} sub={MODE_INFO[m].sub} tag={MODE_INFO[m].tag} art={MODE_INFO[m].art} onClick={() => go(`/?modus=${m}`)} />
        ))}
      </Stack>
    );
    foot = <p className="f-fine">{en.playMoney}</p>;
  } else if (mode === 'ranked') {
    side = (
      <>
        <p className="f-fixed">
          <b>{en.roundsCount(3)}</b> {en.rated}
        </p>
        <StakeStack account={account} stake={stake} onChange={setStake} />
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={searchRanked} disabled={busy || !affordable}>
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
        <Stack label={en.levelLabel}>
          {LEVELS.map((l) => (
            <Banner key={l.value} name={l.name} sub={l.sub} art={l.art} checked={level === l.value} onClick={() => setLevel(l.value)} />
          ))}
        </Stack>
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={() => go(`/tisch/${roomCode()}?mode=solo&rounds=${rounds}&level=${level}`)}>
          {en.startGame}
        </button>
        <span className="f-free">{en.noStake}</span>
        <button type="button" className="f-alt" onClick={() => go('/')}>
          {en.back}
        </button>
      </>
    );
  } else {
    side = (
      <>
        <Toggle label={en.roundsLabel} value={rounds} options={ROUND_CHOICES} onChange={setRounds} />
        <StakeStack account={account} stake={stake} onChange={setStake} />
      </>
    );
    foot = (
      <>
        <button type="button" className="f-go" onClick={() => go(`/tisch/${roomCode()}?mode=friends&stake=${stake}&rounds=${rounds}`)} disabled={!affordable}>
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
    <Frame
      screen={screen}
      title={info?.title ?? en.appName}
      strap={info?.strap ?? en.startStrap}
      tags={mode === 'solo' ? [en.noStake] : undefined}
      scene={info?.scene ?? 'hero-start'}
      back={mode ? '/' : undefined}
      nav={go}
      out={out}
      hud={<Hud acc={acc} />}
      main={main}
      side={side}
      foot={foot}
    />
  );
}

export default function Home() {
  return (
    <Suspense fallback={<main className="frame v-play" />}>
      <Start />
    </Suspense>
  );
}
