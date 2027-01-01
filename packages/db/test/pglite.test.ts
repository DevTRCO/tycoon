import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { START_CHIPS, buyItem, createDb, ensureUser, equipItem, getAccount, getMeta, leaderboard, migrate, refundStaleMatches, settleHoldemMatch, settleMatch, startMatch } from '../src/index';
import { MIGRATIONS } from '../src/migrations.generated';
import type { Db } from '../src/index';
import { defineSuite, resetData } from './suite';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// One in-memory instance for the whole suite (PGlite start-up costs ~1s), emptied after every test.
let shared: Promise<Db> | undefined;
defineSuite(
  'in-memory PGlite',
  () => (shared ??= createDb({ memory: true })),
  resetData,
);
afterAll(async () => {
  await (await shared)?.close();
});

describe('createDb({ memory: true })', () => {
  it('gives every caller its own isolated, migrated database', async () => {
    const [one, two] = await Promise.all([createDb({ memory: true }), createDb({ memory: true })]);
    await ensureUser(one, { id: 'a', name: 'Alice' });
    expect(await getAccount(two, 'a')).toBeNull();
    await Promise.all([one.close(), two.close()]);
  });
});

describe('file-backed PGlite', () => {
  it('persists across handles and shares one handle per directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tycoon-db-'));
    try {
      const db = await createDb({ pgliteDir: dir });
      expect(db.driver).toBe('pglite');
      const again = await createDb({ pgliteDir: dir });
      await ensureUser(db, { id: 'a', name: 'Alice' });
      expect((await getAccount(again, 'a'))!.chips).toBe(START_CHIPS); // same underlying instance
      await db.close();

      const reopened = await createDb({ pgliteDir: dir }); // runs migrate() on an already migrated database
      expect((await getAccount(reopened, 'a'))!.chips).toBe(START_CHIPS);
      await reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Takes a freshly migrated database back to how it looked after the second migration (0001). */
async function rewindToSecondMigration(db: Db): Promise<void> {
  for (const table of ['goal_progress', 'season_progress', 'season_claims', 'user_items', 'user_equipped', 'solo_matches']) {
    await db.orm.execute(sql.raw(`drop table ${table}`));
  }
  await db.orm.execute(sql`alter table ledger drop constraint ledger_reason_valid`);
  await db.orm.execute(
    sql`alter table ledger add constraint ledger_reason_valid check (reason in ('signup', 'daily_bonus', 'refill', 'ante', 'payout', 'refund'))`,
  );
  await db.orm.execute(sql`delete from tycoon_migrations where tag = ${MIGRATIONS[2]!.tag}`);
}

/** Takes a freshly migrated database back to before the last migration (0003): an ante had to be positive. */
async function rewindAnteCheck(db: Db): Promise<void> {
  await db.orm.execute(sql`alter table matches drop constraint matches_ante_not_negative`);
  await db.orm.execute(sql`alter table matches add constraint matches_ante_positive check (ante > 0)`);
  await db.orm.execute(sql`delete from tycoon_migrations where tag = ${MIGRATIONS[3]!.tag}`);
}

/** Takes a freshly migrated database back to before Texas Hold'em (0004). */
async function rewindHoldem(db: Db): Promise<void> {
  await db.orm.execute(sql`drop table holdem_matches`);
  await db.orm.execute(sql`drop index users_holdem_rating_idx`);
  await db.orm.execute(sql`alter table users drop constraint users_holdem_rating_non_negative`);
  for (const column of ['holdem_rating', 'holdem_played', 'holdem_won']) {
    await db.orm.execute(sql.raw(`alter table users drop column ${column}`));
  }
  await db.orm.execute(sql`delete from tycoon_migrations where tag = ${MIGRATIONS[4]!.tag}`);
}

describe("upgrading a database from before Texas Hold'em", () => {
  it('keeps accounts and matches and starts everybody at the same Hold\'em rating', async () => {
    const db = await createDb({ memory: true });
    try {
      await rewindHoldem(db);
      await db.orm.execute(sql`insert into users (id, name, chips, matches_played, matches_won, rating) values ('u1', 'Alt', 10000, 7, 2, 1042)`);
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason) values ('u1', 10000, 'signup')`);
      await expect(settleHoldemMatch(db, { matchId: 'h', tableId: 't', mode: 'ranked', standings: ['u1', 'bot-1'], bots: ['bot-1'] })).rejects.toThrow();

      await migrate(db);
      await migrate(db);

      expect(MIGRATIONS[4]!.tag).toBe('0004_holdem');
      expect(await getAccount(db, 'u1')).toMatchObject({ chips: 10000, matchesPlayed: 7, matchesWon: 2, rating: 1042, holdemRating: 1000, holdemPlayed: 0, holdemWon: 0 });
      expect(await settleHoldemMatch(db, { matchId: 'h', tableId: 't', mode: 'ranked', standings: ['u1', 'bot-1'], bots: ['bot-1'] })).toMatchObject({
        ok: true,
        rating: { u1: { before: 1000, after: 1015 } },
      });
      expect(await getAccount(db, 'u1')).toMatchObject({ rating: 1042, holdemRating: 1015, holdemPlayed: 1, holdemWon: 1, matchesPlayed: 7 });
    } finally {
      await db.close();
    }
  });
});

describe('upgrading a database from before goals, season and cosmetics', () => {
  it('keeps users, ledger and matches and lets old accounts use the new features', async () => {
    const db = await createDb({ memory: true });
    const rows = async (query: ReturnType<typeof sql>) => ((await db.orm.execute(query)) as unknown as { rows: Record<string, unknown>[] }).rows;
    try {
      await rewindToSecondMigration(db);
      // The old constraint is really back: the new booking reasons are refused before the upgrade.
      await db.orm.execute(sql`insert into users (id, name, chips, matches_played, matches_won, rating) values ('u1', 'Alt', 20120, 7, 2, 1042), ('u2', 'Neu', 10000, 0, 0, 1000)`);
      await expect(db.orm.execute(sql`insert into ledger (user_id, delta, reason) values ('u1', 5, 'shop')`)).rejects.toThrow();
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason) values ('u1', 10000, 'signup'), ('u2', 10000, 'signup'), ('u1', 2000, 'daily_bonus'), ('u1', 8100, 'refill')`);
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason, match_id) values ('u1', -100, 'ante', 'done'), ('u1', 220, 'payout', 'done'), ('u1', -100, 'ante', 'open')`);
      await db.orm.execute(
        sql`insert into matches (id, table_id, ante, status, players, standings, mode, rating) values
          ('done', 't', 100, 'settled', '[{"id":"u1","bot":false},{"id":"b1","bot":true},{"id":"b2","bot":true}]', '["u1","b1","b2"]', 'ranked', '{"u1":{"before":1027,"after":1042}}'),
          ('open', 't', 100, 'started', '[{"id":"u1","bot":false},{"id":"b1","bot":true},{"id":"b2","bot":true},{"id":"b3","bot":true}]', null, 'friends', null)`,
      );
      const ledgerBefore = await rows(sql`select id, user_id, delta, reason, match_id from ledger order by id`);

      await migrate(db);
      await migrate(db);

      expect((await rows(sql`select tag from tycoon_migrations order by tag`)).map((r) => r.tag)).toEqual(MIGRATIONS.map((m) => m.tag));
      expect(await getAccount(db, 'u1')).toMatchObject({ chips: 20120, matchesPlayed: 7, matchesWon: 2, rating: 1042 });
      expect(await rows(sql`select id, user_id, delta, reason, match_id from ledger order by id`)).toEqual(ledgerBefore);
      expect(await rows(sql`select id, status, mode from matches order by id`)).toEqual([
        { id: 'done', status: 'settled', mode: 'ranked' },
        { id: 'open', status: 'started', mode: 'friends' },
      ]);
      // The old bookings still satisfy the widened constraint, unknown reasons are still refused.
      await expect(db.orm.execute(sql`insert into ledger (user_id, delta, reason) values ('u1', 5, 'gift')`)).rejects.toThrow();

      // Old accounts start with the defaults, empty goals and no season points.
      const now = Date.UTC(2026, 0, 1, 12);
      const before = (await getMeta(db, 'u1', now))!;
      expect(before.chips).toBe(20120);
      expect(before.inventory.owned).toEqual(['deck-back-1', 'deck-face-1', 'avatar-1', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6', 'avatar-default', 'table-1']);
      expect(before.season.points).toBe(0);
      expect([...before.goals.daily, ...before.goals.weekly].every((g) => g.progress === 0)).toBe(true);

      // A match that was running during the upgrade settles and counts (its ante comes back); an old settled one repeats without counting.
      expect(await settleMatch(db, { matchId: 'open', standings: ['u1', 'b1', 'b2', 'b3'] }, now)).toMatchObject({ ok: true });
      expect(await settleMatch(db, { matchId: 'done', standings: ['u1', 'b1', 'b2'] }, now)).toMatchObject({ ok: true });
      expect((await getMeta(db, 'u1', now))!.season.points).toBe(12);
      expect(await buyItem(db, 'u1', 'deck-back-3', now)).toEqual({ ok: true, price: 12000, chips: 20120 + 100 - 12000 });
      expect((await equipItem(db, 'u1', 'deck-back-3')).ok).toBe(true);
      const sums = await rows(sql`select u.chips::int as chips, (select sum(delta)::int from ledger l where l.user_id = u.id) as booked from users u order by u.id`);
      for (const row of sums) expect(row.booked).toBe(row.chips);
    } finally {
      await db.close();
    }
  });
});

describe('upgrading a database that only ran the first migration', () => {
  it('adds rating and mode to existing rows and keeps their data', async () => {
    const db = await createDb({ memory: true });
    try {
      // Put the database back to how it looked after the very first migration ...
      await rewindToSecondMigration(db);
      await rewindAnteCheck(db);
      await rewindHoldem(db);
      await db.orm.execute(sql`drop index users_rating_idx`);
      await db.orm.execute(sql`alter table users drop constraint users_rating_non_negative`);
      await db.orm.execute(sql`alter table users drop column rating`);
      await db.orm.execute(sql`alter table matches drop column mode`);
      await db.orm.execute(sql`alter table matches drop column rating`);
      await db.orm.execute(sql`delete from tycoon_migrations where tag <> ${MIGRATIONS[0]!.tag}`);
      // ... with users, a ledger and matches in it.
      await db.orm.execute(sql`insert into users (id, name, chips, matches_played, matches_won) values ('u1', 'Alt', 9900, 3, 1), ('u2', 'Neu', 10000, 0, 0)`);
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason) values ('u1', 10000, 'signup'), ('u2', 10000, 'signup')`);
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason, match_id) values ('u1', -100, 'ante', 'open')`);
      await db.orm.execute(
        sql`insert into matches (id, table_id, ante, status, players, standings) values
          ('done', 't', 100, 'settled', '[{"id":"u1","bot":false},{"id":"b1","bot":true},{"id":"b2","bot":true}]', '["u1","b1","b2"]'),
          ('open', 't', 100, 'started', '[{"id":"u1","bot":false},{"id":"b1","bot":true},{"id":"b2","bot":true},{"id":"b3","bot":true}]', null)`,
      );

      await migrate(db);
      await migrate(db);

      const applied = await db.orm.execute(sql`select tag from tycoon_migrations order by tag`);
      expect((applied as unknown as { rows: { tag: string }[] }).rows.map((r) => r.tag)).toEqual(MIGRATIONS.map((m) => m.tag));
      expect(await getAccount(db, 'u1')).toMatchObject({ chips: 9900, matchesPlayed: 3, matchesWon: 1, rating: 1000 });
      expect((await leaderboard(db)).map((u) => u.id)).toEqual(['u1', 'u2']);
      const rows = await db.orm.execute(sql`select id, mode, rating from matches order by id`);
      expect((rows as unknown as { rows: unknown[] }).rows).toEqual([
        { id: 'done', mode: 'ranked', rating: null },
        { id: 'open', mode: 'ranked', rating: null },
      ]);
      // A match that was running during the upgrade settles normally; an old settled one repeats without rating rows.
      expect(await settleMatch(db, { matchId: 'open', standings: ['u1', 'b1', 'b2', 'b3'] })).toMatchObject({
        ok: true,
        rating: { u1: { before: 1000, after: 1015 } },
      });
      expect(await settleMatch(db, { matchId: 'done', standings: ['u1', 'b1', 'b2'] })).toMatchObject({ ok: true, rating: {} });
      expect((await getAccount(db, 'u1'))!.rating).toBe(1015);
      expect((await startMatch(db, { matchId: 'n', tableId: 't', mode: 'friends', players: [{ id: 'u2', bot: false }, { id: 'b1', bot: true }, { id: 'b2', bot: true }] })).ok).toBe(true);
    } finally {
      await db.close();
    }
  });
});

describe('embedded migrations', () => {
  it('match the drizzle-kit output in drizzle/', () => {
    const journal = JSON.parse(readFileSync(join(pkgRoot, 'drizzle/meta/_journal.json'), 'utf8')) as {
      entries: { tag: string }[];
    };
    expect(MIGRATIONS.map((m) => m.tag)).toEqual(journal.entries.map((e) => e.tag));
    for (const migration of MIGRATIONS) {
      const statements = readFileSync(join(pkgRoot, 'drizzle', `${migration.tag}.sql`), 'utf8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      expect(migration.statements).toEqual(statements);
    }
  });

  it('are up to date with src/schema.ts', () => {
    const out = execFileSync('npx', ['drizzle-kit', 'check'], { cwd: pkgRoot, encoding: 'utf8' });
    expect(out).toMatch(/Everything's fine/);
  });
});

describe('upgrading a database from when chips were wagered', () => {
  it('keeps staked matches, still refunds a stale one and accepts matches without an ante', async () => {
    const db = await createDb({ memory: true });
    const rows = async (query: ReturnType<typeof sql>) => ((await db.orm.execute(query)) as unknown as { rows: Record<string, unknown>[] }).rows;
    try {
      await rewindAnteCheck(db);
      const players = '[{"id":"u1","bot":false},{"id":"b1","bot":true},{"id":"b2","bot":true},{"id":"b3","bot":true}]';
      await expect(db.orm.execute(sql`insert into matches (id, table_id, ante, players) values ('zero', 't', 0, ${players}::jsonb)`)).rejects.toThrow();
      await db.orm.execute(sql`insert into users (id, name, chips) values ('u1', 'Alt', 8800)`);
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason) values ('u1', 10000, 'signup')`);
      await db.orm.execute(sql`insert into ledger (user_id, delta, reason, match_id) values ('u1', -100, 'ante', 'done'), ('u1', 0, 'payout', 'done'), ('u1', -1000, 'ante', 'stale'), ('u1', -100, 'ante', 'running')`);
      await db.orm.execute(
        sql`insert into matches (id, table_id, ante, status, players, standings, mode, created_at) values
          ('done', 't', 100, 'settled', ${players}::jsonb, '["b1","b2","b3","u1"]', 'friends', now() - interval '1 day'),
          ('stale', 't', 1000, 'started', ${players}::jsonb, null, 'ranked', now() - interval '3 hours'),
          ('running', 't', 100, 'started', ${players}::jsonb, null, 'ranked', now())`,
      );

      await migrate(db);
      await migrate(db);

      expect((await rows(sql`select tag from tycoon_migrations order by tag`)).map((r) => r.tag)).toEqual(MIGRATIONS.map((m) => m.tag));
      expect(await rows(sql`select id, ante, status from matches order by id`)).toEqual([
        { id: 'done', ante: 100, status: 'settled' },
        { id: 'running', ante: 100, status: 'started' },
        { id: 'stale', ante: 1000, status: 'started' },
      ]);
      await expect(db.orm.execute(sql`insert into matches (id, table_id, ante, players) values ('minus', 't', -1, ${players}::jsonb)`)).rejects.toThrow();

      // The stale one gets its ante back, the fresh one is left to its table.
      expect(await refundStaleMatches(db)).toBe(1);
      expect((await getAccount(db, 'u1'))!.chips).toBe(9800);
      // The table of the running one reports in the old shape or the new one: the ante comes back, the rating moves.
      expect(await settleMatch(db, { matchId: 'running', standings: ['u1', 'b1', 'b2', 'b3'] })).toMatchObject({ ok: true, rating: { u1: { before: 1000, after: 1015 } } });
      expect(await getAccount(db, 'u1')).toMatchObject({ chips: 9900, rating: 1015, matchesPlayed: 1 });
      // New matches carry no ante and move no chips.
      const fresh = { matchId: 'new', tableId: 't', mode: 'ranked' as const, players: JSON.parse(players) as { id: string; bot: boolean }[] };
      expect(await settleMatch(db, { ...fresh, standings: ['u1', 'b1', 'b2', 'b3'] })).toMatchObject({ ok: true, rating: { u1: { before: 1015, after: 1030 } } });
      expect((await getAccount(db, 'u1'))!.chips).toBe(9900);
      expect(await rows(sql`select ante, status from matches where id = 'new'`)).toEqual([{ ante: 0, status: 'settled' }]);
      const sums = await rows(sql`select u.chips::int as chips, (select sum(delta)::int from ledger l where l.user_id = u.id) as booked from users u`);
      for (const row of sums) expect(row.booked).toBe(row.chips);
    } finally {
      await db.close();
    }
  });
});
