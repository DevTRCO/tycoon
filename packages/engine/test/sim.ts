import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  applyAction,
  chooseUltraAction,
  createMatch,
  setUltraBudget,
  ULTRA_TUNE,
  observeHabits,
  type UltraHabits,
  standings,
  startNextRound,
  type Action,
  type MatchState,
  type Rng,
  type Rules,
} from '../src/index';
import { chooseHumanAction, type HumanStyle } from './humans';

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

/**
 * Who sits where. 'fair' is the stand-in for a human: it sees only its own hand and counts cards.
 * 'ultra' seats are the table's computer players: one team that sees every hand.
 */
export type Seat = 'fair' | 'ultra' | 'probe' | 'patient' | 'counter' | 'oracle' | 'mixed' | 'adaptive' | 'exploiter';
/**
 * 'probe' plays exactly like 'fair' and is only counted apart: one seat of a table of four fair players.
 * 'patient', 'counter' and 'oracle' are the other human stand-ins (see humans.ts); a 'mixed' seat is one
 * of fair, patient and counter, drawn per match from the seed. An 'adaptive' seat changes its style
 * during the match: fair in the first round and patient after it, or the other way round (by seed).
 */
const KINDS: Seat[] = ['fair', 'patient', 'counter', 'mixed', 'adaptive', 'oracle', 'exploiter', 'ultra', 'probe'];
const MIX: HumanStyle[] = ['fair', 'patient', 'counter'];

/** The style a seat plays in this round of this match. */
export function styleOf(seat: Seat, seed: number, index: number, round = 1): HumanStyle {
  const draw = ((Math.imul(seed + 1, 2654435761) + Math.imul(index + 1, 40503)) >>> 7);
  if (seat === 'mixed') return MIX[draw % MIX.length]!;
  if (seat === 'adaptive') return (draw % 2 === 0) === (round === 1) ? 'fair' : 'patient';
  return seat === 'probe' || seat === 'ultra' ? 'fair' : seat;
}

export interface MatchLog {
  /** Final standing, best first. */
  standings: string[];
  /** Placement of every round. */
  rounds: string[][];
}

/** Measurement switch: the humans of the table do not play on each other's piles. */
export const FRIENDS = { on: false };

/** Milliseconds per ultra decision, collected when a sink is passed. */
export type Timings = number[];

export function seatAction(
  state: MatchState,
  actor: string,
  seats: Record<string, Seat>,
  timings?: Timings,
  seed = 0,
  habits?: UltraHabits,
): Action | null {
  const ids = Object.keys(seats);
  if (seats[actor] !== 'ultra') {
    const style = styleOf(seats[actor]!, seed, ids.indexOf(actor), state.round);
    const action = chooseHumanAction(style, state, actor, ids.filter((id) => seats[id] === 'ultra'), habits);
    // Friends: a human lets the pile of another human stand unless the play would be their last.
    const pile = state.phase === 'play' ? state.pile : null;
    if (FRIENDS.on && action?.type === 'play' && pile && pile.by !== actor && seats[pile.by] !== 'ultra') {
      if (action.cardIds.length < state.hands[actor]!.length) return { type: 'pass', player: actor };
    }
    return action;
  }
  const table = { bots: ids.filter((id) => seats[id] === 'ultra'), humans: ids.filter((id) => seats[id] !== 'ultra'), habits };
  if (!timings) return chooseUltraAction(state, actor, table);
  const t0 = performance.now();
  const action = chooseUltraAction(state, actor, table);
  timings.push(performance.now() - t0);
  return action;
}

/** Plays one whole match and returns the final standing and every round's placement. */
export function playMatch(
  seats: Record<string, Seat>,
  seed: number,
  rounds = 3,
  rules: Partial<Rules> = {},
  timings?: Timings,
  watch?: (state: MatchState, action: Action) => void,
): MatchLog {
  const rng = seeded(seed);
  let state = createMatch({ players: Object.keys(seats), rules: { rounds, ...rules } }, rng);
  // What the table server keeps per human: how they have answered piles so far.
  let habits: UltraHabits = {};
  const humanIds = Object.keys(seats).filter((id) => seats[id] !== 'ultra');
  for (let step = 0; step < 5000; step++) {
    if (state.phase === 'matchEnd') return { standings: standings(state), rounds: state.history };
    if (state.phase === 'roundEnd') {
      const next = startNextRound(state, rng);
      if (!next.ok) throw new Error(next.error);
      state = next.state;
      continue;
    }
    const actor = state.phase === 'play' ? state.turn! : state.pendingGives[0]!.from;
    const action = seatAction(state, actor, seats, timings, seed, habits);
    if (!action) throw new Error(`${seats[actor]} seat ${actor} has no action`);
    watch?.(state, action);
    if (seats[actor] !== 'ultra') habits = observeHabits(habits, state, action, humanIds);
    const result = applyAction(state, action);
    if (!result.ok) throw new Error(`illegal action (${seats[actor]}, seed ${seed}): ${result.error} ${JSON.stringify(action)}`);
    state = result.state;
  }
  throw new Error('match did not end');
}

export interface Tally {
  matches: number;
  /** [seat kind][place 0..n-1]: how often a seat of that kind ended the match there. */
  match: Record<Seat, number[]>;
  /** The same per round. */
  round: Record<Seat, number[]>;
  /** Matches won by a seat of that kind. */
  winner: Record<Seat, number>;
  /** Histogram of ultra decision times in steps of 0.05 ms (last bin: everything above). */
  timeBins: number[];
  timeSum: number;
  timeMax: number;
  decisions: number;
}

const BIN_MS = 0.05;
const BINS = 2000;

function emptyTally(n: number): Tally {
  const zero = () => Array.from({ length: n }, () => 0);
  return {
    matches: 0,
    match: Object.fromEntries(KINDS.map((k) => [k, zero()])) as Record<Seat, number[]>,
    round: Object.fromEntries(KINDS.map((k) => [k, zero()])) as Record<Seat, number[]>,
    winner: Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Seat, number>,
    timeBins: Array.from({ length: BINS }, () => 0),
    timeSum: 0,
    timeMax: 0,
    decisions: 0,
  };
}

/** Seeded matches with the lineup rotating round the table, so every kind sits in every seat. */
export function tally(lineup: Seat[], matches: number, seed = 1, shard = 0, shards = 1, timed = false): Tally {
  const out = emptyTally(lineup.length);
  for (let m = shard; m < matches; m += shards) {
    const seats: Record<string, Seat> = {};
    lineup.forEach((_, i) => (seats[`p${i}`] = lineup[(i + m) % lineup.length]!));
    const timings: Timings | undefined = timed ? [] : undefined;
    const log = playMatch(seats, seed * 100_003 + m, 3, {}, timings);
    out.matches++;
    log.standings.forEach((id, place) => out.match[seats[id]!][place]!++);
    out.winner[seats[log.standings[0]!]!]++;
    for (const placement of log.rounds) placement.forEach((id, place) => out.round[seats[id]!][place]!++);
    for (const ms of timings ?? []) {
      out.timeBins[Math.min(BINS - 1, Math.floor(ms / BIN_MS))]!++;
      out.timeSum += ms;
      if (ms > out.timeMax) out.timeMax = ms;
      out.decisions++;
    }
  }
  return out;
}

function merge(parts: Tally[]): Tally {
  const out = emptyTally(parts[0]!.match.fair.length);
  for (const p of parts) {
    out.matches += p.matches;
    for (const kind of KINDS) {
      p.match[kind].forEach((v, i) => (out.match[kind][i]! += v));
      p.round[kind].forEach((v, i) => (out.round[kind][i]! += v));
      out.winner[kind] += p.winner[kind];
    }
    p.timeBins.forEach((v, i) => (out.timeBins[i]! += v));
    out.timeSum += p.timeSum;
    out.timeMax = Math.max(out.timeMax, p.timeMax);
    out.decisions += p.decisions;
  }
  return out;
}

const pct = (x: number, of: number) => `${((100 * x) / Math.max(1, of)).toFixed(1)}%`;

export function describe(lineup: Seat[], t: Tally): string {
  const lines: string[] = [];
  const count = (kind: Seat) => lineup.filter((s) => s === kind).length;
  lines.push(`lineup ${lineup.join(',')}  matches ${t.matches}`);
  for (const kind of KINDS) {
    if (count(kind) === 0) continue;
    const perMatch = t.matches * count(kind);
    if (!t.match[kind]) continue;
    const perRound = t.round[kind].reduce((x, y) => x + y, 0);
    const avg = (row: number[], of: number) => (row.reduce((sum, v, i) => sum + v * (i + 1), 0) / Math.max(1, of)).toFixed(2);
    lines.push(
      `  ${kind} x${count(kind)}  match place 1/2/3/4: ${t.match[kind].map((v) => pct(v, perMatch)).join(' ')}  avg ${avg(t.match[kind], perMatch)}` +
        `  wins the match: ${pct(t.winner[kind], t.matches)}`,
    );
    lines.push(`             round place 1/2/3/4: ${t.round[kind].map((v) => pct(v, perRound)).join(' ')}  avg ${avg(t.round[kind], perRound)}`);
  }
  if (t.decisions > 0) {
    const at = (q: number) => {
      let seen = 0;
      for (let i = 0; i < BINS; i++) {
        seen += t.timeBins[i]!;
        if (seen >= q * t.decisions) return ((i + 1) * BIN_MS).toFixed(2);
      }
      return 'n/a';
    };
    const over = (ms: number) => t.timeBins.slice(Math.round(ms / BIN_MS)).reduce((x, y) => x + y, 0);
    lines.push(`  ultra decisions over 5 ms: ${over(5)}, over 10 ms: ${over(10)}, over 20 ms: ${over(20)}`);
    lines.push(
      `  ultra decisions ${t.decisions}: mean ${(t.timeSum / t.decisions).toFixed(3)} ms, p50 ${at(0.5)}, p90 ${at(0.9)}, p99 ${at(0.99)}, p99.9 ${at(0.999)}, max ${t.timeMax.toFixed(2)} ms`,
    );
  }
  return lines.join('\n');
}

// Command line: npx tsx packages/engine/test/sim.ts <lineup: f fair, t patient, c counter, m mixed, a adaptive, o oracle, u ultra, p probe, e.g. fuuu> <matches> [seed] [--time]
// Splits the matches over four processes; a shard runs with --shard=i/n and prints its tally as JSON.
const self = fileURLToPath(import.meta.url);
if (process.argv[1] === self) {
  const args = process.argv.slice(2);
  const flags = args.filter((x) => x.startsWith('--'));
  const [lineupArg = 'fuuu', matchesArg = '2000', seedArg = '1'] = args.filter((x) => !x.startsWith('--'));
  const LETTERS: Record<string, Seat> = { f: 'fair', u: 'ultra', p: 'probe', t: 'patient', c: 'counter', o: 'oracle', m: 'mixed', a: 'adaptive', x: 'exploiter' };
  const lineup = [...lineupArg].map((ch): Seat => LETTERS[ch] ?? 'fair');
  const matches = Number(matchesArg);
  const seed = Number(seedArg);
  const timed = flags.includes('--time');
  const budgetFlag = flags.find((x) => x.startsWith('--budget='));
  if (budgetFlag) setUltraBudget(Number(budgetFlag.slice(9)));
  // --tune=fixed:0,friends:0,team:0 is the bot before it read its opponents (see ULTRA_TUNE).
  const tuneFlag = flags.find((x) => x.startsWith('--tune='));
  if (tuneFlag) {
    for (const part of tuneFlag.slice(7).split(',')) {
      const [key, value] = part.split(':');
      (ULTRA_TUNE as Record<string, number>)[key!] = Number(value);
    }
  }
  if (flags.includes('--friends')) FRIENDS.on = true;
  const shardFlag = flags.find((x) => x.startsWith('--shard='));
  if (shardFlag) {
    const [i, n] = shardFlag.slice(8).split('/').map(Number);
    process.stdout.write(JSON.stringify(tally(lineup, matches, seed, i!, n!, timed)));
  } else {
    const jobs = Number(flags.find((x) => x.startsWith('--jobs='))?.slice(7) ?? 4);
    const runs = Array.from(
      { length: jobs },
      (_, i) =>
        new Promise<Tally>((resolve, reject) => {
          const child = spawn(process.execPath, [...process.execArgv, self, ...args, `--shard=${i}/${jobs}`], {
            stdio: ['ignore', 'pipe', 'inherit'],
          });
          let text = '';
          child.stdout.on('data', (chunk) => (text += chunk));
          child.on('close', (code) => (code === 0 ? resolve(JSON.parse(text) as Tally) : reject(new Error(`shard ${i} failed`))));
        }),
    );
    Promise.all(runs).then((parts) => {
      const t = merge(parts);
      if (!flags.includes('--brief')) return console.log(describe(lineup, t));
      // One line: how often a human finishes a round first, how often a bot wins the match.
      const rounds = t.round.ultra.reduce((x, y) => x + y, 0) / Math.max(1, lineup.filter((x) => x === 'ultra').length);
      const humanFirst = rounds - t.round.ultra[0]!;
      const humanLast = rounds - t.round.ultra[lineup.length - 1]!;
      console.log(
        `${lineupArg} n=${t.matches}  human first in round ${pct(humanFirst, rounds)}  human last in round ${pct(humanLast, rounds)}  bots win match ${pct(t.winner.ultra, t.matches)}` +
          (t.decisions ? `  mean ${(t.timeSum / t.decisions).toFixed(2)} ms max ${t.timeMax.toFixed(1)}` : ''),
      );
    });
  }
}
