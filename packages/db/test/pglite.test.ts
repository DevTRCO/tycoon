import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { START_CHIPS, createDb, ensureUser, getAccount, leaderboard, migrate, settleMatch, startMatch } from '../src/index';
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

describe('upgrading a database that only ran the first migration', () => {
  it('adds rating and mode to existing rows and keeps their data', async () => {
    const db = await createDb({ memory: true });
    try {
      // Put the database back to how production looks before this release ...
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
        net: { u1: 120 },
        rating: { u1: { before: 1000, after: 1015 } },
      });
      expect(await settleMatch(db, { matchId: 'done', standings: ['u1', 'b1', 'b2'] })).toMatchObject({ ok: true, rating: {} });
      expect((await getAccount(db, 'u1'))!.rating).toBe(1015);
      expect((await startMatch(db, { matchId: 'n', tableId: 't', ante: 100, mode: 'friends', players: [{ id: 'u2', bot: false }, { id: 'b1', bot: true }, { id: 'b2', bot: true }] })).ok).toBe(true);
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
