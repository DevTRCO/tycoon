import { describe, expect, it } from 'vitest';
import { MATCH_STAT_MAX, MAX_SEATS, cleanName, emptyStats, signToken, verifyToken, type MatchCall, type MatchStats } from '../src/index';

const SECRET = 'test-secret-with-enough-length';

describe('signed tokens', () => {
  it('round-trips a payload, including non-ASCII names', async () => {
    const payload = { pid: 'p1', name: 'Jürgen 🃏', table: 'ABC123' };
    expect(await verifyToken(await signToken(payload, SECRET, 'ticket'), SECRET, 'ticket')).toEqual({ ...payload, typ: 'ticket' });
  });

  it('rejects a tampered payload, a wrong secret and garbage', async () => {
    const token = await signToken({ pid: 'p1' }, SECRET, 'session');
    const [, signature] = token.split('.');
    const forged = `${btoa(JSON.stringify({ pid: 'p2' })).replace(/=+$/, '')}.${signature}`;
    expect(await verifyToken(forged, SECRET, 'session')).toBeNull();
    expect(await verifyToken(token, 'another-secret-with-enough-length', 'session')).toBeNull();
    expect(await verifyToken('not a token', SECRET, 'session')).toBeNull();
    expect(await verifyToken(`${token}.extra`, SECRET, 'session')).toBeNull();
    expect(await verifyToken(null, SECRET, 'session')).toBeNull();
    expect(await verifyToken(token, SECRET, 'session')).not.toBeNull();
  });

  it('still accepts the largest result a table can report', async () => {
    // Four humans with session ids, the longest table id, every counter at its cap.
    const ids = Array.from({ length: MAX_SEATS }, () => crypto.randomUUID());
    const full = Object.fromEntries(Object.keys(emptyStats()).map((key) => [key, MATCH_STAT_MAX])) as unknown as MatchStats;
    const call: MatchCall = {
      kind: 'settle',
      matchId: crypto.randomUUID(),
      tableId: 'T'.repeat(32),
      bots: [],
      mode: 'friends',
      standings: ids,
      stats: Object.fromEntries(ids.map((id) => [id, full])),
    };
    const token = await signToken({ ...call, exp: 1_700_000_000 }, SECRET, 'match');
    expect(token.length).toBeLessThan(1800);
    expect(await verifyToken(token, SECRET, 'match', 0)).toMatchObject({ kind: 'settle', standings: ids });
  });

  it('honours the expiry', async () => {
    const now = 1_700_000_000_000;
    const token = await signToken({ pid: 'p1', exp: now / 1000 + 60 }, SECRET, 'ticket');
    expect(await verifyToken(token, SECRET, 'ticket', now)).not.toBeNull();
    expect(await verifyToken(token, SECRET, 'ticket', now + 61_000)).toBeNull();
  });

  it('never accepts a token of one kind as another', async () => {
    const ticket = await signToken({ pid: 'p1', exp: Date.now() / 1000 + 60 }, SECRET, 'ticket');
    expect(await verifyToken(ticket, SECRET, 'session')).toBeNull();
    expect(await verifyToken(ticket, SECRET, 'match')).toBeNull();
    // A payload cannot override its own kind.
    const sneaky = await signToken({ pid: 'p1', typ: 'session' }, SECRET, 'ticket');
    expect(await verifyToken(sneaky, SECRET, 'session')).toBeNull();
  });

  it('cleans display names', () => {
    expect(cleanName('  Vu   Minh  ')).toBe('Vu Minh');
    expect(cleanName('a\u0000b\u202Ec\u200B')).toBe('abc');
    expect(cleanName('')).toBe('Gast');
    expect(cleanName(42)).toBe('Gast');
    expect(Array.from(cleanName('🃏'.repeat(40)))).toHaveLength(16);
  });

  it('refuses short secrets', async () => {
    await expect(signToken({ a: 1 }, 'short', 'ticket')).rejects.toThrow();
  });
});
