import { NextResponse, type NextRequest } from 'next/server';
import { claimGoal, claimSeasonStep } from '@tycoon/db';
import { fail, metaResponse, playerPost } from '../shared';

/** Claims a finished goal `{ kind: 'goal', id }` or a reached season step `{ kind: 'season', index }`. */
export async function POST(request: NextRequest) {
  const who = await playerPost(request);
  if (who instanceof NextResponse) return who;
  const { database, pid, body } = who;
  if (body.kind === 'goal' && typeof body.id === 'string' && body.id.length <= 64) {
    const result = await claimGoal(database, pid, body.id);
    if (!result.ok) return fail(result.error, result.error === 'notFound' ? 404 : 409);
  } else if (body.kind === 'season' && typeof body.index === 'number' && Number.isInteger(body.index)) {
    const result = await claimSeasonStep(database, pid, body.index);
    if (!result.ok) return fail(result.error, result.error === 'notFound' ? 404 : 409);
  } else {
    return fail('badRequest', 400);
  }
  return metaResponse(database, pid);
}
