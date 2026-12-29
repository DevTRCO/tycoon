'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { EMOTES, EMOTE_INTERVAL_MS, type Emote } from '@tycoon/protocol';
import { en } from './strings';

export const EMOTE_LABEL: Record<Emote, string> = {
  gg: en.emoteGg,
  nice: en.emoteNice,
  ouch: en.emoteOuch,
  hurry: en.emoteHurry,
  thanks: en.emoteThanks,
  wow: en.emoteWow,
};

interface Props {
  open: boolean;
  onOpen: (open: boolean) => void;
  onSend: (emote: Emote) => void;
}

/** Reaction button with its row of six call-outs. After sending, the button is blocked as long as the server would drop the next one. */
export function Emotes({ open, onOpen, onSend }: Props) {
  const [cooling, setCooling] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const row = useRef<HTMLDivElement>(null);
  const byKey = useRef(false);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (open && byKey.current) row.current?.querySelector<HTMLElement>('button')?.focus();
  }, [open]);

  const send = (emote: Emote) => {
    onSend(emote);
    onOpen(false);
    setCooling(Date.now());
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCooling(0), EMOTE_INTERVAL_MS);
  };

  return (
    <div className="emotes">
      <button
        type="button"
        className={`tool emote-btn${open ? ' on' : ''}${cooling ? ' cooling' : ''}`}
        onClick={(event) => {
          // Opened with the pointer, the row does not take the focus: Enter keeps playing cards.
          byKey.current = event.detail === 0;
          if (event.detail > 0) event.currentTarget.blur();
          onOpen(!open);
        }}
        disabled={!!cooling}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={cooling ? en.emoteWait : en.emoteSend}
        title={en.emoteSend}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
          <path d="M4 5h16v11h-8l-5 4v-4H4z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M8 9h8M8 12.5h5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
        <span className="tool-label">{en.emote}</span>
        {!!cooling && <i className="cool" key={cooling} style={{ '--cool': `${EMOTE_INTERVAL_MS}ms` } as CSSProperties} aria-hidden />}
      </button>
      {open && !cooling && (
        <div className="emote-row" role="menu" aria-label={en.emoteMenu} ref={row}>
          {EMOTES.map((emote) => (
            <button key={emote} type="button" role="menuitem" data-emote={emote} onClick={() => send(emote)}>
              {EMOTE_LABEL[emote]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
