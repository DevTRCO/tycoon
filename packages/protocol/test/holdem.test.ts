import { describe, expect, it } from 'vitest';
import { applyAction, createMatch, seededRng, startHand, timeoutAction, type GameEvent, type MatchState } from '@tycoon/holdem';
import {
  DEFAULT_HOLDEM_SETTINGS,
  cleanHoldemSettings,
  cleanHoldemSettleCall,
  cleanHoldemStats,
  emptyHoldemStats,
  holdemAction,
  holdemEngineSettings,
  holdemSettingsQuery,
  parseHoldemClientMessage,
  parseHoldemMode,
  parseHoldemSettings,
  signToken,
  tallyHoldemStats,
  type HoldemSettleCall,
} from '../src/index';

describe('hold\'em client messages', () => {
  it('accepts the well formed ones', () => {
    for (const type of ['start', 'addBot', 'removeBot', 'sitOut', 'sitIn', 'rematch', 'leave'] as const) {
      expect(parseHoldemClientMessage(JSON.stringify({ type, extra: 1 }))).toEqual({ type });
    }
    expect(parseHoldemClientMessage('{"type":"emote","emote":"gg"}')).toEqual({ type: 'emote', emote: 'gg' });
    expect(parseHoldemClientMessage({ type: 'action', action: 'fold' })).toEqual({ type: 'action', action: 'fold' });
    expect(parseHoldemClientMessage({ type: 'action', action: 'call', amount: 'x' })).toEqual({ type: 'action', action: 'call' });
    expect(parseHoldemClientMessage({ type: 'action', action: 'allIn', amount: 5 })).toEqual({ type: 'action', action: 'allIn' });
    expect(parseHoldemClientMessage({ type: 'action', action: 'raise', amount: 120 })).toEqual({ type: 'action', action: 'raise', amount: 120 });
    expect(parseHoldemClientMessage('{"type":"action","action":"bet","amount":40}')).toEqual({ type: 'action', action: 'bet', amount: 40 });
  });

  it('refuses everything else', () => {
    const bad: unknown[] = [
      null,
      42,
      'not json',
      '[]',
      'x'.repeat(2001),
      {},
      { type: 'play', cardIds: ['S3'] },
      { type: 'emote', emote: 'rude' },
      { type: 'action' },
      { type: 'action', action: 'steal' },
      { type: 'action', action: 'raise' },
      { type: 'action', action: 'raise', amount: '120' },
      { type: 'action', action: 'raise', amount: 12.5 },
      { type: 'action', action: 'bet', amount: 0 },
      { type: 'action', action: 'bet', amount: -20 },
      { type: 'action', action: 'bet', amount: Number.MAX_SAFE_INTEGER },
      { type: 'action', action: 'bet', amount: Number.NaN },
    ];
    for (const raw of bad) expect(parseHoldemClientMessage(raw)).toBeNull();
  });

  it('turns an action message into an engine action', () => {
    expect(holdemAction({ type: 'action', action: 'raise', amount: 120 })).toEqual({ type: 'raise', amount: 120 });
    expect(holdemAction({ type: 'action', action: 'check' })).toEqual({ type: 'check' });
    expect(holdemAction({ type: 'action', action: 'allIn' })).toEqual({ type: 'allIn' });
  });
});

describe('hold\'em table settings', () => {
  it('keeps valid choices and replaces the rest', () => {
    expect(cleanHoldemSettings(null)).toEqual(DEFAULT_HOLDEM_SETTINGS);
    expect(cleanHoldemSettings({ seats: 8, startingStack: 3000, handsPerLevel: 5, turnSeconds: 40, bigBlindAnte: true })).toEqual({
      ...DEFAULT_HOLDEM_SETTINGS,
      seats: 8,
      startingStack: 3000,
      handsPerLevel: 5,
      turnSeconds: 40,
      bigBlindAnte: true,
    });
    expect(cleanHoldemSettings({ seats: 9, startingStack: 999999, handsPerLevel: 0, turnSeconds: 1, blinds: [{ small: 1, big: 1 }] })).toEqual(DEFAULT_HOLDEM_SETTINGS);
    expect(cleanHoldemSettings({ seats: 1 }).seats).toBe(6);
    expect(cleanHoldemSettings({ seats: 2.5 }).seats).toBe(6);
    expect(cleanHoldemSettings({ seats: 2 }).seats).toBe(2);
    expect(parseHoldemMode('ranked')).toBe('ranked');
    expect(parseHoldemMode('money')).toBe('friends');
  });

  it('travels through a query string', () => {
    const settings = cleanHoldemSettings({ seats: 4, startingStack: 1000, handsPerLevel: 12, turnSeconds: 15, bigBlindAnte: true });
    const query = new URLSearchParams(holdemSettingsQuery(settings));
    expect(parseHoldemSettings(query)).toEqual(settings);
    expect(parseHoldemSettings(new URLSearchParams(''))).toEqual(DEFAULT_HOLDEM_SETTINGS);
    expect(parseHoldemSettings(new URLSearchParams('seats=99&stack=abc&ante=0'))).toEqual(DEFAULT_HOLDEM_SETTINGS);
  });

  it('gives the engine a match it accepts', () => {
    const state = createMatch(holdemEngineSettings(DEFAULT_HOLDEM_SETTINGS), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], seededRng(1));
    expect(state.settings.startingStack).toBe(1500);
    expect(state.settings.levels[0]).toEqual({ small: 10, big: 20 });
  });
});

describe('hold\'em settle call', () => {
  function playOut(seed: number): { state: MatchState; events: GameEvent[] } {
    const rng = seededRng(seed);
    let state = createMatch({ startingStack: 60 }, ['a', 'b', 'c'], rng);
    const events: GameEvent[] = [];
    while (state.phase !== 'matchEnd') {
      const started = startHand(state, rng);
      if (!started.ok) throw new Error(started.error);
      state = started.state;
      events.push(...started.events);
      while (state.phase === 'betting') {
        const id = state.seats[state.hand!.turn!]!.id;
        const res = applyAction(state, id, rng() < 0.5 ? { type: 'allIn' } : timeoutAction(state, id)!);
        const done = res.ok ? res : applyAction(state, id, timeoutAction(state, id)!);
        if (!done.ok) throw new Error(done.error);
        state = done.state;
        events.push(...done.events);
      }
    }
    return { state, events };
  }

  it('counts stats from the events', () => {
    const { state, events } = playOut(11);
    const stats = { a: emptyHoldemStats(), b: emptyHoldemStats() };
    tallyHoldemStats(stats, events);
    expect(stats.a.hands).toBeGreaterThan(0);
    expect(stats.a.hands).toBeLessThanOrEqual(state.handNo);
    const winner = state.standings![0]!;
    if (winner === 'a' || winner === 'b') {
      expect(stats[winner].handsWon).toBeGreaterThan(0);
      expect(stats[winner].biggestPot).toBeGreaterThan(0);
    }
    for (const s of Object.values(stats)) {
      expect(s.handsWon).toBeLessThanOrEqual(s.hands);
      expect(s.showdownsWon).toBeLessThanOrEqual(s.handsWon);
    }
    // c has no entry and is not counted.
    expect(Object.keys(stats)).toEqual(['a', 'b']);
  });

  it('cleans stats and calls', () => {
    expect(cleanHoldemStats({ hands: 12, handsWon: -1, showdownsWon: 2.5, biggestPot: 1e12, other: 1 })).toEqual({
      hands: 12,
      handsWon: 0,
      showdownsWon: 0,
      biggestPot: 1_000_000,
    });
    const call: HoldemSettleCall = {
      kind: 'holdemSettle',
      matchId: 'm1',
      tableId: 'ABCD',
      mode: 'ranked',
      standings: ['a', 'bot1', 'b'],
      bots: ['bot1'],
      hands: 31,
      stats: { a: { hands: 31, handsWon: 9, showdownsWon: 4, biggestPot: 2400 } },
    };
    expect(cleanHoldemSettleCall(call)).toEqual(call);
    expect(cleanHoldemSettleCall({ ...call, stats: { bot1: call.stats!.a, x: {} } })).toEqual({ ...call, stats: {} });
    for (const broken of [
      null,
      { ...call, kind: 'settle' },
      { ...call, mode: 'cash' },
      { ...call, standings: ['a'] },
      { ...call, standings: ['a', 'a', 'b'] },
      { ...call, standings: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] },
      { ...call, bots: ['ghost'] },
      { ...call, matchId: '' },
    ]) {
      expect(cleanHoldemSettleCall(broken)).toBeNull();
    }
  });

  it('fits a full table of humans into a signed token', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `0123456789abcdef0123456789abcde${i}`);
    const call: HoldemSettleCall = {
      kind: 'holdemSettle',
      matchId: '0123456789abcdef0123456789abcdef',
      tableId: 'ABCDEFGH',
      mode: 'ranked',
      standings: ids,
      bots: [],
      hands: 240,
      stats: Object.fromEntries(ids.map((id) => [id, { hands: 240, handsWon: 120, showdownsWon: 60, biggestPot: 12000 }])),
    };
    const token = await signToken({ ...call, exp: 1_900_000_000 }, 'a-secret-of-sixteen-chars', 'match');
    expect(token.length).toBeLessThan(2000);
  });
});
