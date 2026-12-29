import { NextResponse, type NextRequest } from 'next/server';
import { ensureUser, getMeta, type Db } from '@tycoon/db';
import type { MetaError, MetaView } from '@tycoon/protocol';
import { db, isJsonPost, readSession } from '../../../lib/server';

export const fail = (error: MetaError, status: number) => NextResponse.json({ error }, { status });

/** The signed-in player's account (created if this is its first call) and the database. */
export async function player(request: NextRequest): Promise<{ database: Db; pid: string } | NextResponse> {
  const session = await readSession(request);
  if (!session) return fail('noSession', 401);
  const database = await db();
  await ensureUser(database, { id: session.pid, name: session.name });
  return { database, pid: session.pid };
}

/** Same, for the POST routes: same origin and a JSON object as body. */
export async function playerPost(
  request: NextRequest,
): Promise<{ database: Db; pid: string; body: Record<string, unknown> } | NextResponse> {
  if (!isJsonPost(request)) return fail('forbidden', 403);
  if (Number(request.headers.get('content-length') ?? 0) > 1000) return fail('badRequest', 400);
  const who = await player(request);
  if (who instanceof NextResponse) return who;
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('badRequest', 400);
  return { ...who, body: body as Record<string, unknown> };
}

export async function metaResponse(database: Db, pid: string): Promise<NextResponse> {
  const meta: MetaView | null = await getMeta(database, pid);
  return meta ? NextResponse.json(meta) : fail('noSession', 401);
}
