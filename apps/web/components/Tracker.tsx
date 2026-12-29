'use client';

import { memo, useLayoutEffect, useRef } from 'react';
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
export const Tracker = memo(function Tracker({ counts, revolution }: Props) {
  const root = useRef<HTMLDivElement>(null);
  /** Where every cell stood at the last measurement, and how wide the window was then. */
  const lefts = useRef<{ at: Map<number, number>; width: number }>({ at: new Map(), width: 0 });
  const order = useRef(revolution);
  // The Wheel stands outside the order: always first, whatever the revolution does.
  const place = (rank: number) => (rank === WHEEL_RANK ? -1 : strength(rank, revolution));
  const ranks = [...counts.keys()].sort((a, b) => place(a) - place(b));

  // The swap: every cell slides from where it stood in the old order. The cells are only measured when the
  // order changes or a rank joins the row, not on every render: reading offsetLeft forces a layout.
  const cells = ranks.length;
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const swapped = order.current !== revolution;
    order.current = revolution;
    const before = lefts.current;
    // After a resize or a turn of the phone the old positions mean nothing: reorder without the slide.
    const comparable = before.width === window.innerWidth;
    const next = new Map<number, number>();
    el.querySelectorAll<HTMLElement>('[data-rank]').forEach((cell, i) => {
      const rank = Number(cell.dataset.rank);
      const left = cell.offsetLeft;
      next.set(rank, left);
      const was = before.at.get(rank);
      if (!swapped || !comparable || was === undefined || was === left) return;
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
    lefts.current = { at: next, width: window.innerWidth };
  }, [revolution, cells]);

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
});
