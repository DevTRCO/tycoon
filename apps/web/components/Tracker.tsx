'use client';

import { useLayoutEffect, useRef } from 'react';
import { JOKER_RANK, WHEEL_RANK, rankLabel, strength } from '@tycoon/engine';
import { prefersReducedMotion } from './motion';
import { en } from './strings';

interface Props {
  /** Per rank: cards you have not seen yet and how many the deck holds. */
  counts: Map<number, { left: number; deck: number }>;
  revolution: boolean;
}

/**
 * Card tracker: every rank from weakest to strongest with the number of its cards that are still
 * unseen (not played openly and not in your hand). A revolution turns the order around.
 */
export function Tracker({ counts, revolution }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const lefts = useRef(new Map<number, number>());
  const order = useRef(revolution);
  // The Wheel stands outside the order: always first, whatever the revolution does.
  const place = (rank: number) => (rank === WHEEL_RANK ? -1 : strength(rank, revolution));
  const ranks = [...counts.keys()].sort((a, b) => place(a) - place(b));

  // The swap: every cell slides from where it stood in the old order.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const swapped = order.current !== revolution;
    order.current = revolution;
    const next = new Map<number, number>();
    el.querySelectorAll<HTMLElement>('[data-rank]').forEach((cell, i) => {
      const rank = Number(cell.dataset.rank);
      const left = cell.offsetLeft;
      next.set(rank, left);
      const was = lefts.current.get(rank);
      if (!swapped || was === undefined || was === left) return;
      if (prefersReducedMotion()) {
        cell.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 160, easing: 'linear' });
        return;
      }
      cell.animate(
        [
          { transform: `translate(${was - left}px, 0)` },
          { transform: `translate(${(was - left) / 2}px, ${i % 2 ? -9 : 9}px)`, offset: 0.5 },
          { transform: 'none' },
        ],
        { duration: 460, delay: i * 14, fill: 'backwards', easing: 'cubic-bezier(.3, .8, .3, 1)' },
      );
    });
    lefts.current = next;
  });

  return (
    <div className={`tracker${revolution ? ' flipped' : ''}`} ref={root} role="group" aria-label={en.trackerLabel}>
      <span className="tr-cap" aria-hidden>
        {en.trackerCap}
      </span>
      <ol>
        {ranks.map((rank) => {
          const { left, deck } = counts.get(rank)!;
          const label = rankLabel(rank);
          return (
            <li
              key={rank}
              data-rank={rank}
              className={`${left === 0 ? 'none' : left === deck ? 'all' : ''}${rank === JOKER_RANK ? ' jk' : ''}${rank === WHEEL_RANK ? ' wh' : ''}`}
              aria-label={en.trackerCell(rank === WHEEL_RANK ? en.wheel : label, left)}
            >
              <span className="r" aria-hidden>
                {label}
              </span>
              <b className="c" key={left} aria-hidden>
                {left}
              </b>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
