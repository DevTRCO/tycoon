/**
 * Optional: runs the same suite through the real production code path
 * (createDb({ url }) -> @neondatabase/serverless Pool -> drizzle-orm/neon-serverless)
 * against a plain local Postgres. The Neon driver speaks the Postgres wire
 * protocol over WebSockets, so a tiny WebSocket->TCP relay is started in-process.
 *
 *   TYCOON_TEST_PG_URL=postgres://user:pass@127.0.0.1:5432/db npx vitest run packages/db
 *
 * Skipped when the variable is not set. Unlike PGlite (single connection) this
 * exercises real multi-connection concurrency (row locks, lock ordering).
 */
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { neonConfig } from '@neondatabase/serverless';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { START_CHIPS, createDb, ensureUser, getAccount, settleMatch, startMatch } from '../src/index';
import type { Db } from '../src/index';
import { defineSuite, resetData } from './suite';

const url = process.env.TYCOON_TEST_PG_URL;

describe.skipIf(!url)('Neon driver against local Postgres', () => {
  let relay: WebSocketServer;
  let db: Db;

  beforeAll(async () => {
    relay = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((resolve) => relay.once('listening', resolve));
    relay.on('connection', (ws, req) => {
      const address = new URL(req.url ?? '/', 'http://relay').searchParams.get('address') ?? '';
      const [host, port] = address.split(':');
      const socket = connect({ host: host ?? '127.0.0.1', port: Number(port ?? 5432) });
      ws.on('message', (data) => socket.write(data as Buffer));
      socket.on('data', (chunk) => ws.send(chunk));
      ws.on('close', () => socket.destroy());
      socket.on('close', () => ws.close());
      socket.on('error', () => ws.close());
      ws.on('error', () => socket.destroy());
    });
    const relayPort = (relay.address() as AddressInfo).port;
    neonConfig.wsProxy = (host, port) => `127.0.0.1:${relayPort}/v1?address=${host}:${port}`;
    neonConfig.useSecureWebSocket = false;
    neonConfig.pipelineTLS = false;
    neonConfig.pipelineConnect = false;

    db = await createDb({ url });
    await resetData(db);
  });

  afterAll(async () => {
    await db?.close();
    await new Promise((resolve) => relay.close(resolve));
  });

  it('uses the neon driver', () => {
    expect(db.driver).toBe('neon');
  });

  defineSuite(
    'suite',
    async () => db,
    resetData,
  );

  it('survives a burst of interleaved operations on many connections', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    await Promise.all(ids.flatMap((id) => [1, 2, 3].map(() => ensureUser(db, { id, name: id }))));
    const table = (n: number) => {
      const rotated = ids.map((_, i) => ids[(i + n) % ids.length]!);
      return rotated.slice(0, 4);
    };
    await Promise.all(
      Array.from({ length: 30 }, async (_, n) => {
        const players = table(n);
        const matchId = `burst-${n}`;
        const start = () =>
          startMatch(db, { matchId, tableId: 't', ante: 100, players: players.map((id) => ({ id, bot: false })) });
        const [first, second] = await Promise.all([start(), start()]);
        expect(first).toEqual({ ok: true });
        expect(second).toEqual({ ok: true });
        const settle = () => settleMatch(db, { matchId, standings: players });
        const [s1, s2] = await Promise.all([settle(), settle()]);
        expect(s1.ok).toBe(true);
        expect(s2).toEqual(s1);
      }),
    );
    // 4-player pots are zero-sum among humans: total chips are conserved.
    const accounts = await Promise.all(ids.map((id) => getAccount(db, id)));
    expect(accounts.reduce((sum, a) => sum + a!.chips, 0)).toBe(ids.length * START_CHIPS);
    expect(accounts.reduce((sum, a) => sum + a!.matchesPlayed, 0)).toBe(30 * 4);
    expect(accounts.reduce((sum, a) => sum + a!.matchesWon, 0)).toBe(30);
    await resetData(db);
  });
});
