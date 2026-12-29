import { NextResponse, type NextRequest } from 'next/server';
import { metaResponse, player } from './shared';

export const dynamic = 'force-dynamic';

/** Goals, season track, inventory and shop of the signed-in player. */
export async function GET(request: NextRequest) {
  const who = await player(request);
  if (who instanceof NextResponse) return who;
  return metaResponse(who.database, who.pid);
}
