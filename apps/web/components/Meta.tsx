'use client';

import type { ReactNode } from 'react';
import { chips } from '../lib/config';
import { useAccount } from './account';
import { Art } from './Art';
import { Frame, Hud, useGo } from './Frame';
import type { CosmeticGroup, Goal, Season, ShopItem } from './meta-sample';
import { Icon } from './parts';

/** Shell of the screens that still run on sample data. */
function MetaFrame({ screen, title, strap, children }: { screen: string; title: string; strap: string; children: ReactNode }) {
  const acc = useAccount();
  const { out, go } = useGo(screen);
  return (
    <Frame
      screen={screen}
      variant="doc"
      title={title}
      strap={strap}
      soon
      back="/"
      nav={go}
      out={out}
      hud={<Hud acc={acc} bonus={false} />}
      main={
        <div className="f-meta">
          <p className="f-soon" role="note">
            <b>Demnächst</b>
            <span>Vorschau mit Beispieldaten. Hier lässt sich noch nichts auswählen, kaufen oder einlösen.</span>
          </p>
          {children}
        </div>
      }
    />
  );
}

function GoalList({ title, note, goals }: { title: string; note: string; goals: Goal[] }) {
  return (
    <section className="f-goals">
      <header className="f-sec">
        <h2>{title}</h2>
        <span>{note}</span>
      </header>
      <ul>
        {goals.map((goal) => {
          const done = goal.progress >= goal.target;
          return (
            <li key={goal.id} className={goal.claimed ? 'claimed' : done ? 'done' : ''}>
              <span className="g-title">{goal.title}</span>
              <span className="g-reward">
                <Icon name="chip" size={18} />
                {chips(goal.reward)}
              </span>
              <span className="g-bar" role="progressbar" aria-valuemin={0} aria-valuemax={goal.target} aria-valuenow={Math.min(goal.progress, goal.target)} aria-label={goal.title}>
                <i style={{ width: `${Math.min(100, (goal.progress / goal.target) * 100)}%` }} />
              </span>
              <span className="g-count">{goal.claimed ? 'Eingelöst' : done ? 'Geschafft' : `${goal.progress} / ${goal.target}`}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function GoalsScreen({ daily, weekly, season }: { daily: Goal[]; weekly: Goal[]; season: Season }) {
  return (
    <MetaFrame screen="goals" title="Ziele" strap="Tages- und Wochenziele · Saison">
      <section className="f-season">
        <header className="f-sec">
          <h2>{season.name}</h2>
          <span>
            Stufe {season.level} · {season.progress} / {season.target} · {season.endsIn}
          </span>
        </header>
        <ol className="f-track">
          {season.steps.map((step) => (
            <li key={step.level} className={`${step.reached ? 'reached' : ''}${step.level === season.level ? ' now' : ''}`}>
              <span className="t-node">{step.level}</span>
              <span className={`t-reward k-${step.kind}`}>
                <Icon name={step.kind === 'chips' ? 'chip' : 'deck'} size={18} />
                {step.reward}
              </span>
            </li>
          ))}
        </ol>
      </section>
      <div className="f-goal-cols">
        <GoalList title="Heute" note="Neue Ziele um Mitternacht" goals={daily} />
        <GoalList title="Diese Woche" note="Neue Ziele am Montag" goals={weekly} />
      </div>
    </MetaFrame>
  );
}

const STATE_LABEL = { equipped: 'Ausgerüstet', owned: 'Im Besitz', locked: 'Gesperrt' } as const;

export function PickerScreen({ screen, title, strap, groups }: { screen: string; title: string; strap: string; groups: CosmeticGroup[] }) {
  return (
    <MetaFrame screen={screen} title={title} strap={strap}>
      {groups.map((group) => (
        <section key={group.id} className="f-group">
          <header className="f-sec">
            <h2>{group.title}</h2>
            <span>{group.note}</span>
          </header>
          <ul className={`f-tiles s-${group.shape}`}>
            {group.items.map((item) => (
              <li key={item.id}>
                <button type="button" className={`f-tile ${item.state}`} aria-pressed={item.state === 'equipped'} aria-disabled="true" title="Demnächst verfügbar">
                  <Art slot={item.art} size="tile" />
                  <span className="t-name">{item.name}</span>
                  <span className="t-state">
                    {item.state === 'equipped' && <Icon name="check" size={16} />}
                    {item.state === 'locked' && <Icon name="lock" size={16} />}
                    {item.state === 'locked' && item.hint ? item.hint : STATE_LABEL[item.state]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </MetaFrame>
  );
}

export function ShopScreen({ items }: { items: ShopItem[] }) {
  return (
    <MetaFrame screen="shop" title="Tausch" strap="Chips gegen Karten, Porträts und Filz">
      <ul className="f-tiles shop">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className={`f-tile ${item.state}`} aria-disabled="true" title="Demnächst verfügbar">
              <span className={`t-art s-${item.shape}`}>
                <Art slot={item.art} size="tile" />
              </span>
              <span className="t-cat">{item.category}</span>
              <span className="t-name">{item.name}</span>
              {item.state === 'buy' ? (
                <span className="t-price">
                  <Icon name="chip" size={18} />
                  {chips(item.price)}
                </span>
              ) : (
                <span className="t-state">
                  {item.state === 'equipped' && <Icon name="check" size={16} />}
                  {STATE_LABEL[item.state]}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </MetaFrame>
  );
}
