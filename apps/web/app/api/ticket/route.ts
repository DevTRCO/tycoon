import { NextResponse, type NextRequest } from 'next/server';
import { ensureUser, getLook } from '@tycoon/db';
import { TABLE_ID_PATTERN, signToken, type TicketPayload } from '@tycoon/protocol';
import { db, readSession, secret } from '../../../lib/server';

const TICKET_SECONDS = 60;

/** Short-lived proof of identity for one table; the table server verifies the signature. */
export async function GET(request: NextRequest) {
  const session = await readSession(request);
  if (!session) return NextResponse.json({ error: 'noSession' }, { status: 401 });
  const table = request.nextUrl.searchParams.get('table') ?? '';
  if (!TABLE_ID_PATTERN.test(table)) return NextResponse.json({ error: 'badTable' }, { status: 400 });
  const database = await db();
  const account = await ensureUser(database, { id: session.pid, name: session.name });
  const payload: TicketPayload = {
    pid: session.pid,
    name: session.name,
    table,
    chips: account.chips,
    look: await getLook(database, session.pid),
    exp: Math.floor(Date.now() / 1000) + TICKET_SECONDS,
  };
  return NextResponse.json({ ticket: await signToken(payload, secret(), 'ticket'), pid: session.pid });
}
