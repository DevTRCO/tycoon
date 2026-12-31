'use client';

import { useEffect, useState } from 'react';
import { CHARACTERS, DEFAULT_LOOK } from '@tycoon/protocol';
import type { AccountState } from './account';
import { Art } from './Art';
import { ART_SLOTS, type ArtSlot } from './art-slots';
import { Icon } from './parts';
import { en } from './strings';

/** Character ids are art slot names. */
const slotOf = (id: string): ArtSlot => (id in ART_SLOTS ? (id as ArtSlot) : 'avatar-default');

/** The character worn until a player picks one. */
export const FIRST_CHARACTER = DEFAULT_LOOK.avatar;

export const characterName = (id: string | undefined): string => CHARACTERS.find((c) => c.id === id)?.name ?? '';

/** All characters as one row of choices; exactly one is pressed. */
export function CharacterStrip({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  return (
    <div className="f-chars" role="group" aria-label={en.characterLabel}>
      {CHARACTERS.map((c) => (
        <button key={c.id} type="button" data-character={c.id} aria-pressed={value === c.id} aria-label={c.name} title={c.name} disabled={disabled} onClick={() => onChange(c.id)}>
          <Art slot={slotOf(c.id)} size="mini" fill glyph={c.name[0]} />
          {value === c.id && (
            <i aria-hidden>
              <Icon name="check" size={14} />
            </i>
          )}
        </button>
      ))}
    </div>
  );
}

/** Label, name of the pick and the strip: the character part of a form that also asks for the name. */
export function CharacterField({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  return (
    <div className="f-char-field">
      <span className="f-label">
        {en.characterLabel}
        <b data-character-name>{characterName(value)}</b>
      </span>
      <CharacterStrip value={value} onChange={onChange} disabled={disabled} />
    </div>
  );
}

/** Character select: the pick large with its name, the others as a strip, one action to confirm. */
export function CharacterDialog({ acc, onClose }: { acc: AccountState; onClose: () => void }) {
  const current = acc.account?.look?.avatar ?? FIRST_CHARACTER;
  const [pick, setPick] = useState(current);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function confirm() {
    if (pick === current) return onClose();
    setFailed(false);
    if (await acc.saveCharacter(pick)) onClose();
    else setFailed(true);
  }

  return (
    <div className="f-veil" role="dialog" aria-modal="true" aria-labelledby="character-title" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="f-sheet f-char-sheet">
        <h2 id="character-title">{en.characterTitle}</h2>
        <div className="f-char-big" data-character={pick}>
          <span className="f-char-pic" key={pick}>
            <Art slot={slotOf(pick)} size="tile" fill glyph={characterName(pick)[0]} />
          </span>
          <b className="f-char-name" aria-live="polite">
            {characterName(pick)}
          </b>
        </div>
        <CharacterStrip value={pick} onChange={setPick} disabled={acc.busy} />
        {failed && <p className="f-warn">{en.saveFailed}</p>}
        <div className="f-sheet-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            {en.cancel}
          </button>
          <button type="button" className="btn primary" autoFocus disabled={acc.busy} onClick={confirm}>
            {en.characterChoose}
          </button>
        </div>
      </div>
    </div>
  );
}
