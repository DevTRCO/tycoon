import { NextResponse, type NextRequest } from 'next/server';
import { ensureUser, equipItem, getLook, refundStaleMatches } from '@tycoon/db';
import { cleanCharacter, cleanName } from '@tycoon/protocol';
import { db, isSameOrigin, readSession, writeSession } from '../../../lib/server';

/** Current account, or 401 if this browser has no guest session yet. */
export async function GET(request: NextRequest) {
  const session = await readSession(request);
  if (!session) return NextResponse.json({ error: 'noSession' }, { status: 401 });
  const database = await db();
  // Safety net for matches from when chips were wagered: give antes back if their table never reported a result.
  await refundStaleMatches(database).catch((error) => console.error('refundStaleMatches failed', error));
  const account = await ensureUser(database, { id: session.pid, name: session.name });
  return NextResponse.json({ account: { ...account, look: await getLook(database, session.pid) } });
}

/** Creates the guest session or renames the player. With `avatar` (a character id) the player also becomes that character. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request) || !request.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as { name?: unknown; avatar?: unknown } | null;
  const existing = await readSession(request);
  const session = { pid: existing?.pid ?? crypto.randomUUID(), name: cleanName(body?.name) };
  const database = await db();
  const account = await ensureUser(database, { id: session.pid, name: session.name });
  const character = cleanCharacter(body?.avatar);
  if (character) await equipItem(database, session.pid, character);
  const response = NextResponse.json({ account: { ...account, look: await getLook(database, session.pid) } });
  await writeSession(response, session);
  return response;
}
