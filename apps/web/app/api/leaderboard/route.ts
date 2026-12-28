import { NextResponse, type NextRequest } from 'next/server';
import { leaderboard } from '@tycoon/db';
import { db, readSession } from '../../../lib/server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await readSession(request);
  const rows = await leaderboard(await db(), 20);
  // Player ids stay on the server.
  return NextResponse.json({
    rows: rows.map(({ id, ...row }) => ({ ...row, you: id === session?.pid })),
  });
}
