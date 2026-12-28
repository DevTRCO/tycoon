import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../src/index';

const SECRET = 'test-secret-with-enough-length';

describe('signed tokens', () => {
  it('round-trips a payload, including non-ASCII names', async () => {
    const payload = { pid: 'p1', name: 'Jürgen 🃏', table: 'ABC123' };
    expect(await verifyToken(await signToken(payload, SECRET), SECRET)).toEqual(payload);
  });

  it('rejects a tampered payload, a wrong secret and garbage', async () => {
    const token = await signToken({ pid: 'p1' }, SECRET);
    const [, signature] = token.split('.');
    const forged = `${btoa(JSON.stringify({ pid: 'p2' })).replace(/=+$/, '')}.${signature}`;
    expect(await verifyToken(forged, SECRET)).toBeNull();
    expect(await verifyToken(token, 'another-secret-with-enough-length')).toBeNull();
    expect(await verifyToken('not a token', SECRET)).toBeNull();
    expect(await verifyToken(`${token}.extra`, SECRET)).toBeNull();
    expect(await verifyToken(null, SECRET)).toBeNull();
  });

  it('honours the expiry', async () => {
    const now = 1_700_000_000_000;
    const token = await signToken({ pid: 'p1', exp: now / 1000 + 60 }, SECRET);
    expect(await verifyToken(token, SECRET, now)).not.toBeNull();
    expect(await verifyToken(token, SECRET, now + 61_000)).toBeNull();
  });

  it('refuses short secrets', async () => {
    await expect(signToken({ a: 1 }, 'short')).rejects.toThrow();
  });
});
