'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { CosmeticKind, GoalView, MetaView, SeasonStepView, ShopItem } from '@tycoon/protocol';
import { useAccount } from './account';
import { Art } from './Art';
import { ART_SLOTS, type ArtSlot } from './art-slots';
import { CharacterField, FIRST_CHARACTER } from './Character';
import { Frame, Hud, useGo } from './Frame';
import { Icon } from './parts';
import { chips, en } from './strings';
import { useMeta, type MetaState } from './useMeta';

/** Item ids are art slot names; an id the app has no slot for yet falls back to a neutral one. */
const slotOf = (id: string): ArtSlot => (id in ART_SLOTS ? (id as ArtSlot) : 'avatar-default');

const KIND: Record<CosmeticKind, { title: string; note: string; shape: 'card' | 'square' | 'wide' }> = {
  cardBack: { title: en.kindCardBack, note: en.kindCardBackNote, shape: 'card' },
  cardFace: { title: en.kindCardFace, note: en.kindCardFaceNote, shape: 'wide' },
  avatar: { title: en.kindAvatar, note: en.kindAvatarNote, shape: 'square' },
  table: { title: en.kindTable, note: en.kindTableNote, shape: 'wide' },
};

/** Shell of the four screens around goals and cosmetics: loads the data once and shows load and error states. */
function MetaFrame({ screen, title, strap, children }: { screen: string; title: string; strap: string; children: (state: MetaState & { meta: MetaView }) => ReactNode }) {
  const acc = useAccount();
  const state = useMeta(acc);
  const { out, go } = useGo(screen);
  const { meta, error, reload, signedOut } = state;
  const [character, setCharacter] = useState(FIRST_CHARACTER);
  return (
    <Frame
      screen={screen}
      variant="doc"
      title={title}
      strap={strap}
      back="/"
      nav={go}
      out={out}
      hud={<Hud acc={acc} bonus={false} />}
      main={
        <div className="f-meta" data-meta={meta ? 'ready' : meta === null ? 'failed' : 'loading'}>
          {error && (
            <p className="f-soon warn" role="alert">
              <span>{error}</span>
            </p>
          )}
          {meta === undefined && <p className="f-meta-wait">{en.metaLoading}</p>}
          {meta === null && signedOut && (
            <form
              className="f-card"
              onSubmit={(event) => {
                event.preventDefault();
                const name = new FormData(event.currentTarget).get('name');
                void acc.saveName(typeof name === 'string' ? name : '', character).then((ok) => ok && reload());
              }}
            >
              <h2>{en.metaErrNoSession}</h2>
              <label className="f-label" htmlFor="meta-name">
                {en.nameLabel}
              </label>
              <input id="meta-name" name="name" className="f-input" maxLength={16} placeholder={en.namePlaceholder} autoComplete="nickname" />
              <CharacterField value={character} onChange={setCharacter} disabled={acc.busy} />
              <button className="f-go" type="submit" disabled={acc.busy}>
                {en.nameGo}
              </button>
            </form>
          )}
          {meta === null && !signedOut && (
            <p className="f-soon warn" role="alert">
              <span>{en.metaFailed}</span>
              <button type="button" onClick={reload}>
                {en.metaRetry}
              </button>
            </p>
          )}
          {meta && children({ ...state, meta })}
        </div>
      }
    />
  );
}

/** Re-renders once a minute so countdowns stay honest. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

function GoalList({ title, note, goals, state }: { title: string; note: string; goals: GoalView[]; state: MetaState }) {
  return (
    <section className="f-goals">
      <header className="f-sec">
        <h2>{title}</h2>
        <span suppressHydrationWarning>{note}</span>
      </header>
      <ul>
        {goals.map((goal) => {
          const open = goal.done && !goal.claimed;
          return (
            <li key={goal.id} className={goal.claimed ? 'claimed' : goal.done ? 'done' : ''} data-goal={goal.id}>
              <span className="g-title">{goal.title}</span>
              <span className="g-reward">
                <Icon name="chip" size={18} />
                {chips(goal.reward)}
              </span>
              <span className="g-bar" role="progressbar" aria-valuemin={0} aria-valuemax={goal.target} aria-valuenow={goal.progress} aria-label={goal.title}>
                <i style={{ width: `${Math.min(100, (goal.progress / goal.target) * 100)}%` }} />
              </span>
              {open ? (
                <button type="button" className="g-claim" disabled={state.pending !== null} onClick={() => state.claim({ kind: 'goal', id: goal.id })}>
                  {state.pending === goal.id ? en.itemPending : en.goalsClaim}
                </button>
              ) : (
                <span className="g-count">{goal.claimed ? en.goalsClaimed : en.goalsProgress(goal.progress, goal.target)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Step({ step, now, state, names }: { step: SeasonStepView; now: boolean; state: MetaState; names: Map<string, string> }) {
  const { reward } = step;
  const open = step.reachable && !step.claimed;
  const key = `step-${step.index}`;
  return (
    <li className={`${step.reachable ? 'reached' : ''}${now ? ' now' : ''}${step.claimed ? ' claimed' : ''}`} data-step={step.index}>
      <span className="t-node" aria-label={en.seasonStep(step.index)}>
        {step.claimed ? <Icon name="check" size={18} /> : step.index}
      </span>
      <span className={`t-reward k-${reward.kind}`}>
        {reward.kind === 'chips' ? (
          <>
            <Icon name="chip" size={18} />
            {chips(reward.amount)}
          </>
        ) : (
          <>
            <span className="t-thumb">
              <Art slot={slotOf(reward.id)} size="mini" fill />
            </span>
            {names.get(reward.id) ?? reward.id}
          </>
        )}
      </span>
      {open ? (
        <button type="button" className="g-claim" disabled={state.pending !== null} onClick={() => state.claim({ kind: 'season', index: step.index })}>
          {state.pending === key ? en.itemPending : en.goalsClaim}
        </button>
      ) : (
        <span className="t-need">{step.claimed ? en.goalsClaimed : en.seasonNeeds(step.threshold)}</span>
      )}
    </li>
  );
}

export function GoalsScreen() {
  const now = useNow();
  return (
    <MetaFrame screen="goals" title={en.goalsTitle} strap={en.goalsStrap}>
      {(state) => {
        const { goals, season, shop } = state.meta;
        const next = season.steps.find((step) => !step.reachable);
        const names = new Map(shop.map((item) => [item.id, item.name]));
        return (
          <>
            <section className="f-season">
              <header className="f-sec">
                <h2>{en.seasonTitle}</h2>
                <span className="f-facts" suppressHydrationWarning>
                  <i>{en.seasonPoints(season.points)}</i>
                  <i>{next ? en.seasonNext(next.threshold) : en.seasonDone}</i>
                  <i>{en.endsIn(season.endsAt - now)}</i>
                </span>
              </header>
              <ol className="f-track">
                {season.steps.map((step) => (
                  <Step key={step.index} step={step} now={step === next} state={state} names={names} />
                ))}
              </ol>
            </section>
            <div className="f-goal-cols">
              <GoalList title={en.goalsToday} note={en.resetsIn(goals.dailyResetsAt - now)} goals={goals.daily} state={state} />
              <GoalList title={en.goalsWeek} note={en.resetsIn(goals.weeklyResetsAt - now)} goals={goals.weekly} state={state} />
            </div>
          </>
        );
      }}
    </MetaFrame>
  );
}

/** Price or season tag of an item the player does not own. */
function Cost({ item }: { item: ShopItem }) {
  if (item.seasonOnly || item.price === null) return <span className="t-tag">{en.seasonTag}</span>;
  return (
    <span className="t-price">
      <Icon name="chip" size={18} />
      {chips(item.price)}
    </span>
  );
}

/** Characters belong to everybody, so only the chosen one says anything. */
function Owned({ item }: { item: ShopItem }) {
  if (item.kind === 'avatar' && !item.equipped) return null;
  return (
    <span className="t-state">
      {item.equipped && <Icon name="check" size={16} />}
      {item.kind === 'avatar' ? en.characterChosen : item.equipped ? en.itemEquipped : en.itemOwned}
    </span>
  );
}

/** Deck and Look: what you own is put on with a click, the rest shows its price and leads to the shop. Characters are all owned. */
export function PickerScreen({ screen, title, strap, kinds }: { screen: string; title: string; strap: string; kinds: CosmeticKind[] }) {
  return (
    <MetaFrame screen={screen} title={title} strap={strap}>
      {(state) =>
        kinds.map((kind) => (
          <section key={kind} className="f-group">
            <header className="f-sec">
              <h2>{KIND[kind].title}</h2>
              <span>{KIND[kind].note}</span>
            </header>
            <ul className={`f-tiles s-${KIND[kind].shape}`}>
              {state.meta.shop
                .filter((item) => item.kind === kind)
                .map((item) => {
                  const cls = `f-tile ${item.equipped ? 'equipped' : item.owned ? 'owned' : 'locked'}`;
                  const body = (
                    <>
                      <Art slot={slotOf(item.id)} size="tile" />
                      <span className="t-name">{item.name}</span>
                    </>
                  );
                  return (
                    <li key={item.id} data-item={item.id}>
                      {item.owned ? (
                        <button type="button" className={cls} aria-pressed={item.equipped} disabled={state.pending !== null} onClick={() => !item.equipped && state.equip(item.id)}>
                          {body}
                          {state.pending === item.id ? <span className="t-state">{en.itemPending}</span> : <Owned item={item} />}
                        </button>
                      ) : (
                        <Link className={cls} href="/tausch" title={item.seasonOnly ? en.shopSeasonOnly : en.itemToShop}>
                          {body}
                          <Cost item={item} />
                        </Link>
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))
      }
    </MetaFrame>
  );
}

function BuyDialog({ item, state, onClose }: { item: ShopItem; state: MetaState & { meta: MetaView }; onClose: () => void }) {
  const price = item.price ?? 0;
  const left = state.meta.chips - price;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="f-veil" onClick={onClose}>
      <div className="f-sheet" role="dialog" aria-modal="true" aria-labelledby="buy-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="buy-title">{en.shopConfirm(item.name)}</h2>
        <dl className="f-bill">
          <dt>{en.shopPrice}</dt>
          <dd>{chips(price)}</dd>
          <dt>{en.shopLeft}</dt>
          <dd className={left < 0 ? 'bad' : ''}>{chips(left)}</dd>
        </dl>
        {state.error && (
          <p className="f-note" role="alert">
            {state.error}
          </p>
        )}
        <div className="f-sheet-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            {en.cancel}
          </button>
          <button
            type="button"
            className="btn primary"
            autoFocus
            disabled={state.pending !== null || left < 0}
            onClick={async () => {
              if (await state.buy(item.id)) onClose();
            }}
          >
            {state.pending === item.id ? en.itemPending : left < 0 ? en.shopTooPoor : en.shopBuy}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Characters are free for everybody and not in the shop. */
const SHOP_ORDER: CosmeticKind[] = ['cardBack', 'cardFace', 'table'];

function ShopBody({ state }: { state: MetaState & { meta: MetaView } }) {
  const [buying, setBuying] = useState<string | null>(null);
  const { meta, pending } = state;
  const item = meta.shop.find((entry) => entry.id === buying && !entry.owned);
  return (
    <>
      {SHOP_ORDER.map((kind) => (
        <section key={kind} className="f-group">
          <header className="f-sec">
            <h2>{KIND[kind].title}</h2>
            <span>{KIND[kind].note}</span>
          </header>
          <ul className="f-tiles shop">
            {meta.shop
              .filter((entry) => entry.kind === kind)
              .map((entry) => {
                const poor = !entry.owned && entry.price !== null && entry.price > meta.chips;
                const season = !entry.owned && (entry.seasonOnly || entry.price === null);
                const art = (
                  <>
                    <span className={`t-art s-${KIND[kind].shape}`}>
                      <Art slot={slotOf(entry.id)} size="tile" />
                    </span>
                    <span className="t-name">{entry.name}</span>
                  </>
                );
                return (
                  <li key={entry.id} data-item={entry.id}>
                    {entry.owned ? (
                      <button type="button" className={`f-tile ${entry.equipped ? 'equipped' : 'owned'}`} aria-pressed={entry.equipped} disabled={pending !== null} onClick={() => !entry.equipped && state.equip(entry.id)}>
                        {art}
                        {pending === entry.id ? <span className="t-state">{en.itemPending}</span> : entry.equipped ? <Owned item={entry} /> : <span className="t-act">{en.itemEquip}</span>}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`f-tile buy${season ? ' locked' : ''}`}
                        disabled={season || poor || pending !== null}
                        onClick={() => {
                          state.setError(null);
                          setBuying(entry.id);
                        }}
                      >
                        {art}
                        <Cost item={entry} />
                        <span className="t-act">{season ? en.shopSeasonOnly : poor ? en.shopTooPoor : en.shopBuy}</span>
                      </button>
                    )}
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      {item && <BuyDialog item={item} state={state} onClose={() => setBuying(null)} />}
    </>
  );
}

export function ShopScreen() {
  return (
    <MetaFrame screen="shop" title={en.shopTitle} strap={en.shopStrap}>
      {(state) => <ShopBody state={state} />}
    </MetaFrame>
  );
}
