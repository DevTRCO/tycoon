import {
  applyAction,
  chooseBotAction,
  createMatch,
  standings,
  startNextRound,
  type BotLevel,
  type Rng,
  type Rules,
} from '../src/index';

export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Plays one whole match between bots and returns the final standing (best first). */
export function playMatch(
  levels: Record<string, BotLevel>,
  seed: number,
  rounds = 3,
  rules: Partial<Rules> = {},
): string[] {
  const rng = seeded(seed);
  let state = createMatch({ players: Object.keys(levels), rules: { rounds, ...rules } }, rng);
  for (let step = 0; step < 5000; step++) {
    if (state.phase === 'matchEnd') return standings(state);
    if (state.phase === 'roundEnd') {
      const next = startNextRound(state, rng);
      if (!next.ok) throw new Error(next.error);
      state = next.state;
      continue;
    }
    const actor = state.phase === 'play' ? state.turn! : state.pendingGives[0]!.from;
    const action = chooseBotAction(state, actor, levels[actor]);
    if (!action) throw new Error(`bot ${actor} has no action`);
    const result = applyAction(state, action);
    if (!result.ok) throw new Error(`illegal bot action (${levels[actor]}): ${result.error} ${JSON.stringify(action)}`);
    state = result.state;
  }
  throw new Error('match did not end');
}

/** Average final place (1 = best) per level over `matches` seeded matches with rotating seats. */
export function averagePlacement(lineup: BotLevel[], matches: number, seed = 1): Record<string, number> {
  const sum: Record<string, number> = {};
  const n: Record<string, number> = {};
  for (let m = 0; m < matches; m++) {
    const levels: Record<string, BotLevel> = {};
    lineup.forEach((_, i) => (levels[`p${i}`] = lineup[(i + m) % lineup.length]!));
    playMatch(levels, seed * 100_003 + m).forEach((id, place) => {
      const level = levels[id]!;
      sum[level] = (sum[level] ?? 0) + place + 1;
      n[level] = (n[level] ?? 0) + 1;
    });
  }
  return Object.fromEntries(Object.keys(sum).map((level) => [level, sum[level]! / n[level]!]));
}
