/**
 * Tiny synthesized sound effects (Web Audio, no files).
 * Stays silent until the first user gesture and never throws when audio is unavailable.
 */

export type Sfx = 'card' | 'pass' | 'turn' | 'revolution' | 'eightStop' | 'sweep' | 'deal' | 'roundEnd' | 'win' | 'lose' | 'emote' | 'wheel' | 'intro' | 'whoosh' | 'slash' | 'warn' | 'stamp' | 'bust' | 'rankUp' | 'rankDown';

const STORAGE_KEY = 'tycoon.muted';
const MASTER = 0.22;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let unlocked = false;
let muted = false;
let installed = false;

function readMuted(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function ensureContext(): AudioContext | null {
  if (ctx) return ctx;
  try {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
    master = ctx.createGain();
    master.gain.value = MASTER;
    master.connect(ctx.destination);
    return ctx;
  } catch {
    ctx = null;
    master = null;
    return null;
  }
}

/** Call once on the client. Arms the audio on the first pointer or key press. */
export function initSound(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  muted = readMuted();
  const unlock = () => {
    unlocked = true;
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    if (muted) return;
    try {
      void ensureContext()?.resume();
    } catch {
      /* no audio */
    }
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
}

export function isMuted(): boolean {
  return muted;
}

export function setMuted(value: boolean): void {
  muted = value;
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
  } catch {
    /* private mode */
  }
}

interface Tone {
  /** Start offset in seconds. */
  at?: number;
  freq: number;
  /** Glide target. */
  to?: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
}

function tone(audio: AudioContext, out: AudioNode, t0: number, spec: Tone): void {
  const start = t0 + (spec.at ?? 0);
  const osc = audio.createOscillator();
  const env = audio.createGain();
  osc.type = spec.type ?? 'triangle';
  osc.frequency.setValueAtTime(spec.freq, start);
  if (spec.to) osc.frequency.exponentialRampToValueAtTime(spec.to, start + spec.dur);
  const peak = spec.gain ?? 0.5;
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(peak, start + 0.008);
  env.gain.exponentialRampToValueAtTime(0.0001, start + spec.dur);
  osc.connect(env).connect(out);
  osc.start(start);
  osc.stop(start + spec.dur + 0.02);
}

/** Short filtered noise burst: the paper slap of a card. */
function noise(audio: AudioContext, out: AudioNode, t0: number, dur: number, cutoff: number, gain: number): void {
  const length = Math.max(1, Math.floor(audio.sampleRate * dur));
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = cutoff;
  filter.Q.value = 0.8;
  const env = audio.createGain();
  env.gain.value = gain;
  source.connect(filter).connect(env).connect(out);
  source.start(t0);
}

const RECIPES: Record<Sfx, (audio: AudioContext, out: AudioNode, t: number) => void> = {
  card: (a, o, t) => {
    noise(a, o, t, 0.07, 2400, 0.7);
    tone(a, o, t, { freq: 170, to: 90, dur: 0.09, type: 'sine', gain: 0.5 });
  },
  pass: (a, o, t) => {
    tone(a, o, t, { freq: 300, to: 190, dur: 0.14, type: 'sine', gain: 0.3 });
  },
  turn: (a, o, t) => {
    tone(a, o, t, { freq: 660, dur: 0.1, gain: 0.35 });
    tone(a, o, t, { at: 0.1, freq: 880, dur: 0.16, gain: 0.35 });
  },
  revolution: (a, o, t) => {
    tone(a, o, t, { freq: 140, to: 560, dur: 0.45, type: 'sawtooth', gain: 0.22 });
    tone(a, o, t, { at: 0.05, freq: 210, to: 840, dur: 0.45, type: 'square', gain: 0.1 });
    noise(a, o, t + 0.45, 0.18, 900, 0.8);
    tone(a, o, t, { at: 0.45, freq: 110, to: 55, dur: 0.3, type: 'sine', gain: 0.6 });
  },
  eightStop: (a, o, t) => {
    noise(a, o, t, 0.1, 1400, 0.8);
    tone(a, o, t, { freq: 220, to: 70, dur: 0.22, type: 'square', gain: 0.22 });
  },
  // The trick is gathered and pulled off the table.
  sweep: (a, o, t) => {
    noise(a, o, t, 0.22, 700, 0.5);
    tone(a, o, t, { freq: 260, to: 120, dur: 0.2, type: 'sine', gain: 0.18 });
  },
  // A quick riffle while the hand is dealt in.
  deal: (a, o, t) => {
    for (let i = 0; i < 7; i++) noise(a, o, t + i * 0.055, 0.04, 2800, 0.35);
  },
  roundEnd: (a, o, t) => {
    tone(a, o, t, { freq: 392, dur: 0.14, gain: 0.3 });
    tone(a, o, t, { at: 0.13, freq: 523, dur: 0.14, gain: 0.3 });
    tone(a, o, t, { at: 0.26, freq: 659, dur: 0.26, gain: 0.3 });
  },
  win: (a, o, t) => {
    [523, 659, 784, 1047].forEach((freq, i) => tone(a, o, t, { at: i * 0.12, freq, dur: i === 3 ? 0.5 : 0.16, gain: 0.32 }));
    tone(a, o, t, { at: 0.36, freq: 523, dur: 0.5, type: 'sine', gain: 0.2 });
  },
  // A soft pop for a reaction.
  emote: (a, o, t) => {
    tone(a, o, t, { freq: 520, to: 780, dur: 0.07, type: 'sine', gain: 0.22 });
    tone(a, o, t, { at: 0.06, freq: 980, dur: 0.09, type: 'sine', gain: 0.14 });
  },
  // The Wheel: a quick ratchet that winds up and stops dead.
  wheel: (a, o, t) => {
    for (let i = 0; i < 6; i++) noise(a, o, t + i * 0.045, 0.03, 1800 + i * 260, 0.5);
    tone(a, o, t, { freq: 180, to: 720, dur: 0.3, type: 'triangle', gain: 0.2 });
    tone(a, o, t, { at: 0.32, freq: 150, to: 60, dur: 0.22, type: 'sine', gain: 0.5 });
  },
  // Cutscene cues. Match opener: a low swell and four knocks, one per player.
  intro: (a, o, t) => {
    noise(a, o, t, 0.2, 500, 0.5);
    tone(a, o, t, { freq: 98, to: 196, dur: 0.3, type: 'sawtooth', gain: 0.16 });
    for (let i = 0; i < 4; i++) {
      noise(a, o, t + 0.3 + i * 0.18, 0.05, 1600, 0.6);
      tone(a, o, t, { at: 0.3 + i * 0.18, freq: 196 + i * 49, dur: 0.12, gain: 0.26 });
    }
  },
  // A plane wiping in.
  whoosh: (a, o, t) => {
    noise(a, o, t, 0.2, 900, 0.5);
    tone(a, o, t, { freq: 160, to: 420, dur: 0.2, type: 'sine', gain: 0.18 });
    tone(a, o, t, { at: 0.2, freq: 523, dur: 0.16, gain: 0.26 });
  },
  // The blade of a sharp cut.
  slash: (a, o, t) => {
    noise(a, o, t, 0.08, 3200, 0.7);
    tone(a, o, t, { freq: 900, to: 240, dur: 0.1, type: 'sawtooth', gain: 0.14 });
  },
  // Two short alarm pips.
  warn: (a, o, t) => {
    tone(a, o, t, { freq: 740, dur: 0.09, type: 'square', gain: 0.14 });
    tone(a, o, t, { at: 0.14, freq: 740, dur: 0.12, type: 'square', gain: 0.14 });
  },
  // A rubber stamp coming down.
  stamp: (a, o, t) => {
    noise(a, o, t + 0.16, 0.09, 900, 0.9);
    tone(a, o, t, { at: 0.16, freq: 130, to: 60, dur: 0.16, type: 'sine', gain: 0.6 });
    tone(a, o, t, { at: 0.3, freq: 659, dur: 0.14, gain: 0.24 });
    tone(a, o, t, { at: 0.42, freq: 880, dur: 0.22, gain: 0.24 });
  },
  // Coins dropping away.
  bust: (a, o, t) => {
    [880, 660, 494, 330, 196].forEach((freq, i) => tone(a, o, t, { at: i * 0.07, freq, to: freq * 0.8, dur: 0.1, type: 'square', gain: 0.12 }));
    noise(a, o, t + 0.38, 0.2, 400, 0.8);
    tone(a, o, t, { at: 0.38, freq: 90, to: 45, dur: 0.3, type: 'sine', gain: 0.6 });
  },
  rankUp: (a, o, t) => {
    noise(a, o, t, 0.16, 1200, 0.4);
    [392, 523, 659, 784, 1047].forEach((freq, i) => tone(a, o, t, { at: 0.3 + i * 0.1, freq, dur: i === 4 ? 0.45 : 0.14, gain: 0.3 }));
  },
  rankDown: (a, o, t) => {
    noise(a, o, t, 0.16, 600, 0.4);
    [523, 440, 349, 262].forEach((freq, i) => tone(a, o, t, { at: 0.3 + i * 0.14, freq, dur: i === 3 ? 0.4 : 0.18, type: 'sine', gain: 0.3 }));
  },
  lose: (a, o, t) => {
    [392, 349, 294, 220].forEach((freq, i) => tone(a, o, t, { at: i * 0.16, freq, dur: i === 3 ? 0.5 : 0.2, type: 'sine', gain: 0.32 }));
  },
};

export function playSfx(name: Sfx): void {
  if (muted || !unlocked) return;
  try {
    const audio = ensureContext();
    if (!audio || !master) return;
    if (audio.state === 'suspended') void audio.resume();
    RECIPES[name](audio, master, audio.currentTime + 0.01);
  } catch {
    /* never let a sound effect break the game */
  }
}
