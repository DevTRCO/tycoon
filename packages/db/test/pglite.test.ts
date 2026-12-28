import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { START_CHIPS, createDb, ensureUser, getAccount } from '../src/index';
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
