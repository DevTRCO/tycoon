import { NextResponse, type NextRequest } from 'next/server';
import { ensureUser, refillIfBroke } from '@tycoon/db';
import { cleanName, db, readSession, writeSession } from '../../../lib/server';

/** Current account, or 401 if this browser has no guest session yet. */
export async function GET(request: NextRequest) {
  const session = await readSession(request);
  if (!session) return NextResponse.json({ error: 'noSession' }, { status: 401 });
  const database = await db();
  await ensureUser(database, { id: session.pid, name: session.name });
  const { granted, account } = await refillIfBroke(database, session.pid);
  return NextResponse.json({ account, refilled: granted });
}

/** Creates the guest session or renames the player. */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const existing = await readSession(request);
  const session = { pid: existing?.pid ?? crypto.randomUUID(), name: cleanName(body?.name) };
  const account = await ensureUser(await db(), { id: session.pid, name: session.name });
  const response = NextResponse.json({ account, refilled: false });
  await writeSession(response, session);
  return response;
}
