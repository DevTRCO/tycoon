import { NextResponse, type NextRequest } from 'next/server';
import { claimDailyBonus, ensureUser } from '@tycoon/db';
import { db, readSession } from '../../../lib/server';

export async function POST(request: NextRequest) {
  const session = await readSession(request);
  if (!session) return NextResponse.json({ error: 'noSession' }, { status: 401 });
  const database = await db();
  await ensureUser(database, { id: session.pid, name: session.name });
  return NextResponse.json(await claimDailyBonus(database, session.pid));
}
