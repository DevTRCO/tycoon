'use client';

import { useEffect, useState } from 'react';
import { tierFor } from '@tycoon/protocol';
import { useAccount } from '../../components/account';
import { Frame, Hud, useGo } from '../../components/Frame';
import { RankBadge, Stars } from '../../components/parts';
import { chips, en, tierName } from '../../components/strings';

const ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', 'Joker'];
const TIER_STARTS = [700, 1000, 1300, 1600, 1900];
const R = en.rules;
const H = en.holdem;
const HR = H.rulesText;
const GLYPH: Record<string, string> = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' };
type Game = 'tycoon' | 'holdem';

function HoldemRules() {
  return (
    <>
      <section className="wide">
        <h2>{HR.goal.head}</h2>
        <Lines lines={HR.goal.text} />
        <p className="small">{HR.goal.note}</p>
      </section>

      <section>
        <h2>{HR.deal.head}</h2>
        <List items={HR.deal.items} />
      </section>

      <section>
        <h2>{HR.betting.head}</h2>
        <Terms items={HR.betting.terms} />
      </section>

      <section className="wide">
        <h2>{HR.ranking.head}</h2>
        <p className="small">{HR.ranking.note}</p>
        <ol className="f-hands">
          {HR.ranking.hands.map(([name, what, cards]) => (
            <li key={name}>
              <span className="f-hand-cards" aria-hidden>
                {cards.split(' ').map((id) => (
                  <b key={id} className={id[0] === 'H' || id[0] === 'D' ? 'red' : ''}>
                    {id.slice(1)}
                    <i>{GLYPH[id[0]!]}</i>
                  </b>
                ))}
              </span>
              <span className="f-hand-name">{name}</span>
              <span className="f-hand-what">{what}</span>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h2>{HR.blinds.head}</h2>
        <List items={HR.blinds.items} />
      </section>

      <section className="dark">
        <h2>{HR.allIn.head}</h2>
        <List items={HR.allIn.items} />
      </section>

      <section>
        <h2>{HR.end.head}</h2>
        <List items={HR.end.items} />
      </section>

      <section>
        <h2>{HR.fair.head}</h2>
        <p>{HR.fair.text}</p>
      </section>
    </>
  );
}

function List({ items }: { items: readonly string[] }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function Terms({ items }: { items: readonly (readonly [string, string])[] }) {
  return (
    <dl>
      {items.map(([term, text]) => (
        <div key={term} className="f-term">
          <dt>{term}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <p>
      {lines.map((line) => (
        <span key={line} className="f-line">
          {line}
        </span>
      ))}
    </p>
  );
}

export default function Rules() {
  const acc = useAccount();
  const { out, go } = useGo('rules');
  const [game, setGame] = useState<Game>('tycoon');
  // Read after mount, so the page stays static and needs no Suspense boundary.
  useEffect(() => {
    if (new URLSearchParams(location.search).get('game') === 'holdem') setGame('holdem');
  }, []);
  const pick = (next: Game) => {
    setGame(next);
    history.replaceState(null, '', next === 'holdem' ? '/regeln?game=holdem' : '/regeln');
  };
  const holdem = game === 'holdem';
  return (
    <Frame
      screen="rules"
      variant="doc"
      title={holdem ? H.rulesTitle : en.rulesTitle}
      strap={holdem ? H.rulesStrap : en.rulesStrap}
      back={holdem ? '/?game=holdem' : '/'}
      help={false}
      nav={go}
      out={out}
      hud={<Hud acc={acc} bonus={false} />}
      main={
        <article className="f-rules">
          <div className="f-toggle f-game" role="group" aria-label={H.rulesSwitch}>
            <button type="button" aria-pressed={!holdem} onClick={() => pick('tycoon')}>
              {H.boardTycoonTab}
            </button>
            <button type="button" aria-pressed={holdem} onClick={() => pick('holdem')}>
              {H.boardTab}
            </button>
          </div>
          {holdem && <HoldemRules />}
          {!holdem && (<>
          <section className="wide">
            <h2>{R.goal.head}</h2>
            <Lines lines={R.goal.text} />
            <div className="f-order" role="img" aria-label={en.rulesOrderLabel}>
              <span className="f-cap">{en.rulesWeak}</span>
              {ORDER.map((label) => (
                <b key={label} className={label === 'Joker' ? 'jk' : label === '8' ? 'hot' : ''}>
                  {label}
                </b>
              ))}
              <span className="f-cap">{en.rulesStrong}</span>
            </div>
            <p className="small">{R.goal.note}</p>
          </section>

          <section>
            <h2>{R.play.head}</h2>
            <List items={R.play.items} />
          </section>

          <section>
            <h2>{R.special.head}</h2>
            <Terms items={R.special.items} />
          </section>

          <section className="dark">
            <h2>{R.wheel.head}</h2>
            <List items={R.wheel.items} />
          </section>

          <section>
            <h2>{R.titles.head}</h2>
            <p>{R.titles.intro}</p>
            <ol className="f-titles">
              {R.titles.list.map(([title, points]) => (
                <li key={title}>
                  <b>{title}</b>
                  <span>{en.rulesPointsCount(points)}</span>
                </li>
              ))}
            </ol>
            <p>{R.titles.exchange}</p>
            <List items={R.titles.items} />
          </section>

          <section>
            <h2>{R.bankrupt.head}</h2>
            <Lines lines={R.bankrupt.text} />
          </section>

          <section>
            <h2>{R.modes.head}</h2>
            <Terms items={R.modes.items} />
          </section>

          <section>
            <h2>{R.bots.head}</h2>
            <p>{R.bots.text}</p>
          </section>

          <section>
            <h2>{R.match.head}</h2>
            <List items={R.match.items} />
          </section>

          <section>
            <h2>{R.rating.head}</h2>
            <List items={R.rating.items} />
            <ol className="f-tiers">
              {TIER_STARTS.map((start, i) => (
                <li key={start}>
                  <RankBadge rating={start} />
                  <b>{tierName(tierFor(start))}</b>
                  <span>{i === 0 ? en.rulesUpTo(chips(999)) : en.rulesFrom(chips(start))}</span>
                </li>
              ))}
            </ol>
            <p className="small f-starline">
              {R.rating.stars[0]} <Stars rating={1250} />
              <span className="f-line">{R.rating.stars[1]}</span>
            </p>
          </section>
          </>)}
        </article>
      }
    />
  );
}
