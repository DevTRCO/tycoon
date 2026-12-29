import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { MIGRATIONS } from './migrations.generated';
import { schema } from './schema';
import type { Schema } from './schema';

/** Driver-independent Drizzle handle; both drivers support real interactive transactions. */
export type Orm = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = Parameters<Parameters<Orm['transaction']>[0]>[0];

/** Opaque database handle. Create with `createDb()`, pass to the functions of this package. */
export interface Db {
  readonly driver: 'neon' | 'pglite';
  /** Releases the connection pool / PGlite instance. The handle must not be used afterwards. */
  close(): Promise<void>;
  /** @internal Drizzle instance; not part of the public contract. */
  readonly orm: Orm;
}

export interface CreateDbOptions {
  /** Postgres connection string (Neon). Defaults to `process.env.DATABASE_URL`. */
  url?: string;
  /** Directory of the file-backed PGlite database. Defaults to `process.env.PGLITE_DIR` or `.data/pglite`. */
  pgliteDir?: string;
  /** In-memory PGlite (tests). Takes precedence over `url` / `DATABASE_URL`. */
  memory?: boolean;
}

/**
 * Handles are cached per target on globalThis so that repeated calls (Next.js dev
 * hot reload, several route modules) share one pool and, more importantly, never
 * open the same PGlite directory twice. In-memory databases are never cached.
 */
const CACHE_KEY = Symbol.for('@tycoon/db.handles');
type Cache = Map<string, Promise<Db>>;
function cache(): Cache {
  const g = globalThis as { [CACHE_KEY]?: Cache };
  return (g[CACHE_KEY] ??= new Map());
}

/**
 * Which set of migrations each cached handle has been brought up to. A dev server that
 * hot-reloads this package with a new migration keeps its open handle, so the handle is
 * migrated again instead of being reopened.
 */
const MIGRATED_KEY = Symbol.for('@tycoon/db.migrated');
function migratedCache(): Map<string, string> {
  const g = globalThis as { [MIGRATED_KEY]?: Map<string, string> };
  return (g[MIGRATED_KEY] ??= new Map());
}
const MIGRATION_SET = MIGRATIONS.map((m) => m.tag).join(',');

export function createDb(options: CreateDbOptions = {}): Promise<Db> {
  if (options.memory) return openPglite(undefined);

  const url = options.url ?? process.env.DATABASE_URL;
  const key = url
    ? `neon:${url}`
    : `pglite:${resolve(options.pgliteDir ?? process.env.PGLITE_DIR ?? '.data/pglite')}`;

  const handles = cache();
  const migrated = migratedCache();
  const existing = handles.get(key);
  if (existing) {
    if (migrated.get(key) === MIGRATION_SET) return existing;
    // Opened by an older build of this module: apply what is new, on the same connection.
    migrated.set(key, MIGRATION_SET);
    const upgraded = existing.then(async (db) => {
      await migrate(db);
      return db;
    });
    handles.set(key, upgraded);
    upgraded.catch(() => {
      if (handles.get(key) === upgraded) handles.set(key, existing);
      if (migrated.get(key) === MIGRATION_SET) migrated.delete(key);
    });
    return upgraded;
  }

  const opening = (url ? openNeon(url) : openPglite(key.slice('pglite:'.length))).then((db) => ({
    ...db,
    close: async () => {
      handles.delete(key);
      migrated.delete(key);
      await db.close();
    },
  }));
  handles.set(key, opening);
  migrated.set(key, MIGRATION_SET);
  opening.catch(() => {
    handles.delete(key);
    migrated.delete(key);
  });
  return opening;
}

async function openNeon(url: string): Promise<Db> {
  if (typeof globalThis.WebSocket === 'undefined') {
    throw new Error(
      '@tycoon/db: the Neon driver needs a global WebSocket (Node.js >= 22). ' +
        'On older Node versions set neonConfig.webSocketConstructor from "@neondatabase/serverless" before calling createDb().',
    );
  }
  const { Pool } = await import('@neondatabase/serverless');
  const { drizzle } = await import('drizzle-orm/neon-serverless');
  // A serverless instance is frozen between requests and its sockets die meanwhile.
  // Short-lived idle clients keep a thawed instance from querying on a dead one.
  const pool = new Pool({ connectionString: url, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 8_000 });
  // Idle clients can be dropped by the server; that must not crash the process.
  pool.on('error', (err: Error) => console.error('[@tycoon/db] idle connection error:', err.message));
  const db: Db = {
    driver: 'neon',
    orm: drizzle({ client: pool, schema }) as unknown as Orm,
    close: () => pool.end(),
  };
  return migrated(db);
}

async function openPglite(dir: string | undefined): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  if (dir) mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  const db: Db = {
    driver: 'pglite',
    orm: drizzle({ client, schema }) as unknown as Orm,
    close: () => client.close(),
  };
  return migrated(db);
}

async function migrated(db: Db): Promise<Db> {
  try {
    await migrate(db);
    return db;
  } catch (err) {
    await db.close().catch(() => {});
    throw err;
  }
}

/** Bookkeeping of applied migrations (not part of the drizzle-kit managed schema). */
const appliedMigrations = pgTable('tycoon_migrations', {
  tag: text('tag').primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

/** Arbitrary constant; serializes concurrent migrators (several server instances cold-starting). */
const MIGRATION_LOCK_ID = 7_142_026_001;

/**
 * Applies all embedded migrations that have not been applied yet, in one
 * transaction under an advisory lock. Safe to call repeatedly and concurrently.
 */
export async function migrate(db: Db): Promise<void> {
  await db.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(MIGRATION_LOCK_ID))})`);
    await tx.execute(
      sql`create table if not exists tycoon_migrations (tag text primary key, applied_at timestamptz not null default now())`,
    );
    const done = new Set((await tx.select({ tag: appliedMigrations.tag }).from(appliedMigrations)).map((r) => r.tag));
    for (const migration of MIGRATIONS) {
      if (done.has(migration.tag)) continue;
      for (const statement of migration.statements) await tx.execute(sql.raw(statement));
      await tx.insert(appliedMigrations).values({ tag: migration.tag });
    }
  });
}
