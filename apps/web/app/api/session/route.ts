import { NextResponse, type NextRequest } from 'next/server';
import { ensureUser, getLook, refillIfBroke, refundStaleMatches } from '@tycoon/db';
import { cleanName } from '@tycoon/protocol';
import { db, isSameOrigin, readSession, writeSession } from '../../../lib/server';

/** Current account, or 401 if this browser has no guest session yet. */
export async function GET(request: NextRequest) {
  const session = await readSession(request);
  if (!session) return NextResponse.json({ error: 'noSession' }, { status: 401 });
  const database = await db();
  await ensureUser(database, { id: session.pid, name: session.name });
  // Safety net: give antes back for matches whose table never reported a result.
  await refundStaleMatches(database).catch((error) => console.error('refundStaleMatches failed', error));
  const { granted, account } = await refillIfBroke(database, session.pid);
  return NextResponse.json({ account: { ...account, look: await getLook(database, session.pid) }, refilled: granted });
}

/** Creates the guest session or renames the player. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request) || !request.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const existing = await readSession(request);
  const session = { pid: existing?.pid ?? crypto.randomUUID(), name: cleanName(body?.name) };
  const database = await db();
  const account = await ensureUser(database, { id: session.pid, name: session.name });
  const response = NextResponse.json({
    account: { ...account, look: await getLook(database, session.pid) },
    refilled: false,
  });
  await writeSession(response, session);
  return response;
}
