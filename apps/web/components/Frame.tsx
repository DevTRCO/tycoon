'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { NAME_MAX_LENGTH, tierFor } from '@tycoon/protocol';
import { ratingOf, type AccountState } from './account';
import { Art } from './Art';
import type { ArtSlot } from './art-slots';
import { CharacterDialog, characterName } from './Character';
import { Avatar, avatarSlot, Icon, RankBadge, Stars, type IconName } from './parts';
import { cutMode, setCutMode, type CutMode } from './cut-settings';
import { initSound, isMuted, playSfx, setMuted } from './sound';
import { chips, en, tierName } from './strings';

const OUT_MS = 150;
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Navigation with a short exit: the front layer snaps out, then the route changes and the next screen
 * plays its entrance. `screen` identifies what is shown; when it changes the exit state is cleared.
 */
export function useGo(screen: string) {
  const router = useRouter();
  const [out, setOut] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    setOut(false);
    return () => clearTimeout(timer.current);
  }, [screen]);
  const go = useCallback(
    (href: string, replace = false) => {
      const move = () => (replace ? router.replace(href) : router.push(href));
      if (reducedMotion()) return move();
      setOut(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        move();
        // Should the route not change (same URL), bring the screen back.
        timer.current = setTimeout(() => setOut(false), 1200);
      }, OUT_MS);
    },
    [router],
  );
  return { out, go };
}

export type Go = ReturnType<typeof useGo>['go'];

interface FrameProps {
  /** Identifies the screen; the front layer replays its entrance when it changes. */
  screen: string;
  /** Identifies the title plate when it should outlive a change of `screen` (same title, new content). */
  headKey?: string;
  title: string;
  /** Small label under the title plate. */
  strap?: string;
  /** Further facts next to the strap, each its own tag. */
  tags?: string[];
  /** Marks a screen whose content is still sample data. */
  soon?: boolean;
  /** Full-bleed background art slot. */
  scene?: ArtSlot;
  /** doc: one wide content column (lists, rules, grids) instead of scene plus side panel. */
  variant?: 'play' | 'doc';
  back?: string;
  home?: boolean;
  help?: boolean;
  /** Where the help button leads; the rules of the game on screen. */
  helpHref?: string;
  nav?: Go;
  out?: boolean;
  hud?: ReactNode;
  main?: ReactNode;
  side?: ReactNode;
  foot?: ReactNode;
  bar?: boolean;
}

/**
 * The shell every screen around the table lives in. Three layers: the scene at the back, slanted colour
 * planes in the middle, plates and banners in front.
 */
export function Frame(props: FrameProps) {
  const { screen, headKey = screen, title, strap, tags, soon, scene, variant = 'play', back, home, help = true, helpHref = '/regeln', nav, out, hud, main, side, foot, bar = true } = props;
  const root = useRef<HTMLElement>(null);

  // Parallax: the layers drift a little against each other with the pointer.
  useEffect(() => {
    const el = root.current;
    if (!el || reducedMotion() || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        el.style.setProperty('--px', ((event.clientX / window.innerWidth) * 2 - 1).toFixed(3));
        el.style.setProperty('--py', ((event.clientY / window.innerHeight) * 2 - 1).toFixed(3));
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    document.title = en.pageTitle(title);
  }, [title]);

  const follow = (href: string) => (event: MouseEvent) => {
    if (!nav || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    nav(href);
  };

  return (
    <main ref={root} className={`frame v-${variant}${out ? ' out' : ''}`} data-screen={screen}>
      <div className="f-back" aria-hidden>
        {scene && (
          <div className="f-scene" key={scene}>
            <Art slot={scene} size="scene" fill />
          </div>
        )}
        <i className="f-plane ink" />
        <i className="f-plane red" />
      </div>

      <nav className="f-utils" aria-label={en.navLabel}>
        {back && (
          <Link href={back} className="f-util" onClick={follow(back)} aria-label={en.navBack} title={en.navBack}>
            <Icon name="back" />
          </Link>
        )}
        {home && (
          <Link href="/" className="f-util" onClick={follow('/')} aria-label={en.navHome} title={en.navHome}>
            <Icon name="home" />
          </Link>
        )}
        {help && (
          <Link href={helpHref} className="f-util help" onClick={follow(helpHref)} aria-label={en.navRules} title={en.navRules}>
            <Icon name="help" />
          </Link>
        )}
      </nav>

      <div className="f-hud">{hud}</div>

      <header className="f-head" key={`h-${headKey}`}>
        <h1 className={`f-title${title.length > 9 ? ' long' : ''}`}>{title}</h1>
        {(strap || soon || tags) && (
          <p className="f-strap">
            {soon && <b>{en.soon}</b>}
            {strap && <span>{strap}</span>}
            {tags?.map((tag) => (
              <i key={tag}>{tag}</i>
            ))}
          </p>
        )}
      </header>

      <div className="f-main" key={`m-${screen}`}>
        {main}
      </div>
      {variant === 'play' && (
        <div className="f-side" key={`s-${screen}`}>
          {side}
        </div>
      )}
      <div className="f-foot" key={`f-${screen}`}>
        {foot}
      </div>
      {bar && <NavBar nav={nav} />}
    </main>
  );
}

const NAV: { href: string; label: string; icon: IconName }[] = [
  { href: '/rangliste', label: en.navBoard, icon: 'board' },
  { href: '/ziele', label: en.navGoals, icon: 'goals' },
  { href: '/look', label: en.navLook, icon: 'look' },
  { href: '/tausch', label: en.navShop, icon: 'shop' },
];

function NavBar({ nav }: { nav?: Go }) {
  const path = usePathname();
  return (
    <nav className="f-nav" aria-label={en.navMenu}>
      <ul>
        {NAV.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={path === item.href ? 'page' : undefined}
              onClick={(event) => {
                if (!nav || event.metaKey || event.ctrlKey || event.shiftKey || path === item.href) return;
                event.preventDefault();
                nav(item.href);
              }}
            >
              <Icon name={item.icon} size={24} />
              <span>{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function bonusWait(nextAt: number): string {
  const minutes = Math.max(1, Math.ceil((nextAt - Date.now()) / 60_000));
  return minutes >= 60 ? en.hudBonusHours(Math.ceil(minutes / 60)) : en.hudBonusMinutes(minutes);
}

export function SoundToggle() {
  const [muted, setMutedState] = useState(false);
  useEffect(() => {
    initSound();
    setMutedState(isMuted());
  }, []);
  const toggle = () => {
    const next = !muted;
    setMuted(next);
    setMutedState(next);
    if (!next) playSfx('turn');
  };
  return (
    <button
      type="button"
      className={`f-util sound${muted ? ' off' : ''}`}
      onClick={toggle}
      aria-pressed={!muted}
      aria-label={muted ? en.soundOn : en.soundOff}
      title={muted ? en.soundOn : en.soundOff}
    >
      <Icon name={muted ? 'mute' : 'sound'} />
    </button>
  );
}

/** Top right: who you are, your chips, the daily bonus, sound. The portrait opens the character select, the name the profile. Keeps its footprint while the account loads. */
export function Hud({ acc, bonus = true }: { acc: AccountState; bonus?: boolean }) {
  const { account } = acc;
  const [sheet, setSheet] = useState<'profile' | 'character' | null>(null);
  const rating = ratingOf(account);
  const bonusReady = !!account && (account.nextBonusAt === null || account.nextBonusAt <= Date.now());

  return (
    <>
      {account ? (
        <span className="f-me" data-character={account.look?.avatar}>
          <button type="button" className="f-me-pic" onClick={() => setSheet('character')} aria-label={en.hudCharacterOpen} title={en.hudCharacterOpen}>
            <Avatar name={account.name} slot={avatarSlot(account.look)} />
          </button>
          <button type="button" className="f-me-info" onClick={() => setSheet('profile')} aria-label={en.hudProfileOpen(account.name)} title={en.hudProfileTitle}>
            <span className="f-me-text">
              <b>{account.name}</b>
              <span className="f-me-rank">
                <RankBadge rating={rating} />
                <span className="f-me-tier">{tierName(tierFor(rating))}</span>
                <Stars rating={rating} />
              </span>
            </span>
          </button>
        </span>
      ) : (
        <span className={`f-me ghost${account === undefined ? ' loading' : ''}`} aria-hidden />
      )}
      {account !== null && (
        <span className={`f-pill${account ? '' : ' loading'}`} role="img" aria-label={account ? en.hudChips(chips(account.chips)) : en.hudChipsLoading}>
          <Icon name="chip" size={20} />
          <b>{account ? chips(account.chips) : ''}</b>
        </span>
      )}
      {bonus && account && (
        <button
          type="button"
          className={`f-bonus${bonusReady ? ' ready' : ''}`}
          onClick={acc.claimBonus}
          disabled={!bonusReady}
          aria-label={bonusReady ? en.hudBonus : bonusWait(account.nextBonusAt!)}
          title={bonusReady ? en.hudBonus : bonusWait(account.nextBonusAt!)}
        >
          <Icon name="gift" size={22} />
          <span className="f-bonus-text">{bonusReady ? en.hudBonus : bonusWait(account.nextBonusAt!)}</span>
          {bonusReady && <i className="f-dot" aria-hidden />}
        </button>
      )}
      <SoundToggle />
      {sheet === 'profile' && account && <ProfileDialog acc={acc} onClose={() => setSheet(null)} onCharacter={() => setSheet('character')} />}
      {sheet === 'character' && account && <CharacterDialog acc={acc} onClose={() => setSheet(null)} />}
    </>
  );
}

const CUT_CHOICES: { value: CutMode; label: string }[] = [
  { value: 'full', label: en.profileCutsFull },
  { value: 'short', label: en.profileCutsShort },
  { value: 'off', label: en.profileCutsOff },
];

function ProfileDialog({ acc, onClose, onCharacter }: { acc: AccountState; onClose: () => void; onCharacter: () => void }) {
  const account = acc.account!;
  const [name, setName] = useState(account.name);
  const [failed, setFailed] = useState(false);
  const [cuts, setCuts] = useState<CutMode>('full');
  useEffect(() => setCuts(cutMode()), []);
  const rating = ratingOf(account);
  const tier = tierFor(rating);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() === account.name) return onClose();
    setFailed(false);
    if (await acc.saveName(name)) onClose();
    else setFailed(true);
  }

  return (
    <div className="f-veil" role="dialog" aria-modal="true" aria-labelledby="profile-title" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form className="f-sheet" onSubmit={submit}>
        <h2 id="profile-title">{en.profileTitle}</h2>
        <div className="f-profile">
          <button type="button" className="f-profile-pic" onClick={onCharacter} aria-label={en.hudCharacterOpen} title={en.hudCharacterOpen}>
            <Avatar name={name || account.name} slot={avatarSlot(account.look)} />
            <span>{characterName(account.look?.avatar)}</span>
          </button>
          <div>
            <span className="f-rankline">
              <RankBadge rating={rating} />
              <b>{tierName(tier)}</b>
              <Stars rating={rating} />
            </span>
            <dl className="f-stats">
              <div>
                <dt>{en.profilePoints}</dt>
                <dd>{chips(rating)}</dd>
              </div>
              <div>
                <dt>{en.profileGames}</dt>
                <dd>{account.matchesPlayed}</dd>
              </div>
              <div>
                <dt>{en.profileWins}</dt>
                <dd>{account.matchesWon}</dd>
              </div>
            </dl>
          </div>
        </div>
        <label className="f-label" htmlFor="profile-name">
          {en.profileName}
        </label>
        <input id="profile-name" className="f-input" value={name} maxLength={NAME_MAX_LENGTH} autoFocus autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
        {failed && <p className="f-warn">{en.saveFailed}</p>}
        <span className="f-label" id="profile-cuts">
          {en.profileCuts}
        </span>
        <div className="f-seg" role="group" aria-labelledby="profile-cuts">
          {CUT_CHOICES.map((choice) => (
            <button
              key={choice.value}
              type="button"
              aria-pressed={cuts === choice.value}
              onClick={() => {
                setCutMode(choice.value);
                setCuts(choice.value);
              }}
            >
              {choice.label}
            </button>
          ))}
        </div>
        <div className="f-sheet-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            {en.close}
          </button>
          <button type="submit" className="btn primary" disabled={acc.busy || !name.trim()}>
            {en.save}
          </button>
        </div>
      </form>
    </div>
  );
}

/** A slanted plate with an illustration slot and a heavy label; the building block of every choice. */
export function Banner(props: {
  name: string;
  sub?: string;
  /** Short facts shown as separate tags under the name. */
  facts?: string[];
  tag?: string;
  art?: ArtSlot;
  /** Leading figure instead of art. */
  figure?: ReactNode;
  /** Drawn icon that fills the art cell. */
  icon?: ReactNode;
  /** Set for a choice among options (toggle button); leave undefined for a plain action. */
  checked?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const { name, sub, facts, tag, art, figure, icon, checked, disabled, onClick } = props;
  return (
    <button
      type="button"
      className={`f-banner${checked ? ' on' : ''}${figure ? ' fig' : ''}`}
      aria-pressed={checked}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="f-b-art">
        {icon ? <span className="f-b-icon">{icon}</span> : art ? <Art slot={art} size="tile" fill /> : <span className="f-b-fig">{figure}</span>}
      </span>
      <span className="f-b-text">
        <span className="f-b-name">{name}</span>
        {sub && <span className="f-b-sub">{sub}</span>}
        {facts && (
          <span className="f-b-facts">
            {facts.map((fact) => (
              <i key={fact}>{fact}</i>
            ))}
          </span>
        )}
      </span>
      {tag && <span className="f-b-tag">{tag}</span>}
    </button>
  );
}

/** Stack of banners; with `label` it is a labelled group of choices. */
export function Stack({ label, children }: { label?: string; children: ReactNode[] }) {
  return (
    <ul className={`f-stack${label ? ' pick' : ''}`} aria-label={label}>
      {children.map((child, i) => (
        <li key={i}>
          {child}
        </li>
      ))}
    </ul>
  );
}

export function Toggle<T extends string | number>(props: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="f-toggle" role="group" aria-label={props.label}>
      {props.options.map((option) => (
        <button key={String(option.value)} type="button" aria-pressed={props.value === option.value} onClick={() => props.onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
