import { NextResponse, type NextRequest } from 'next/server';
import { holdemLeaderboard, leaderboard } from '@tycoon/db';
import { db, readSession } from '../../../lib/server';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await readSession(request);
  // Player ids stay on the server.
  if (request.nextUrl.searchParams.get('game') === 'holdem') {
    const rows = await holdemLeaderboard(await db(), 20);
    return NextResponse.json({
      game: 'holdem',
      rows: rows.map(({ id, ...row }) => ({ ...row, you: id === session?.pid })),
    });
  }
  const rows = await leaderboard(await db(), 20);
  return NextResponse.json({
    rows: rows.map(({ id, ...row }) => ({ ...row, you: id === session?.pid })),
  });
}
