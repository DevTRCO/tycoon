import { isJoker, isWheel } from './cards';
import { JOKER_RANK, WHEEL_RANK, type Action, type Card, type MatchState, type PlayerId } from './types';

/**
 * The computer players of the table. They are a team and they play with open cards: every
 * decision is searched over the real hands of all players (the deal itself stays fair).
 *
 * Aim, in this order: no human wins the match (last round only), a bot finishes the round
 * first, the humans finish as low as possible. Which bot wins does not matter.
 *
 * Method: every move of the bot is played out to the end of the round over the true hands by a
 * fast playout policy, then the search goes deeper move by move. Only the bots' own moves branch
 * (the team picks its best line together); a human is expected to play in their own style. A
 * search that lets the humans answer perfectly as well was measured and plays far worse: it gives
 * up lines that only a human who sees all cards could refute. The work is bounded by a fixed
 * number of simulated moves, never by a clock, so a state always yields the same action.
 *
 * The style is what decides most games. A plan made for a player who spends their strong cards
 * loses to one who keeps them for the end, and the other way round: measured, the right picture of
 * the opponent halves how often a human finishes a round first. So the bots keep several pictures
 * of a human (`STYLES`), score each against what the player really does (`observeHabits`, fed by
 * the table), and search against the one or two that fit best, each weighted by its fit. They also
 * notice humans who do not play on each other's piles.
 */
export interface UltraSeats {
  /** The table's computer players: one team. */
  bots: PlayerId[];
  /** The humans they play against. Anybody in neither list (a seat somebody left) is ignored. */
  humans: PlayerId[];
  /** What each human has shown of their style so far (see `observeHabits`); absent: nothing known. */
  habits?: UltraHabits;
}

/**
 * How well each of the bots' pictures of a human player (`STYLES`) has matched what that player
 * really did lately: one number per style, counted only on moves where the styles disagree.
 * Two more numbers follow: how often the player took and how often they let stand the pile of
 * another human that a cheap group of theirs would have beaten (friends do not fight each other).
 * Old observations fade, so a change of style shows within a round.
 */
export type UltraHabits = Record<PlayerId, number[]>;

// ---------------------------------------------------------------------------
// Compact position: one Int8Array, copied with a single call.

const J = 13; // jokers (ranks 3..15 are 0..12)
const W = 14; // Wheels
const S3F = 15; // holds the 3 of spades
const EIGHT = 5;
const STRIDE = 16;
const MAXP = 5;
const SIZE = MAXP * STRIDE;
const OUT = SIZE + MAXP; // 0 playing, 1 finished, 2 bankrupt
const ORD = OUT + MAXP;
const NFIN = ORD + MAXP;
const ACT = NFIN + 1;
const TURN = ACT + 1;
const PC = TURN + 1; // cards in the pile's set, 0 = lead
const PR = PC + 1;
const BY = PR + 1;
const PAS = BY + 1;
const REV = PAS + 1;
const DONE = REV + 1;
const LEN = DONE + 1;

type Pos = Int8Array;

const PASS = 0;
const mv = (r: number, n: number, j: number): number => (r + 1) | (n << 4) | (j << 7);

// Fixed for the decision at hand.
let N = 4;
const ROLE = new Int8Array(MAXP); // 1 bot, 0 human, 2 neither
const BASE = new Int32Array(MAXP);
let R_REV = true;
let R_EIGHT = true;
let R_S3 = true;
let R_BANK = true;
let TYC = -1;
let FINAL = false;
let nodes = 0;
let budget = 0;
let aborted = false;
let rolled = false;
/** The style each seat is expected to play in the pass at hand (see `play`); -1 for the bots. */
const HOLD = new Int16Array(MAXP);
/** Style: the fair player of bot.ts, who also plays for a human who is away. */
const BOOK = 64;
/** Style: sheds the weakest cards that answer a pile, as the bots' own playout does. */
const SHED = 128;
/** Added to a style: never plays on a pile of another human unless that goes out. */
const FRIEND = 32;
/**
 * The pictures the bots have of a human, as arguments of `play`. In this order: sheds the weakest,
 * holds everything back, holds back until its strong cards cover its weak ones, the fair player,
 * holds nothing back, holds strong cards but breaks sets, keeps sets but spends strong cards,
 * holds back only while the hand is long. `UltraHabits` stores one score per entry, in this
 * order: add new styles at the end.
 */
const STYLES = [SHED, 15, 31, BOOK, 0, 3, 12, 5];
/** What a style counts for before anything was seen of the player. */
const PRIOR = [1, 1, 0.5, 0.5, 0, 0, 0, 0];
/** The likely styles of each human: up to two, with their weights. */
const LIKELY = new Int8Array(MAXP * 2);
const LIKELY_W = new Float64Array(MAXP * 2);
const FRIENDLY = new Int16Array(MAXP);
/**
 * Tuning, changed for measurements only. `prior`: how many observations the assumptions about an
 * unknown human count for; `close`: a second style gets a search of its own when it scores at least
 * this share of the best; `fade`: what an observation keeps when the next one comes in; `fixed`: -1
 * for the habits, otherwise the index of the one style everybody is taken to play; `friends`: 0 to
 * ignore humans who spare each other; `team`: 0 for a playout in which the bots fight each other.
 * With fixed 0, friends 0 and team 0 the bots play as they did before they read their opponents.
 */
export const ULTRA_TUNE = { prior: 0.5, close: 0.6, fade: 0.9, fixed: -1, friends: 1, team: 1 };

/** Simulated moves one decision may spend; the first pass over the root moves always completes. */
export let ULTRA_BUDGET = 10000;
/** For measurements only. */
export function setUltraBudget(value: number): void {
  ULTRA_BUDGET = value;
}
const MAX_PLY = 48;
/** Hands up to this size are checked for a way out nobody can stop. */
const SURE_MAX = 9;
const MAX_MOVES = 64;
const stack: Pos[] = Array.from({ length: MAX_PLY + 2 }, () => new Int8Array(LEN));
const moveBuf: Int16Array[] = Array.from({ length: MAX_PLY + 2 }, () => new Int16Array(MAX_MOVES));
const scratch: Pos = new Int8Array(LEN);
const PLACES = new Int8Array(MAXP);

function nextActive(a: Pos, after: number): number {
  for (let step = 1; step <= N; step++) {
    const q = (after + step) % N;
    if (a[OUT + q] === 0) return q;
  }
  return after;
}

function apply(a: Pos, m: number): void {
  nodes++;
  const p = a[TURN]!;
  if (m === PASS) {
    const passes = (a[PAS] = a[PAS]! + 1);
    const by = a[BY]!;
    const ownerActive = a[OUT + by] === 0;
    if (passes >= a[ACT]! - (ownerActive ? 1 : 0)) {
      a[PC] = 0;
      a[PAS] = 0;
      a[TURN] = ownerActive ? by : nextActive(a, by);
    } else {
      a[TURN] = nextActive(a, p);
    }
    return;
  }
  const r = (m & 15) - 1;
  const n = (m >> 4) & 7;
  const j = m >> 7;
  const base = p * STRIDE;
  let stop = false;
  if (r === W) {
    a[base + W] = a[base + W]! - 1;
    stop = true;
  } else if (r === J) {
    a[base + J] = a[base + J]! - n;
  } else {
    const nat = n - j;
    if (r === 0 && a[base + S3F] === 1) {
      if (a[PC] === 1 && a[PR] === J) {
        a[base + S3F] = 0;
        stop = true;
      } else if (nat === a[base]) {
        a[base + S3F] = 0;
      }
    }
    a[base + r] = a[base + r]! - nat;
    if (j > 0) a[base + J] = a[base + J]! - j;
    if (r === EIGHT && R_EIGHT) stop = true;
    if (n === 4 && R_REV) a[REV] = a[REV]! ^ 1;
  }
  const left = (a[SIZE + p] = a[SIZE + p]! - n);
  a[PC] = n;
  a[PR] = r;
  a[BY] = p;
  a[PAS] = 0;
  if (left === 0) {
    a[ORD + a[NFIN]!] = p;
    a[NFIN] = a[NFIN]! + 1;
    a[OUT + p] = 1;
    a[ACT] = a[ACT]! - 1;
    if (R_BANK && a[NFIN] === 1 && TYC >= 0 && TYC !== p && a[OUT + TYC] === 0) {
      a[OUT + TYC] = 2;
      a[SIZE + TYC] = 0;
      a.fill(0, TYC * STRIDE, TYC * STRIDE + STRIDE);
      a[ACT] = a[ACT]! - 1;
    }
    if (a[ACT]! <= 1) {
      a[DONE] = 1;
      return;
    }
  }
  if (stop) {
    a[PC] = 0;
    a[TURN] = a[OUT + p] === 0 ? p : nextActive(a, p);
  } else {
    a[TURN] = nextActive(a, p);
  }
}

/** Every distinct move of the player to act; jokers fill a set only as far as needed. */
function gen(a: Pos, buf: Int16Array): number {
  const p = a[TURN]!;
  const base = p * STRIDE;
  const jk = a[base + J]!;
  const pc = a[PC]!;
  let k = 0;
  if (pc === 0) {
    for (let r = 0; r < 13; r++) {
      const c = a[base + r]!;
      if (c === 0) continue;
      const max = c + jk < 4 ? c + jk : 4;
      for (let n = 1; n <= max; n++) buf[k++] = mv(r, n, n > c ? n - c : 0);
    }
    for (let n = 1; n <= jk; n++) buf[k++] = mv(J, n, 0);
  } else {
    const pr = a[PR]!;
    if (pr !== J) {
      const rev = a[REV] === 1;
      for (let r = 0; r < 13; r++) {
        const c = a[base + r]!;
        if (c === 0 || c + jk < pc) continue;
        if (rev ? r < pr : r > pr) buf[k++] = mv(r, pc, pc > c ? pc - c : 0);
      }
      if (jk >= pc) buf[k++] = mv(J, pc, 0);
    } else if (pc === 1 && R_S3 && a[base + S3F] === 1) {
      buf[k++] = mv(0, 1, 0);
    }
    buf[k++] = PASS;
  }
  if (a[base + W]! > 0) buf[k++] = mv(W, 1, 0);
  return k;
}

// ---------------------------------------------------------------------------
// What the round is worth to the bots once it is over

function utility(a: Pos): number {
  let k = 0;
  for (let i = 0; i < a[NFIN]!; i++) PLACES[k++] = a[ORD + i]!;
  for (let p = 0; p < N; p++) if (a[OUT + p] === 0) PLACES[k++] = p;
  for (let p = 0; p < N; p++) if (a[OUT + p] === 2) PLACES[k++] = p;

  let u = ROLE[PLACES[0]!] !== 0 ? 1000 : 0;
  let bestBot = -1;
  let bestHuman = -1;
  let winner = -1;
  let top = -1;
  for (let i = 0; i < N; i++) {
    const p = PLACES[i]!;
    const score = BASE[p]! + (N - 1 - i);
    if (ROLE[p] === 0) {
      u += 100 * i;
      if (score > bestHuman) bestHuman = score;
    } else if (ROLE[p] === 1 && score > bestBot) {
      bestBot = score;
    }
    // Ties in the match go to the better place of the last round.
    if (score > top) {
      top = score;
      winner = p;
    }
  }
  if (FINAL && ROLE[winner] !== 0) u += 10000;
  // Points gathered on one bot are what beats a human in the final standings.
  const margin = bestBot - bestHuman;
  u += 10 * (margin > 9 ? 9 : margin < -9 ? -9 : margin);
  return u;
}

// ---------------------------------------------------------------------------
// Playout policy

function humansPlaying(a: Pos): boolean {
  for (let q = 0; q < N; q++) if (ROLE[q] === 0 && a[OUT + q] === 0) return true;
  return false;
}

/** Nobody else still playing can answer a pile of `n` cards of rank `r` (the Wheel aside). */
function control(a: Pos, me: number, n: number, r: number, rev: boolean): boolean {
  if (r === EIGHT && R_EIGHT) return true;
  for (let q = 0; q < N; q++) {
    if (q === me || a[OUT + q] !== 0 || a[SIZE + q]! < n) continue;
    const base = q * STRIDE;
    if (r === J) {
      if (n === 1 && R_S3 && a[base + S3F] === 1) return false;
      continue;
    }
    const jk = a[base + J]!;
    if (jk >= n) return false;
    if (rev) {
      for (let x = r - 1; x >= 0; x--) {
        const c = a[base + x]!;
        if (c > 0 && c + jk >= n) return false;
      }
    } else {
      for (let x = r + 1; x < 13; x++) {
        const c = a[base + x]!;
        if (c > 0 && c + jk >= n) return false;
      }
    }
  }
  return true;
}

/**
 * Groups of the hand that are not sure to win their trick, less one for a Wheel (it brings the
 * lead back once). At most one: the hand goes out from the lead and nobody can stop it.
 * A four of a kind would turn the order around, so such a hand is never called sure.
 */
function losers(a: Pos, p: number, rev: boolean): number {
  const base = p * STRIDE;
  let open = 0;
  for (let r = 0; r < 13; r++) {
    const c = a[base + r]!;
    if (c === 0) continue;
    if (c === 4 && R_REV) return 99;
    if (!control(a, p, c, r, rev)) open++;
  }
  const jk = a[base + J]!;
  if (jk > 0 && !control(a, p, jk, J, rev)) open++;
  return open - a[base + W]!;
}

/**
 * The playout policy, the same for every seat: shed the weakest group, keep strong cards for late,
 * and run the hand out as soon as nobody can stop it. The teamwork is the search's job.
 */
/** The hand's sure tricks (and the Wheel) are at least as many as its groups that are not. */
function covered(a: Pos, p: number, rev: boolean): boolean {
  const base = p * STRIDE;
  let open = 0;
  let sure = a[base + J]! > 0 ? 1 : 0;
  for (let r = 0; r < 13; r++) {
    const c = a[base + r]!;
    if (c === 0) continue;
    if (control(a, p, c, r, rev)) sure++;
    else open++;
  }
  return sure >= open;
}

/** No human still playing can answer a pile of `n` cards of rank `r` (the Wheel aside). */
function humanStuck(a: Pos, n: number, r: number, rev: boolean): boolean {
  for (let q = 0; q < N; q++) {
    if (ROLE[q] !== 0 || a[OUT + q] !== 0 || a[SIZE + q]! < n) continue;
    const base = q * STRIDE;
    if (r === J) {
      if (n === 1 && R_S3 && a[base + S3F] === 1) return false;
      continue;
    }
    const jk = a[base + J]!;
    if (jk >= n) return false;
    if (rev) {
      for (let x = r - 1; x >= 0; x--) {
        const c = a[base + x]!;
        if (c > 0 && c + jk >= n) return false;
      }
    } else {
      for (let x = r + 1; x < 13; x++) {
        const c = a[base + x]!;
        if (c > 0 && c + jk >= n) return false;
      }
    }
  }
  return true;
}

function policy(a: Pos): number {
  return play(a, HOLD[a[TURN]!]!);
}

/**
 * `hold` < 0: the policy above, as the bots play it out. Otherwise a human who answers a pile with
 * any whole group that costs nothing, and with strong cards (top rank, joker, 8) or a broken set
 * only where the bit of the situation is clear in `hold`: 1 strong card with more than 7 cards in
 * hand, 2 strong card with 5 to 7 cards, 4 broken set with more than 7, 8 broken set with 5 to 7.
 * With 16 set, all of that is free once the hand's sure tricks cover its other groups.
 * A short hand (4 cards) or somebody about to go out frees everything.
 */
function play(a: Pos, hold: number): number {
  const p = a[TURN]!;
  const base = p * STRIDE;
  const size = a[SIZE + p]!;
  const jk = a[base + J]!;
  const wh = a[base + W]!;
  const pc = a[PC]!;
  const rev = a[REV] === 1;
  const nat = size - jk - wh;

  if (pc === 0) {
    if (wh > 0 && size === 1) return mv(W, 1, 0);
    const sure = size <= SURE_MAX && losers(a, p, rev) <= 1;
    let low = -1;
    let eight = -1;
    let quad = -1;
    for (let i = 0; i < 13; i++) {
      const r = rev ? 12 - i : i;
      const c = a[base + r]!;
      if (c === 0) continue;
      if (c === nat && c + jk <= 4) return wh > 0 ? mv(W, 1, 0) : mv(r, c + jk, jk);
      // The sure tricks first, the one group that loses its trick last.
      if (sure && control(a, p, c, r, rev)) return mv(r, c, 0);
      if (c === 4 && R_REV) {
        if (quad < 0) quad = r;
      } else if (r === EIGHT && R_EIGHT) eight = r;
      else if (low < 0) low = r;
    }
    if (sure && jk > 0 && nat > 0 && control(a, p, jk, J, rev)) return mv(J, jk, 0);
    if (low >= 0) return mv(low, a[base + low]!, 0);
    if (eight >= 0) return mv(eight, a[base + eight]!, 0);
    if (quad >= 0) return mv(quad, 4, 0);
    if (wh > 0) return mv(W, 1, 0);
    return mv(J, jk, 0);
  }

  const pr = a[PR]!;
  const ownerSize = a[SIZE + a[BY]!]!;
  const pressed = ownerSize > 0 && ownerSize <= 2;
  if (hold >= 0 && (hold & FRIEND) !== 0 && ROLE[a[BY]!] === 0 && a[BY] !== p && ownerSize > 0) {
    if (pr !== J) {
      for (let r = 0; r < 13; r++) {
        if (rev ? r >= pr : r <= pr) continue;
        const c = a[base + r]!;
        if (c > 0 && c + jk === pc && pc === size) return mv(r, pc, jk);
      }
    }
    return PASS;
  }
  // A partner holds the trick and no human can take it: leave it there, unless this goes out.
  if (ULTRA_TUNE.team > 0 && hold < 0 && ROLE[p] === 1 && ROLE[a[BY]!] === 1 && ownerSize > 0 && humanStuck(a, pc, pr, rev)) {
    if (pr !== J) {
      for (let i = 0; i < 13; i++) {
        const r = rev ? 12 - i : i;
        if (rev ? r >= pr : r <= pr) continue;
        const c = a[base + r]!;
        if (c > 0 && c + jk === pc && pc === size) return mv(r, pc, jk);
      }
    }
    return PASS;
  }
  if (pr === J) {
    if (pc === 1 && R_S3 && a[base + S3F] === 1) return mv(0, 1, 0);
  } else {
    let split = -1;
    if (size <= SURE_MAX && pc < 4) {
      // A set that wins this trick for sure and leaves a hand nobody can stop.
      for (let i = 12; i >= 0; i--) {
        const r = rev ? 12 - i : i;
        if (rev ? r >= pr : r <= pr) break;
        if (a[base + r]! < pc || !control(a, p, pc, r, rev)) continue;
        a[base + r] = a[base + r]! - pc;
        const open = losers(a, p, rev);
        a[base + r] = a[base + r]! + pc;
        if (open <= 1) return mv(r, pc, 0);
      }
    }
    if (hold >= 0 && (hold & BOOK) !== 0) {
      // The fair player of bot.ts, as far as open cards can copy somebody who counts them.
      const hsize = size - wh;
      let least = 99;
      for (let q = 0; q < N; q++) if (q !== p && a[OUT + q] === 0 && a[SIZE + q]! < least) least = a[SIZE + q]!;
      const threat = least <= 2 || (ownerSize > 0 && ownerSize <= 3);
      const top = rev ? 0 : 12;
      let prem = -1;
      let other = -1;
      let wild = -1;
      for (let i = 0; i < 13; i++) {
        const r = rev ? 12 - i : i;
        if (rev ? r >= pr : r <= pr) continue;
        const c = a[base + r]!;
        if (c === 0) continue;
        if (c + jk === pc && pc === size) return mv(r, pc, jk);
        if (c < pc) {
          if (wild < 0 && c + jk >= pc) wild = r;
          continue;
        }
        if (pc === 4 && R_REV && !threat) continue;
        if (c === pc) {
          if (r !== top) return mv(r, pc, 0);
          if (prem < 0) prem = r;
        } else {
          if (r !== top && !(r === EIGHT && R_EIGHT) && split < 0) split = r;
          if (other < 0) other = r;
        }
      }
      if (split >= 0 && (threat || hsize <= 7 || (rev ? split <= 4 : split >= 8))) return mv(split, pc, 0);
      if (threat || hsize <= 6 || covered(a, p, rev)) {
        if (prem >= 0) return mv(prem, pc, 0);
        if (threat || hsize <= 4) {
          if (other >= 0) return mv(other, pc, 0);
          if (wild >= 0) return mv(wild, pc, pc - a[base + wild]!);
          if (jk >= pc) return mv(J, pc, 0);
        } else if (pc === 1 && jk > 0) return mv(J, 1, 0);
      }
      if (wh > 0 && threat && other < 0 && split < 0 && prem < 0 && wild < 0 && jk < pc) return mv(W, 1, 0);
      return PASS;
    }
    if (hold >= 0 && (hold & SHED) === 0) {
      const bucket = size > 7 ? 0 : size > 4 ? 1 : 2;
      let free = pressed || bucket === 2;
      const top = rev ? 0 : 12;
      let prem = -1;
      for (let i = 0; i < 13; i++) {
        const r = rev ? 12 - i : i;
        if (rev ? r >= pr : r <= pr) continue;
        const c = a[base + r]!;
        if (c === 0) continue;
        if (c + jk === pc && pc === size) return mv(r, pc, jk);
        if (c < pc || (c === 4 && R_REV && size > 4)) continue;
        if (r === top || (r === EIGHT && R_EIGHT)) {
          if (prem < 0) prem = r;
        } else if (c === pc) return mv(r, pc, 0);
        else if (split < 0) split = r;
      }
      if (!free && (hold & 16) !== 0 && (split >= 0 || prem >= 0 || jk >= pc)) free = covered(a, p, rev);
      if (split >= 0 && (free || ((hold >> (2 + bucket)) & 1) === 0)) return mv(split, pc, 0);
      if (free || ((hold >> bucket) & 1) === 0) {
        if (prem >= 0) return mv(prem, pc, 0);
        if (jk >= pc && (pc === 1 || free)) return mv(J, pc, 0);
      }
      if (wh > 0 && (size <= 3 || pressed)) return mv(W, 1, 0);
      return PASS;
    }
    for (let i = 0; i < 13; i++) {
      const r = rev ? 12 - i : i;
      if (rev ? r >= pr : r <= pr) continue;
      const c = a[base + r]!;
      if (c === 0) continue;
      if (c + jk === pc && pc === size) return mv(r, pc, jk);
      if (c === pc) {
        if (c === 4 && R_REV && size > 4) continue;
        return mv(r, pc, 0);
      }
      if (c > pc && split < 0) split = r;
    }
    if (split >= 0 && (size <= 7 || pressed)) return mv(split, pc, 0);
    if (jk >= pc && (size <= 5 || pressed)) return mv(J, pc, 0);
  }
  if (wh > 0 && (size <= 3 || pressed)) return mv(W, 1, 0);
  return PASS;
}

function rollout(a: Pos): number {
  rolled = true;
  for (let guard = 0; guard < 600 && a[DONE] === 0; guard++) apply(a, policy(a));
  return utility(a);
}

// ---------------------------------------------------------------------------
// Search

function search(ply: number, depth: number, alpha: number, beta: number): number {
  const a = stack[ply]!;
  if (a[DONE] === 1) return utility(a);
  if (depth <= 0 || ply >= MAX_PLY) {
    scratch.set(a);
    return rollout(scratch);
  }
  if (nodes > budget) {
    aborted = true;
    return 0;
  }
  const role = ROLE[a[TURN]!]!;
  const child = stack[ply + 1]!;
  const first = policy(a);
  if (role !== 1) {
    // Only the bots' own moves branch; everybody else plays in the style of the pass at hand.
    child.set(a);
    apply(child, first);
    return search(ply + 1, depth, alpha, beta);
  }
  const buf = moveBuf[ply]!;
  const count = gen(a, buf);
  if (count === 1) {
    child.set(a);
    apply(child, buf[0]!);
    return search(ply + 1, depth, alpha, beta);
  }
  const max = role === 1;
  let best = max ? -1e9 : 1e9;
  for (let i = -1; i < count; i++) {
    const m = i < 0 ? first : buf[i]!;
    if (i >= 0 && m === first) continue;
    child.set(a);
    apply(child, m);
    const v = search(ply + 1, depth - 1, alpha, beta);
    if (aborted) return 0;
    if (max) {
      if (v > best) best = v;
      if (best > alpha) alpha = best;
    } else {
      if (v < best) best = v;
      if (best < beta) beta = best;
    }
    if (alpha >= beta) break;
  }
  return best;
}

const rootMoves = new Int16Array(MAX_MOVES);
const rootBuf = new Int16Array(MAX_MOVES);

// The joint styles of the humans worth a pass of their own.
const MAX_CASES = 1 << MAXP;
const CASE_HOLD: Int16Array[] = Array.from({ length: MAX_CASES }, () => new Int16Array(MAXP));
const CASE_WEIGHT = new Float64Array(MAX_CASES);
let cases = 0;

/** Every human still playing is given each of its likely styles, in all combinations. */
function setCases(root: Pos): void {
  const first = CASE_HOLD[0]!;
  cases = 1;
  CASE_WEIGHT[0] = 1;
  for (let p = 0; p < N; p++) first[p] = ROLE[p] === 0 ? STYLES[LIKELY[p * 2]!]! | FRIENDLY[p]! : -1;
  for (let p = 0; p < N; p++) {
    if (ROLE[p] !== 0 || root[OUT + p] !== 0 || LIKELY[p * 2 + 1]! < 0) continue;
    const w = LIKELY_W[p * 2 + 1]!;
    for (let c = 0; c < cases; c++) {
      const to = CASE_HOLD[cases + c]!;
      to.set(CASE_HOLD[c]!);
      to[p] = STYLES[LIKELY[p * 2 + 1]!]! | FRIENDLY[p]!;
      CASE_WEIGHT[cases + c] = CASE_WEIGHT[c]! * w;
      CASE_WEIGHT[c] = CASE_WEIGHT[c]! * (1 - w);
    }
    cases *= 2;
  }
}

function setCase(c: number): void {
  HOLD.set(CASE_HOLD[c]!);
}

/** Best move for the player to act in `root`; the position is left untouched. */
function bestMove(root: Pos): number {
  nodes = 0;
  setCases(root);
  setCase(0);
  const generated = gen(root, rootBuf);
  if (generated === 1) return rootBuf[0]!;
  const first = policy(root);
  if (!humansPlaying(root) && !FINAL) return first;
  let count = 0;
  rootMoves[count++] = first;
  for (let i = 0; i < generated; i++) if (rootBuf[i] !== first) rootMoves[count++] = rootBuf[i]!;

  // Every style looked at gets the same depth as a single one would.
  const limit = ULTRA_BUDGET * (cases > 2 ? 3 : cases);
  let best = first;
  for (let depth = 0; depth < 40; depth++) {
    aborted = false;
    rolled = false;
    // The first pass is never cut short: every root move gets at least its playout.
    budget = depth === 0 ? 1e9 : limit;
    let iterBest = rootMoves[0]!;
    let value = -1e9;
    let done = 0;
    for (let i = 0; i < count; i++) {
      // The move's worth against every likely way the humans play, weighted by how likely it is.
      let v = 0;
      for (let c = 0; c < cases && !aborted; c++) {
        setCase(c);
        const child = stack[0]!;
        child.set(root);
        apply(child, rootMoves[i]!);
        v += CASE_WEIGHT[c]! * search(0, depth, -1e9, 1e9);
      }
      if (aborted) break;
      done++;
      if (v > value) {
        value = v;
        iterBest = rootMoves[i]!;
      }
    }
    // A cut-short pass still counts once its first move (the best so far) has been looked at again.
    if (done > 0) best = iterBest;
    if (aborted || !rolled || nodes > limit) break;
    // Best move first in the next, deeper pass.
    const at = rootMoves.indexOf(best);
    if (at > 0 && at < count) {
      rootMoves.copyWithin(1, 0, at);
      rootMoves[0] = best;
    }
  }
  setCase(0);
  return best;
}

// ---------------------------------------------------------------------------
// From and to the engine's match state

function setContext(state: MatchState, seats: UltraSeats): void {
  N = state.players.length;
  const bots = new Set(seats.bots);
  const humans = new Set(seats.humans);
  state.players.forEach((id, i) => {
    ROLE[i] = bots.has(id) ? 1 : humans.has(id) ? 0 : 2;
    BASE[i] = state.scores[id] ?? 0;
    // The two styles that have matched this player best.
    const seen = seats.habits?.[id];
    let one = 0;
    let two = -1;
    let s1 = -1;
    let s2 = -1;
    for (let k = 0; k < STYLES.length; k++) {
      const score = (seen?.[k] ?? 0) + ULTRA_TUNE.prior * PRIOR[k]!;
      if (score > s1) {
        two = one;
        s2 = s1;
        one = k;
        s1 = score;
      } else if (score > s2) {
        two = k;
        s2 = score;
      }
    }
    if (ULTRA_TUNE.fixed >= 0) {
      one = ULTRA_TUNE.fixed;
      s2 = -1;
    }
    const split = s2 > 0 && s2 >= ULTRA_TUNE.close * s1;
    LIKELY[i * 2] = one;
    LIKELY[i * 2 + 1] = split ? two : -1;
    LIKELY_W[i * 2 + 1] = split ? s2 / (s1 + s2) : 0;
    // Lets the other humans' piles stand, more often than not.
    const played = seen?.[STYLES.length] ?? 0;
    const passed = seen?.[STYLES.length + 1] ?? 0;
    FRIENDLY[i] = ULTRA_TUNE.friends > 0 && passed + played >= 1.5 && passed > played ? FRIEND : 0;
    HOLD[i] = ROLE[i] === 0 ? STYLES[one]! | FRIENDLY[i]! : -1;
  });
  R_REV = state.rules.revolution;
  R_EIGHT = state.rules.eightStop;
  R_S3 = state.rules.spadeThreeBeatsJoker;
  R_BANK = state.rules.bankruptcy;
  const tycoon = state.prevPlacement?.[0];
  TYC = tycoon === undefined ? -1 : state.players.indexOf(tycoon);
  FINAL = state.round >= state.rules.rounds;
}

function loadHand(a: Pos, seat: number, hand: Card[]): void {
  const base = seat * STRIDE;
  a.fill(0, base, base + STRIDE);
  for (const c of hand) {
    const r = c.rank === JOKER_RANK ? J : c.rank === WHEEL_RANK ? W : c.rank - 3;
    a[base + r] = a[base + r]! + 1;
    if (c.id === 'S3') a[base + S3F] = 1;
  }
  a[SIZE + seat] = hand.length;
}

function toPos(state: MatchState, a: Pos): void {
  a.fill(0);
  let active = 0;
  state.players.forEach((id, i) => {
    loadHand(a, i, state.hands[id] ?? []);
    const finished = state.finished.includes(id);
    a[OUT + i] = finished ? 1 : state.bankrupt === id ? 2 : 0;
    if (a[OUT + i] === 0) active++;
  });
  state.finished.forEach((id, i) => (a[ORD + i] = state.players.indexOf(id)));
  a[NFIN] = state.finished.length;
  a[ACT] = active;
  a[TURN] = state.turn ? state.players.indexOf(state.turn) : 0;
  const pile = state.pile;
  if (pile) {
    a[PC] = pile.count;
    a[PR] = pile.rank === JOKER_RANK ? J : pile.rank - 3;
    a[BY] = state.players.indexOf(pile.by);
  }
  a[PAS] = state.passCount;
  a[REV] = state.revolution ? 1 : 0;
}

function toCards(hand: Card[], m: number, onJoker: boolean): string[] {
  const r = (m & 15) - 1;
  const n = (m >> 4) & 7;
  const j = m >> 7;
  if (r === W) return [hand.find(isWheel)!.id];
  const jokers = hand.filter(isJoker).map((c) => c.id);
  if (r === J) return jokers.slice(0, n);
  if (onJoker) return ['S3'];
  // The 3 of spades leaves the hand last.
  const naturals = hand
    .filter((c) => c.rank === r + 3)
    .sort((x, y) => Number(x.id === 'S3') - Number(y.id === 'S3') || x.id.localeCompare(y.id))
    .map((c) => c.id);
  return [...naturals.slice(0, n - j), ...jokers.slice(0, j)];
}

const rootPos: Pos = new Int8Array(LEN);

/**
 * The action of a computer player. `state` is the full match state: the bot looks at every hand.
 * Returns null when the player has nothing to do. Deterministic for a given state and seats.
 */
export function chooseUltraAction(state: MatchState, player: PlayerId, seats: UltraSeats): Action | null {
  if (state.phase === 'exchange') return chooseGive(state, player, seats);
  if (state.phase !== 'play' || state.turn !== player) return null;
  setContext(state, seats);
  toPos(state, rootPos);
  const m = bestMove(rootPos);
  if (m === PASS) return { type: 'pass', player };
  const onJoker = state.pile?.count === 1 && state.pile.rank === JOKER_RANK;
  return { type: 'play', player, cardIds: toCards(state.hands[player] ?? [], m, onJoker) };
}

/**
 * Call with every action of a human in the play phase, before it is applied: returns the habits
 * with what this action tells about the player's style. A move tells something where the styles
 * the bots know would not all have made the same one. `humans` are the human seats of the table.
 */
export function observeHabits(
  habits: UltraHabits | undefined,
  state: MatchState,
  action: Action,
  humans: PlayerId[] = [],
): UltraHabits {
  const known = habits ?? {};
  const pile = state.pile;
  if (state.phase !== 'play' || action.type === 'give' || state.turn !== action.player || !pile) return known;
  setContext(state, { bots: [], humans: [] });
  toPos(state, rootPos);
  let did = PASS;
  if (action.type === 'play') {
    const cards = (state.hands[action.player] ?? []).filter((c) => action.cardIds.includes(c.id));
    const jokers = cards.filter(isJoker).length;
    const natural = cards.find((c) => !isJoker(c));
    if (!natural) did = mv(J, cards.length, 0);
    else if (isWheel(natural)) did = mv(W, 1, 0);
    else did = mv(natural.rank - 3, cards.length, jokers);
  }
  const fade = ULTRA_TUNE.fade;
  const was = known[action.player];
  const next: number[] = [];
  let same = true;
  let before = 0;
  for (let k = 0; k < STYLES.length; k++) {
    const would = play(rootPos, STYLES[k]!);
    if (k > 0 && would !== before) same = false;
    before = would;
    next.push((was?.[k] ?? 0) * fade + (would === did ? 1 : 0));
  }
  // The pile of a fellow human with cards left: a pass there may be friendship, not style.
  const fellow = pile.by !== action.player && humans.includes(pile.by) && (state.hands[pile.by]?.length ?? 0) > 0;
  if (fellow && did === PASS) same = true;
  if (same) for (let k = 0; k < STYLES.length; k++) next[k] = was?.[k] ?? 0;
  let took = was?.[STYLES.length] ?? 0;
  let left = was?.[STYLES.length + 1] ?? 0;
  // Even a hoarder would have played on it.
  const cheap = fellow && play(rootPos, 15) !== PASS;
  if (cheap) {
    took = took * fade + (did === PASS ? 0 : 1);
    left = left * fade + (did === PASS ? 1 : 0);
  }
  if (same && !cheap) return known;
  return { ...known, [action.player]: [...next, took, left] };
}

// ---------------------------------------------------------------------------
// Card exchange: what the Tycoon and the Rich hand back is theirs to choose

const tradable = (hand: Card[]): Card[] => hand.filter((c) => !isWheel(c));

/** A plain give for seats whose choice is not ours to make: the weakest cards, sets kept together. */
function plainGive(hand: Card[], count: number): Card[] {
  const sizes = new Map<number, number>();
  for (const c of hand) sizes.set(c.rank, (sizes.get(c.rank) ?? 0) + 1);
  const keep = (c: Card) => (isJoker(c) || c.rank === 8 || c.id === 'S3' ? 2 : sizes.get(c.rank)! > 1 ? 1 : 0);
  return tradable(hand)
    .sort((x, y) => keep(x) - keep(y) || x.rank - y.rank || x.id.localeCompare(y.id))
    .slice(0, count);
}

function chooseGive(state: MatchState, player: PlayerId, seats: UltraSeats): Action | null {
  const pending = state.pendingGives.find((g) => g.from === player);
  if (!pending) return null;
  const hand = state.hands[player] ?? [];
  const pool = tradable(hand);
  const toHuman = seats.humans.includes(pending.to);
  const theirs = state.hands[pending.to] ?? [];
  const held = (rank: number) => theirs.filter((c) => c.rank === rank).length;
  const mine = (rank: number) => hand.filter((c) => c.rank === rank).length;
  // To a human: weak lone cards that match nothing they hold. To a partner: the same weak cards,
  // but the ones that complete a set over there.
  const cost = (c: Card) => c.rank * 4 + (mine(c.rank) > 1 ? 6 : 0) + (toHuman ? 9 : -9) * held(c.rank);
  // Jokers, the joker killer and the 8s stay at home as long as there is anything else to give.
  const prized = (c: Card) => isJoker(c) || c.id === 'S3' || c.rank === 8;
  const plain = pool.filter((c) => !prized(c));
  const from = plain.length >= pending.count ? plain : pool;
  const sorted = [...from].sort((x, y) => cost(x) - cost(y) || x.id.localeCompare(y.id));

  // One card per rank is enough to tell the choices apart (the 3 of spades stands for itself).
  const kinds: Card[] = [];
  for (const c of sorted) {
    const same = kinds.filter((k) => k.rank === c.rank && (k.id === 'S3') === (c.id === 'S3')).length;
    if (same < pending.count) kinds.push(c);
  }
  const options: Card[][] = [];
  if (pending.count === 1) kinds.slice(0, 14).forEach((c) => options.push([c]));
  else {
    const short = kinds.slice(0, 7);
    for (let i = 0; i < short.length; i++) for (let k = i + 1; k < short.length; k++) options.push([short[i]!, short[k]!]);
  }
  if (options.length === 0) return null;

  setContext(state, seats);
  let best = options[0]!;
  let bestValue = -1e9;
  if (options.length > 1 && ROLE.subarray(0, N).includes(0)) {
    for (const option of options) {
      const value = valueAfterGives(state, player, option);
      if (value > bestValue) {
        bestValue = value;
        best = option;
      }
    }
  }
  return { type: 'give', player, cardIds: best.map((c) => c.id) };
}

/** Plays the round out after this give (and a plain give for whoever else still owes cards). */
function valueAfterGives(state: MatchState, player: PlayerId, cards: Card[]): number {
  const hands = new Map<PlayerId, Card[]>(state.players.map((id) => [id, [...(state.hands[id] ?? [])]]));
  for (const g of state.pendingGives) {
    const from = hands.get(g.from)!;
    const moved = g.from === player ? cards : plainGive(from, g.count);
    const ids = new Set(moved.map((c) => c.id));
    hands.set(g.from, from.filter((c) => !ids.has(c.id)));
    hands.get(g.to)!.push(...moved);
  }
  const a = scratch;
  a.fill(0);
  state.players.forEach((id, i) => loadHand(a, i, hands.get(id)!));
  a[ACT] = N;
  const prev = state.prevPlacement ?? state.players;
  a[TURN] = state.players.indexOf(prev[prev.length - 1]!);
  return rollout(a);
}

/** For the tests: the compact position must play exactly like the engine. */
export const ultraInternals = {
  /** Legal moves of the player to act, each as the cards it would play ([] = pass). */
  moves(state: MatchState, seats: UltraSeats): string[][] {
    setContext(state, seats);
    toPos(state, rootPos);
    const count = gen(rootPos, rootBuf);
    const hand = state.hands[state.turn!] ?? [];
    const onJoker = state.pile?.count === 1 && state.pile.rank === JOKER_RANK;
    return Array.from(rootBuf.subarray(0, count), (m) => (m === PASS ? [] : toCards(hand, m, onJoker)));
  },
  /** The playout policy's move in this state, as cards ([] = pass). */
  policyMove(state: MatchState, seats: UltraSeats): string[] {
    setContext(state, seats);
    toPos(state, rootPos);
    const m = policy(rootPos);
    const onJoker = state.pile?.count === 1 && state.pile.rank === JOKER_RANK;
    return m === PASS ? [] : toCards(state.hands[state.turn!] ?? [], m, onJoker);
  },
  /** Plays the round out with the policy from this state: the placement the engine would report. */
  playout(state: MatchState, seats: UltraSeats): PlayerId[] {
    setContext(state, seats);
    toPos(state, scratch);
    rollout(scratch);
    const a = scratch;
    const order: number[] = [];
    for (let i = 0; i < a[NFIN]!; i++) order.push(a[ORD + i]!);
    for (let p = 0; p < N; p++) if (a[OUT + p] === 0) order.push(p);
    for (let p = 0; p < N; p++) if (a[OUT + p] === 2) order.push(p);
    return order.map((i) => state.players[i]!);
  },
  /** Simulated moves spent by the last play decision. */
  lastNodes: (): number => nodes,
};
