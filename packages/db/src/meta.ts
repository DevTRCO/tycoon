/**
 * Goals, season track and cosmetics. Chips only ever move through the ledger here too
 * (reasons 'goal', 'season', 'shop'), in the same transaction as the row that makes the
 * booking happen once.
 *
 * Lock order, as everywhere in this package: the match row (if any), then user rows, then the rest.
 */
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import {
  COSMETICS,
  COSMETIC_KINDS,
  DEFAULT_EQUIPPED,
  SEASON_DUPLICATE_CHIPS,
  SEASON_POINTS_GOAL,
  SEASON_STEPS,
  SOLO_SEASON_MATCHES_PER_DAY,
  activeGoals,
  cleanStats,
  cosmetic,
  goalIncrement,
  seasonEndsAt,
  seasonId,
  seasonPointsForMatch,
} from '@tycoon/protocol';
import type {
  CosmeticKind,
  Equipped,
  GoalDef,
  GoalView,
  Look,
  MatchStats,
  MetaView,
  Mode,
  SeasonReward,
} from '@tycoon/protocol';
import type { Db, Tx } from './db';
import { goalProgress, ledger, seasonClaims, seasonProgress, soloMatches, userEquipped, userItems, users } from './schema';
import type { ItemSource, LedgerReason } from './schema';

const DAY_MS = 24 * 60 * 60 * 1000;

function assertId(value: unknown, what: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`@tycoon/db: ${what} must be a non-empty string`);
  }
}

function assertNow(now: number): void {
  if (!Number.isFinite(now)) throw new TypeError('@tycoon/db: now must be a finite epoch-ms number');
}

/** Locks the account; every writer below starts here, so they queue up per user instead of deadlocking. */
async function lockUser(tx: Tx, id: string): Promise<{ id: string; chips: number } | null> {
  const [row] = await tx.select({ id: users.id, chips: users.chips }).from(users).where(eq(users.id, id)).for('update');
  return row ?? null;
}

async function credit(tx: Tx, userId: string, delta: number, reason: LedgerReason, at: Date): Promise<void> {
  if (delta === 0) return;
  await tx
    .update(users)
    .set({ chips: sql`${users.chips} + ${delta}` })
    .where(eq(users.id, userId));
  await tx.insert(ledger).values({ userId, delta, reason, createdAt: at });
}

/** @internal */
export async function addSeasonPoints(tx: Tx, userId: string, season: string, points: number): Promise<void> {
  if (points <= 0) return;
  await tx
    .insert(seasonProgress)
    .values({ userId, seasonId: season, points })
    .onConflictDoUpdate({
      target: [seasonProgress.userId, seasonProgress.seasonId],
      set: { points: sql`${seasonProgress.points} + ${points}` },
    });
}

/**
 * Books what one finished match means for a player's goals and season. The caller makes sure this
 * runs once per match and player, inside its transaction, with the user row locked.
 * `points` overrides the season points of the match (solo allowance).
 * @internal
 */
export async function applyMatchProgress(
  tx: Tx,
  input: { userId: string; mode: Mode; place: number; players: number; stats: unknown; now: number; points?: number },
): Promise<void> {
  const stats: MatchStats = cleanStats(input.stats);
  const active = activeGoals(input.now);
  const periods: [string, GoalDef[]][] = [
    [active.dailyPeriod, active.daily],
    [active.weeklyPeriod, active.weekly],
  ];
  for (const [period, goals] of periods) {
    for (const goal of goals) {
      if (!goal.modes.includes(input.mode)) continue;
      const gain = goalIncrement(goal.metric, input.place, stats);
      if (gain <= 0) continue;
      await tx
        .insert(goalProgress)
        .values({ userId: input.userId, period, goalId: goal.id, progress: Math.min(gain, goal.target) })
        .onConflictDoUpdate({
          target: [goalProgress.userId, goalProgress.period, goalProgress.goalId],
          set: { progress: sql`least(${goal.target}, ${goalProgress.progress} + ${gain})` },
        });
    }
  }
  const points = input.points ?? seasonPointsForMatch(input.mode, input.place, input.players);
  await addSeasonPoints(tx, input.userId, seasonId(input.now), points);
}

// ---------------------------------------------------------------------------
// solo

export type SoloMatchResult = { ok: true; counted: boolean } | { ok: false; error: 'unknownUser' | 'badInput' };

/**
 * A finished solo match: moves the daily goals and gives a few season points (for the first
 * SOLO_SEASON_MATCHES_PER_DAY matches of a UTC day). Touches neither chips nor rating nor the
 * match counters. Idempotent by matchId: `counted` is false for a repeat.
 */
export async function recordSoloMatch(
  db: Db,
  input: { matchId: string; player: string; place: number; rounds: number; level: string; stats?: unknown },
  now: number = Date.now(),
): Promise<SoloMatchResult> {
  assertNow(now);
  const { matchId, player, place, rounds, level } = input ?? ({} as typeof input);
  const valid =
    typeof matchId === 'string' &&
    matchId.length > 0 &&
    matchId.length <= 64 &&
    typeof player === 'string' &&
    player.length > 0 &&
    Number.isInteger(place) &&
    place >= 1 &&
    place <= 4 &&
    Number.isInteger(rounds) &&
    rounds >= 1 &&
    rounds <= 3 &&
    typeof level === 'string' &&
    level.length <= 16;
  if (!valid) return { ok: false, error: 'badInput' };
  const at = new Date(now);
  const dayStart = new Date(Math.floor(now / DAY_MS) * DAY_MS);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);

  return db.orm.transaction(async (tx): Promise<SoloMatchResult> => {
    if (!(await lockUser(tx, player))) return { ok: false, error: 'unknownUser' };
    const [today] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(soloMatches)
      .where(and(eq(soloMatches.userId, player), gte(soloMatches.createdAt, dayStart), lt(soloMatches.createdAt, dayEnd)));
    const points = (today?.n ?? 0) < SOLO_SEASON_MATCHES_PER_DAY ? seasonPointsForMatch('solo', place, 4) : 0;
    const inserted = await tx
      .insert(soloMatches)
      .values({ id: matchId, userId: player, place, rounds, level, points, createdAt: at })
      .onConflictDoNothing({ target: soloMatches.id })
      .returning({ id: soloMatches.id });
    if (!inserted[0]) return { ok: true, counted: false };
    await applyMatchProgress(tx, { userId: player, mode: 'solo', place, players: 4, stats: input.stats, now, points });
    return { ok: true, counted: true };
  });
}

// ---------------------------------------------------------------------------
// claims

export type ClaimGoalResult =
  | { ok: true; chips: number; points: number }
  | { ok: false; error: 'notFound' | 'notDone' | 'claimed' };

/**
 * Pays the reward of a finished goal of the current day or week, once: chips through the ledger
 * (reason 'goal') plus season points. Goals of past periods can no longer be claimed.
 * Throws if the user does not exist.
 */
export async function claimGoal(db: Db, userId: string, goalId: string, now: number = Date.now()): Promise<ClaimGoalResult> {
  assertId(userId, 'userId');
  assertNow(now);
  const active = activeGoals(now);
  const goal = [...active.daily, ...active.weekly].find((g) => g.id === goalId);
  const period = goal?.scope === 'daily' ? active.dailyPeriod : active.weeklyPeriod;
  const at = new Date(now);

  return db.orm.transaction(async (tx): Promise<ClaimGoalResult> => {
    if (!(await lockUser(tx, userId))) throw new Error(`@tycoon/db: unknown user ${JSON.stringify(userId)}`);
    if (!goal) return { ok: false, error: 'notFound' };
    const key = and(eq(goalProgress.userId, userId), eq(goalProgress.period, period), eq(goalProgress.goalId, goal.id));
    const [row] = await tx.select().from(goalProgress).where(key);
    if (!row || row.progress < goal.target) return { ok: false, error: 'notDone' };
    if (row.claimedAt) return { ok: false, error: 'claimed' };
    await tx.update(goalProgress).set({ claimedAt: at }).where(key);
    await credit(tx, userId, goal.reward, 'goal', at);
    const points = SEASON_POINTS_GOAL[goal.scope];
    await addSeasonPoints(tx, userId, seasonId(now), points);
    return { ok: true, chips: goal.reward, points };
  });
}

export type ClaimSeasonResult =
  | {
      ok: true;
      reward: SeasonReward;
      /** Chips paid: the chip reward, or the stand-in for an item that was owned already; 0 if an item was granted. */
      chips: number;
    }
  | { ok: false; error: 'notFound' | 'notReached' | 'claimed' };

/**
 * Hands out step `index` (1-based) of the current season's track, once. A chip reward goes through
 * the ledger (reason 'season'); an item reward is added to the inventory, or paid out as
 * SEASON_DUPLICATE_CHIPS if the user owns it already. Throws if the user does not exist.
 */
export async function claimSeasonStep(db: Db, userId: string, index: number, now: number = Date.now()): Promise<ClaimSeasonResult> {
  assertId(userId, 'userId');
  assertNow(now);
  const step = SEASON_STEPS.find((s) => s.index === index);
  const season = seasonId(now);
  const at = new Date(now);

  return db.orm.transaction(async (tx): Promise<ClaimSeasonResult> => {
    if (!(await lockUser(tx, userId))) throw new Error(`@tycoon/db: unknown user ${JSON.stringify(userId)}`);
    if (!step) return { ok: false, error: 'notFound' };
    const [progress] = await tx
      .select({ points: seasonProgress.points })
      .from(seasonProgress)
      .where(and(eq(seasonProgress.userId, userId), eq(seasonProgress.seasonId, season)));
    if ((progress?.points ?? 0) < step.threshold) return { ok: false, error: 'notReached' };
    const claimed = await tx
      .insert(seasonClaims)
      .values({ userId, seasonId: season, step: step.index, claimedAt: at })
      .onConflictDoNothing()
      .returning({ step: seasonClaims.step });
    if (!claimed[0]) return { ok: false, error: 'claimed' };

    let chips = 0;
    if (step.reward.kind === 'chips') {
      chips = step.reward.amount;
    } else {
      const granted = await grantItem(tx, userId, step.reward.id, 'season', at);
      if (!granted) chips = SEASON_DUPLICATE_CHIPS;
    }
    await credit(tx, userId, chips, 'season', at);
    return { ok: true, reward: step.reward, chips };
  });
}

// ---------------------------------------------------------------------------
// cosmetics

async function grantItem(tx: Tx, userId: string, itemId: string, source: ItemSource, at: Date): Promise<boolean> {
  if (cosmetic(itemId)?.isDefault) return false;
  const inserted = await tx
    .insert(userItems)
    .values({ userId, itemId, source, createdAt: at })
    .onConflictDoNothing()
    .returning({ itemId: userItems.itemId });
  return Boolean(inserted[0]);
}

type Reader = Pick<Tx, 'select'>;

async function ownedIds(tx: Reader, userId: string): Promise<Set<string>> {
  const rows = await tx.select({ itemId: userItems.itemId }).from(userItems).where(eq(userItems.userId, userId));
  const known = new Set(rows.map((r) => r.itemId));
  // Catalogue order; rows of items that no longer exist are ignored.
  return new Set(COSMETICS.filter((c) => c.isDefault || known.has(c.id)).map((c) => c.id));
}

async function equippedOf(tx: Reader, userId: string, owned: Set<string>): Promise<Equipped> {
  const rows = await tx
    .select({ kind: userEquipped.kind, itemId: userEquipped.itemId })
    .from(userEquipped)
    .where(eq(userEquipped.userId, userId));
  const equipped: Equipped = { ...DEFAULT_EQUIPPED };
  for (const row of rows) {
    const def = cosmetic(row.itemId);
    if (def && def.kind === row.kind && owned.has(def.id)) equipped[def.kind] = def.id;
  }
  return equipped;
}

export interface Inventory {
  /** Item ids in catalogue order, defaults included. */
  owned: string[];
  equipped: Equipped;
}

/** Works for unknown users too: they own and wear the defaults. */
export async function getInventory(db: Db, userId: string): Promise<Inventory> {
  assertId(userId, 'userId');
  const owned = await ownedIds(db.orm, userId);
  return { owned: [...owned], equipped: await equippedOf(db.orm, userId, owned) };
}

/** What others see of a player: equipped avatar, card back and table. */
export async function getLook(db: Db, userId: string): Promise<Look> {
  const { equipped } = await getInventory(db, userId);
  return { avatar: equipped.avatar, cardBack: equipped.cardBack, table: equipped.table };
}

export type BuyItemResult =
  | { ok: true; price: number; chips: number }
  | { ok: false; error: 'notFound' | 'owned' | 'tooPoor' | 'seasonOnly' };

/**
 * Buys a cosmetic: checks the price, debits it through the ledger (reason 'shop') and adds the
 * item, all or nothing. Throws if the user does not exist.
 */
export async function buyItem(db: Db, userId: string, itemId: string, now: number = Date.now()): Promise<BuyItemResult> {
  assertId(userId, 'userId');
  assertNow(now);
  const def = cosmetic(itemId);
  const at = new Date(now);

  return db.orm.transaction(async (tx): Promise<BuyItemResult> => {
    const user = await lockUser(tx, userId);
    if (!user) throw new Error(`@tycoon/db: unknown user ${JSON.stringify(userId)}`);
    if (!def) return { ok: false, error: 'notFound' };
    if ((await ownedIds(tx, userId)).has(def.id)) return { ok: false, error: 'owned' };
    if (def.seasonOnly || def.price === null) return { ok: false, error: 'seasonOnly' };
    if (user.chips < def.price) return { ok: false, error: 'tooPoor' };
    await grantItem(tx, userId, def.id, 'shop', at);
    await credit(tx, userId, -def.price, 'shop', at);
    return { ok: true, price: def.price, chips: user.chips - def.price };
  });
}

export type EquipItemResult = { ok: true; equipped: Equipped } | { ok: false; error: 'notFound' | 'notOwned' };

/**
 * Wears an owned item in the slot of its kind. Characters (kind 'avatar') are free defaults, so anybody
 * can wear any of them. Throws if the user does not exist.
 */
export async function equipItem(db: Db, userId: string, itemId: string): Promise<EquipItemResult> {
  assertId(userId, 'userId');
  const def = cosmetic(itemId);

  return db.orm.transaction(async (tx): Promise<EquipItemResult> => {
    if (!(await lockUser(tx, userId))) throw new Error(`@tycoon/db: unknown user ${JSON.stringify(userId)}`);
    if (!def) return { ok: false, error: 'notFound' };
    const owned = await ownedIds(tx, userId);
    if (!owned.has(def.id)) return { ok: false, error: 'notOwned' };
    await tx
      .insert(userEquipped)
      .values({ userId, kind: def.kind, itemId: def.id })
      .onConflictDoUpdate({ target: [userEquipped.userId, userEquipped.kind], set: { itemId: def.id } });
    return { ok: true, equipped: await equippedOf(tx, userId, owned) };
  });
}

// ---------------------------------------------------------------------------
// the one view the screens read

/** Everything the goal, season, inventory and shop screens show. Null if the user does not exist. */
export async function getMeta(db: Db, userId: string, now: number = Date.now()): Promise<MetaView | null> {
  assertId(userId, 'userId');
  assertNow(now);
  const orm = db.orm;
  const [user] = await orm.select({ chips: users.chips }).from(users).where(eq(users.id, userId));
  if (!user) return null;

  const active = activeGoals(now);
  const season = seasonId(now);
  const progressRows = await orm
    .select()
    .from(goalProgress)
    .where(and(eq(goalProgress.userId, userId), inArray(goalProgress.period, [active.dailyPeriod, active.weeklyPeriod])));
  const goalView = (goal: GoalDef, period: string): GoalView => {
    const row = progressRows.find((r) => r.period === period && r.goalId === goal.id);
    const progress = Math.min(goal.target, row?.progress ?? 0);
    return {
      id: goal.id,
      title: goal.title,
      scope: goal.scope,
      progress,
      target: goal.target,
      reward: goal.reward,
      claimed: Boolean(row?.claimedAt),
      done: progress >= goal.target,
    };
  };

  const [points] = await orm
    .select({ points: seasonProgress.points })
    .from(seasonProgress)
    .where(and(eq(seasonProgress.userId, userId), eq(seasonProgress.seasonId, season)));
  const claims = new Set(
    (
      await orm
        .select({ step: seasonClaims.step })
        .from(seasonClaims)
        .where(and(eq(seasonClaims.userId, userId), eq(seasonClaims.seasonId, season)))
    ).map((r) => r.step),
  );
  const seasonPoints = points?.points ?? 0;

  const owned = await ownedIds(orm, userId);
  const equipped = await equippedOf(orm, userId, owned);
  const worn = new Set(COSMETIC_KINDS.map((kind: CosmeticKind) => equipped[kind]));

  return {
    goals: {
      daily: active.daily.map((g) => goalView(g, active.dailyPeriod)),
      weekly: active.weekly.map((g) => goalView(g, active.weeklyPeriod)),
      dailyResetsAt: active.dailyResetsAt,
      weeklyResetsAt: active.weeklyResetsAt,
    },
    season: {
      id: season,
      endsAt: seasonEndsAt(now),
      points: seasonPoints,
      steps: SEASON_STEPS.map((s) => ({
        index: s.index,
        threshold: s.threshold,
        reward: s.reward,
        claimed: claims.has(s.index),
        reachable: seasonPoints >= s.threshold,
      })),
    },
    inventory: { owned: [...owned], equipped },
    shop: COSMETICS.map((c) => ({
      id: c.id,
      kind: c.kind,
      name: c.name,
      price: c.price,
      seasonOnly: c.seasonOnly,
      owned: owned.has(c.id),
      equipped: worn.has(c.id),
    })),
    chips: user.chips,
  };
}
