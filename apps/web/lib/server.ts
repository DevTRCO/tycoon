import path from 'node:path';
import type { NextRequest, NextResponse } from 'next/server';
import { createDb, type Db } from '@tycoon/db';
import { signToken, verifyToken, type SessionPayload } from '@tycoon/protocol';

const COOKIE = 'tycoon_session';
const SESSION_DAYS = 90;
/** The value from .env.example. It is public, so it must never protect a real deployment. */
const DEV_SECRET = 'local-dev-secret-do-not-use-online';

export function secret(): string {
  const value = process.env.TICKET_SECRET;
  if (!value || value.length < 16) throw new Error('TICKET_SECRET is missing or too short');
  if (process.env.NODE_ENV === 'production' && value === DEV_SECRET && process.env.ALLOW_DEV_SECRET !== '1') {
    throw new Error('TICKET_SECRET still has the public example value; set a long random one');
  }
  return value;
}

// One database handle per server process, also across dev hot reloads: createDb() caches
// per target and brings a cached handle up to date when a new migration was added meanwhile.
export function db(): Promise<Db> {
  return process.env.DATABASE_URL
    ? createDb({ url: process.env.DATABASE_URL })
    : createDb({ pgliteDir: process.env.PGLITE_DIR ?? path.join(process.cwd(), '.data', 'pglite') });
}

export async function readSession(request: NextRequest): Promise<SessionPayload | null> {
  const session = await verifyToken<SessionPayload>(request.cookies.get(COOKIE)?.value, secret(), 'session');
  return session && typeof session.pid === 'string' && session.pid ? session : null;
}

export async function writeSession(response: NextResponse, session: { pid: string; name: string }): Promise<void> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 24 * 60 * 60;
  response.cookies.set(COOKIE, await signToken({ ...session, exp }, secret(), 'session'), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

/**
 * True for requests a page of this site sent itself. Blocks cross-site form
 * posts, which would otherwise be able to replace a visitor's guest account.
 */
export function isSameOrigin(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === (request.headers.get('x-forwarded-host') ?? request.headers.get('host'));
  } catch {
    return false;
  }
}

/** True for a POST a page of this site sent itself with a JSON body. */
export function isJsonPost(request: NextRequest): boolean {
  return isSameOrigin(request) && Boolean(request.headers.get('content-type')?.startsWith('application/json'));
}
