import { NextResponse, type NextRequest } from 'next/server';
import { recordSoloMatch, refundMatch, settleMatch, startMatch } from '@tycoon/db';
import { cleanStats, cleanStatsRecord, verifyToken, type MatchCall, type MatchCallResult } from '@tycoon/protocol';
import { db, secret } from '../../../../lib/server';

/**
 * Called by the table server only. The body is a signed, short-lived token;
 * without the shared secret nobody can book a match. No call moves chips.
 */
export async function POST(request: NextRequest) {
  if (Number(request.headers.get('content-length') ?? 0) > 4000) {
    return NextResponse.json({ ok: false, error: 'tooLarge' } satisfies MatchCallResult, { status: 413 });
  }
  const call = await verifyToken<MatchCall & { exp?: number }>(await request.text(), secret(), 'match');
  if (!call || typeof call.exp !== 'number') {
    return NextResponse.json({ ok: false, error: 'unauthorized' } satisfies MatchCallResult, { status: 401 });
  }
  const database = await db();
  let result: MatchCallResult;
  if (call.kind === 'settle') {
    const mode = call.mode === undefined ? 'ranked' : call.mode;
    if (mode !== 'ranked' && mode !== 'friends') {
      return NextResponse.json({ ok: false, error: 'badMode' } satisfies MatchCallResult, { status: 400 });
    }
    // Stats only feed the goals: cleaned to known counters in 0..500 for players of this match, never a reason to refuse.
    const stats = cleanStatsRecord(call.stats, Array.isArray(call.standings) ? call.standings : []);
    // A current table server sends the match record along; an older one announced it with 'start'.
    let record = {};
    if (call.tableId !== undefined || call.bots !== undefined) {
      const bots = new Set(Array.isArray(call.bots) ? call.bots : []);
      const players = Array.isArray(call.standings) ? call.standings.map((id) => ({ id, bot: bots.has(id) })) : undefined;
      record = { tableId: call.tableId, players, mode };
    }
    const settled = await settleMatch(database, { matchId: call.matchId, standings: call.standings, stats, ...record });
    result = settled.ok ? { ok: true, rating: settled.rating } : settled;
  } else if (call.kind === 'start') {
    // Older table servers only. The match is recorded; the ante they still send is ignored.
    const mode = call.mode === undefined ? 'ranked' : call.mode;
    if (mode !== 'ranked' && mode !== 'friends') {
      return NextResponse.json({ ok: false, error: 'badMode' } satisfies MatchCallResult, { status: 400 });
    }
    result = await startMatch(database, { matchId: call.matchId, tableId: call.tableId, players: call.players, mode });
  } else if (call.kind === 'refund') {
    // Older table servers only.
    result = await refundMatch(database, call.matchId);
  } else if (call.kind === 'solo') {
    // Goals and season only; rating and the match counters stay as they are.
    const solo = await recordSoloMatch(database, {
      matchId: call.matchId,
      player: call.player,
      place: call.place,
      rounds: call.rounds,
      level: call.level,
      stats: cleanStats(call.stats),
    });
    result = solo.ok ? { ok: true } : { ok: false, error: solo.error };
  } else {
    result = { ok: false, error: 'unknownKind' };
  }
  return NextResponse.json(result);
}
