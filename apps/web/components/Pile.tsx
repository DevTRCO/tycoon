'use client';

import { memo, useLayoutEffect, useRef, type CSSProperties, type MutableRefObject } from 'react';
import type { PlayerId } from '@tycoon/engine';
import { CardView } from './CardView';
import { setLabel } from './hints';
import { en } from './strings';
import { T, fanSlot, flightFrames, heapPose, prefersReducedMotion, topTilt, type Origin, type SweepReason, type TrickPlay } from './motion';

interface Props {
  trick: TrickPlay[];
  trickId: number;
  sweep: { key: number; reason: SweepReason; lead: PlayerId } | null;
  /** Start positions of cards that were just played; consumed here. */
  origins: MutableRefObject<Map<string, Origin>>;
  you: PlayerId;
  nameOf: (id: PlayerId) => string;
  /** Card back of a player as a CSS image; an opponent's card shows it for the first part of its flight. */
  backOf: (id: PlayerId) => string;
  /** Text for the empty table. */
  idle: string;
}

/**
 * The trick as a physical heap: the newest play lies on top as a tight fan,
 * earlier plays are pushed down-left underneath it and stay there until the trick is swept.
 */
export const Pile = memo(function Pile({ trick, trickId, sweep, origins, you, nameOf, backOf, idle }: Props) {
  const stack = useRef<HTMLDivElement>(null);
  const flown = useRef(new Set<string>());

  // New plays fly in from where their cards were a moment ago.
  useLayoutEffect(() => {
    const root = stack.current;
    const keys = new Set(trick.map((p) => p.key));
    for (const key of flown.current) if (!keys.has(key)) flown.current.delete(key);
    if (!root) return;
    const reduce = prefersReducedMotion();
    for (const play of trick) {
      if (flown.current.has(play.key)) continue;
      flown.current.add(play.key);
      const box = root.getBoundingClientRect();
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const tilt = topTilt(play);
      play.cards.forEach((card, i) => {
        const origin = origins.current.get(card.id);
        origins.current.delete(card.id);
        const el = root.querySelector<HTMLElement>(`[data-pcard="${card.id}"]`);
        if (!origin || !el) return;
        if (reduce) {
          el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' });
          return;
        }
        const cw = el.offsetWidth;
        const slot = fanSlot(play.cards.length, i);
        const timing = { duration: T.fly, delay: i * T.stagger, fill: 'backwards' as const, easing: 'linear' };
        el.animate(
          flightFrames(
            { x: origin.x - cx, y: origin.y - cy, r: origin.rot, s: origin.w / cw },
            { x: slot.x * cw, y: slot.y * cw, r: slot.rot + tilt, s: 1 },
            origin.flip,
          ),
          timing,
        );
        if (origin.flip) {
          el.querySelector('.pback')?.animate(
            [
              { opacity: 1, offset: 0 },
              { opacity: 1, offset: 0.25 },
              { opacity: 0, offset: 0.26 },
              { opacity: 0, offset: 1 },
            ],
            timing,
          );
        }
      });
    }
  }, [trick, origins]);

  // Trick end: the whole heap leaves toward whoever won it; 8-stop cuts it off the table.
  const sweepKey = sweep?.key;
  useLayoutEffect(() => {
    const root = stack.current;
    if (!sweep || !root) return;
    if (prefersReducedMotion()) {
      root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards', easing: 'linear' });
      return;
    }
    if (sweep.reason === 'wheelStop') {
      // The Wheel: the whole heap is spun around its middle until nothing is left.
      root.animate(
        [
          { transform: 'none', opacity: 1, easing: 'cubic-bezier(.5, 0, .9, .4)' },
          { transform: 'rotate(200deg) scale(.9)', opacity: 1, offset: 0.45, easing: 'linear' },
          { transform: 'rotate(620deg) scale(.08)', opacity: 0 },
        ],
        { duration: T.wheel, fill: 'forwards' },
      );
      return;
    }
    if (sweep.reason !== 'allPassed') {
      root.animate(
        [
          { transform: 'none', opacity: 1 },
          { transform: 'translate(-10px, 4px) skewX(5deg)', opacity: 1, offset: 0.28 },
          { transform: 'translate(120vw, -22vh) skewX(-22deg) rotate(10deg)', opacity: 1 },
        ],
        { duration: T.cut, fill: 'forwards', easing: 'cubic-bezier(.55, 0, 1, .45)' },
      );
      return;
    }
    const target = document.querySelector(`[data-seat="${CSS.escape(sweep.lead)}"]`);
    const box = root.getBoundingClientRect();
    const to = target?.getBoundingClientRect();
    const vx = to ? to.left + to.width / 2 - (box.left + box.width / 2) : 0;
    const vy = to ? to.top + to.height / 2 - (box.top + box.height / 2) : -box.height * 2;
    root.animate(
      [
        { transform: 'none', opacity: 1, easing: 'ease-out' },
        { transform: `translate(${-vx * 0.05}px, ${-vy * 0.05}px) scale(1.04)`, opacity: 1, offset: 0.24, easing: 'cubic-bezier(.5, 0, .9, .5)' },
        { transform: `translate(${vx * 0.8}px, ${vy * 0.8}px) scale(.5) rotate(${vx < 0 ? -14 : 14}deg)`, opacity: 1, offset: 0.85 },
        { transform: `translate(${vx}px, ${vy}px) scale(.3) rotate(${vx < 0 ? -18 : 18}deg)`, opacity: 0 },
      ],
      { duration: T.sweep, fill: 'forwards' },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sweepKey]);

  const top = trick[trick.length - 1];
  if (!top) {
    return (
      <div className="pile empty" key={`empty${trickId}`}>
        {idle}
      </div>
    );
  }

  return (
    <div className={`pile${sweep ? ` sweeping ${sweep.reason === 'allPassed' ? 'won' : sweep.reason === 'wheelStop' ? 'spun' : 'cut'}` : ''}`}>
      <div className="pile-stack" key={trickId} ref={stack}>
        {trick.map((play, index) => {
          const under = index < trick.length - 1;
          const pose = heapPose(play);
          const vars: Record<string, string | number> = { '--tilt': `${topTilt(play)}deg` };
          if (under) Object.assign(vars, { '--hx': pose.x, '--hy': pose.y, '--hr': `${pose.rot}deg` });
          const style = vars as CSSProperties;
          return (
            <div key={play.key} className={`play ${under ? 'under' : 'top'}`} style={style}>
              {play.cards.map((card, i) => {
                const slot = fanSlot(play.cards.length, i);
                return (
                  <div
                    key={card.id}
                    className="pcard"
                    data-pcard={card.id}
                    style={{ '--tx': slot.x, '--ty': slot.y, '--tr': `${slot.rot}deg` } as CSSProperties}
                  >
                    <CardView card={card} />
                    {play.by !== you && <div className="pback" style={{ backgroundImage: backOf(play.by) }} aria-hidden />}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {sweep && sweep.reason === 'wheelStop' && <i className="wheel-wipe" key={sweep.key} aria-hidden />}
      {sweep && sweep.reason !== 'allPassed' && sweep.reason !== 'wheelStop' && <i className="cut-line" key={sweep.key} aria-hidden />}
      <div className="pile-by" key={top.key}>
        <b>{setLabel(top.cards)}</b>
        <span className="by">{top.by === you ? en.byYou : nameOf(top.by)}</span>
      </div>
    </div>
  );
});
