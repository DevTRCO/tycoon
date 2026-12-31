import { NextResponse, type NextRequest } from 'next/server';
import { equipItem } from '@tycoon/db';
import { fail, metaResponse, playerPost } from '../shared';

/** Equips the owned cosmetic `{ id }` in the slot of its kind. Characters are owned by everybody. */
export async function POST(request: NextRequest) {
  const who = await playerPost(request);
  if (who instanceof NextResponse) return who;
  const { database, pid, body } = who;
  if (typeof body.id !== 'string' || body.id.length > 64) return fail('badRequest', 400);
  const result = await equipItem(database, pid, body.id);
  if (!result.ok) return fail(result.error, result.error === 'notFound' ? 404 : 409);
  return metaResponse(database, pid);
}
