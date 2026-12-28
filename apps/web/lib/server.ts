import path from 'node:path';
import type { NextRequest, NextResponse } from 'next/server';
import { createDb, type Db } from '@tycoon/db';
import { NAME_MAX_LENGTH, signToken, verifyToken, type SessionPayload } from '@tycoon/protocol';

const COOKIE = 'tycoon_session';
const SESSION_DAYS = 90;

export function secret(): string {
  const value = process.env.TICKET_SECRET;
  if (!value || value.length < 16) throw new Error('TICKET_SECRET is missing or too short');
  return value;
}

// One database handle per server process, also across dev hot reloads.
const globals = globalThis as { __tycoonDb?: Promise<Db> };
export function db(): Promise<Db> {
  globals.__tycoonDb ??= process.env.DATABASE_URL
    ? createDb({ url: process.env.DATABASE_URL })
    : createDb({ pgliteDir: process.env.PGLITE_DIR ?? path.join(process.cwd(), '.data', 'pglite') });
  return globals.__tycoonDb;
}

export function cleanName(name: unknown): string {
  return (typeof name === 'string' ? name : '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX_LENGTH) || 'Gast';
}

export async function readSession(request: NextRequest): Promise<SessionPayload | null> {
  const session = await verifyToken<SessionPayload>(request.cookies.get(COOKIE)?.value, secret());
  return session && typeof session.pid === 'string' && session.pid ? session : null;
}

export async function writeSession(response: NextResponse, session: SessionPayload): Promise<void> {
  response.cookies.set(COOKIE, await signToken(session, secret()), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}
