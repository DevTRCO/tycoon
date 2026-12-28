import { NextResponse, type NextRequest } from 'next/server';
import { claimDailyBonus, ensureUser } from '@tycoon/db';
import { db, isSameOrigin, readSession } from '../../../lib/server';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const session = await readSession(request);
  if (!session) return NextResponse.json({ error: 'noSession' }, { status: 401 });
  const database = await db();
  await ensureUser(database, { id: session.pid, name: session.name });
  return NextResponse.json(await claimDailyBonus(database, session.pid));
}
