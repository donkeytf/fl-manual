/**
 * Pure maths for the teaching synth (synthesis lesson). No Web Audio here: synth-graph.ts turns
 * these numbers into native nodes, and the lesson's plots draw them.
 *
 * Conventions:
 * - MIDI note 69 = A4 = 440 Hz (12-tone equal temperament).
 * - Partials are PeriodicWave-style arrays: index 0 = DC, index k = harmonic k; `real` holds cosine
 *   terms, `imag` holds sine terms.
 * - Envelope times are seconds; levels are 0..1.
 */

export const A4_MIDI = 69;
export const A4_HZ = 440;

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------- pitch

/** MIDI note number -> frequency in Hz. Exact at A4 and its octaves. */
export function midiToHz(note: number, a4Hz = A4_HZ): number {
  return a4Hz * 2 ** ((note - A4_MIDI) / 12);
}

/** Cents (1/100 of an equal-tempered semitone) -> frequency ratio. */
export function centsToRatio(cents: number): number {
  return 2 ** (cents / 1200);
}

export function ratioToCents(ratio: number): number {
  return 1200 * Math.log2(ratio);
}

// ---------------------------------------------------------------- oscillators

export type BasicWaveform = 'sine' | 'triangle' | 'square' | 'saw';
export const BASIC_WAVEFORMS: readonly BasicWaveform[] = [
  'sine',
  'triangle',
  'square',
  'saw',
];

export interface Partials {
  real: Float64Array;
  imag: Float64Array;
}

/** Default cap on the number of harmonics (keeps PeriodicWave creation cheap). */
export const MAX_HARMONICS = 512;

/** Largest harmonic number k with k·f0 strictly below Nyquist, capped at `limit`. */
export function maxHarmonic(
  fundamentalHz: number,
  sampleRate: number,
  limit = MAX_HARMONICS,
): number {
  if (!(fundamentalHz > 0) || !(sampleRate > 0)) return 0;
  const nyquist = sampleRate / 2;
  let k = Math.ceil(nyquist / fundamentalHz) - 1;
  while (k > 0 && k * fundamentalHz >= nyquist) k--;
  while ((k + 1) * fundamentalHz < nyquist) k++;
  return Math.max(0, Math.min(limit, k));
}

function emptyPartials(count: number): Partials {
  const n = Math.max(1, Math.floor(count)) + 1;
  return { real: new Float64Array(n), imag: new Float64Array(n) };
}

/**
 * Fourier series of the classic waveforms with `count` harmonics (sine terms, no DC), in the same
 * phase as the matching OscillatorNode types:
 * saw b_k = (2/π)(−1)^(k+1)/k, square b_k = 4/(πk) (odd k), triangle b_k = (8/π²)(−1)^((k−1)/2)/k²
 * (odd k), sine b_1 = 1.
 */
export function waveformPartials(
  shape: BasicWaveform,
  count: number,
): Partials {
  const n = Math.max(0, Math.floor(count));
  const p = emptyPartials(n);
  for (let k = 1; k <= n; k++) {
    switch (shape) {
      case 'sine':
        p.imag[k] = k === 1 ? 1 : 0;
        break;
      case 'saw':
        p.imag[k] = ((2 / Math.PI) * (k % 2 ? 1 : -1)) / k;
        break;
      case 'square':
        p.imag[k] = k % 2 ? 4 / (Math.PI * k) : 0;
        break;
      case 'triangle':
        p.imag[k] =
          k % 2 ? ((8 / Math.PI ** 2) * ((k - 1) % 4 ? -1 : 1)) / k ** 2 : 0;
        break;
    }
  }
  return p;
}

/** The waveform with every harmonic that fits below Nyquist for this pitch (up to `limit`). */
export function bandLimitedPartials(
  shape: BasicWaveform,
  fundamentalHz: number,
  sampleRate: number,
  limit = MAX_HARMONICS,
): Partials {
  return waveformPartials(shape, maxHarmonic(fundamentalHz, sampleRate, limit));
}

/** Copy of `p` with every partial at or above Nyquist (for this fundamental) set to zero. */
export function bandLimit(
  p: Partials,
  fundamentalHz: number,
  sampleRate: number,
): Partials {
  const top = maxHarmonic(fundamentalHz, sampleRate, Infinity);
  const real = Float64Array.from(p.real);
  const imag = Float64Array.from(p.imag);
  for (let k = top + 1; k < real.length; k++) {
    real[k] = 0;
    imag[k] = 0;
  }
  return { real, imag };
}

/** Truncates (or zero-pads) a partial set to `count` harmonics. */
export function truncatePartials(p: Partials, count: number): Partials {
  const out = emptyPartials(count);
  const n = Math.min(out.real.length, p.real.length);
  for (let k = 1; k < n; k++) {
    out.real[k] = p.real[k];
    out.imag[k] = p.imag[k];
  }
  return out;
}

/** One cycle of the waveform, `size` samples (additive synthesis, for plots and tests). */
export function renderCycle(p: Partials, size: number): Float32Array {
  const out = new Float32Array(size);
  for (let n = 0; n < size; n++) {
    const theta = (2 * Math.PI * n) / size;
    let v = p.real[0] ?? 0;
    for (let k = 1; k < p.real.length; k++) {
      const re = p.real[k];
      const im = p.imag[k];
      if (re !== 0) v += re * Math.cos(k * theta);
      if (im !== 0) v += im * Math.sin(k * theta);
    }
    out[n] = v;
  }
  return out;
}

/** Magnitude of each harmonic (index 0 = DC). */
export function partialAmplitudes(p: Partials): Float64Array {
  const a = new Float64Array(p.real.length);
  for (let k = 0; k < a.length; k++) a[k] = Math.hypot(p.real[k], p.imag[k]);
  return a;
}

// ---------------------------------------------------------------- wavetables

export interface Wavetable {
  id: string;
  name: string;
  frames: Partials[];
}

function copyPartials(p: Partials): Partials {
  return { real: Float64Array.from(p.real), imag: Float64Array.from(p.imag) };
}

/**
 * Wavetable position 0..1 -> partials, interpolating linearly between the two nearest frames.
 * Because the Fourier series is linear, this is exactly a crossfade of the two frame waveforms.
 */
export function morphPartials(
  frames: readonly Partials[],
  position: number,
): Partials {
  if (frames.length === 0) throw new RangeError('A wavetable needs frames.');
  const pos = Number.isFinite(position) ? clamp(position, 0, 1) : 0;
  const seg = pos * (frames.length - 1);
  const i = Math.floor(seg);
  const f = seg - i;
  if (i >= frames.length - 1) return copyPartials(frames[frames.length - 1]);
  if (f === 0) return copyPartials(frames[i]);
  const a = frames[i];
  const b = frames[i + 1];
  const n = Math.max(a.real.length, b.real.length);
  const out = { real: new Float64Array(n), imag: new Float64Array(n) };
  for (let k = 0; k < n; k++) {
    out.real[k] = (a.real[k] ?? 0) * (1 - f) + (b.real[k] ?? 0) * f;
    out.imag[k] = (a.imag[k] ?? 0) * (1 - f) + (b.imag[k] ?? 0) * f;
  }
  return out;
}

/** Four frames: sine -> triangle -> square -> saw. */
export function basicShapesTable(harmonics: number): Wavetable {
  return {
    id: 'basic-shapes',
    name: 'Basic shapes (sine → triangle → square → saw)',
    frames: BASIC_WAVEFORMS.map((s) => waveformPartials(s, harmonics)),
  };
}

/**
 * Pulse waves whose duty cycle narrows from 50 % (a square) to 5 %. A ±1 pulse of duty d has
 * cosine terms a_k = (4/(kπ))·sin(kπd) (DC dropped).
 */
export function pulseWidthTable(harmonics: number, frameCount = 16): Wavetable {
  const frames: Partials[] = [];
  const n = Math.max(2, Math.floor(frameCount));
  for (let f = 0; f < n; f++) {
    const duty = 0.5 - (0.45 * f) / (n - 1);
    const p = emptyPartials(harmonics);
    for (let k = 1; k < p.real.length; k++) {
      p.real[k] = (4 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
    }
    frames.push(p);
  }
  return { id: 'pulse-width', name: 'Pulse width (50 % → 5 %)', frames };
}

// ---------------------------------------------------------------- ADSR envelope

export type CurveKind = 'linear' | 'exponential';

export interface AdsrParams {
  /** Seconds from the current level to 1. */
  attack: number;
  /** Seconds from 1 to the sustain level. */
  decay: number;
  /** Level 0..1 held while the key is down. */
  sustain: number;
  /** Seconds from the current level to 0 after the key is released. */
  release: number;
  curve: CurveKind;
}

/**
 * Envelope state after the latest event. Gate on: the attack started at t0 from level0.
 * Gate off: the release started at t0 from level0.
 */
export interface EnvState {
  gate: boolean;
  t0: number;
  level0: number;
}

export const ENV_IDLE: EnvState = Object.freeze({
  gate: false,
  t0: -Infinity,
  level0: 0,
});

export type EnvStage = 'idle' | 'attack' | 'decay' | 'sustain' | 'release';

/** Curvature of the exponential segments (higher = more bent). */
export const EXP_CURVATURE = 5;
const EXP_NORM = 1 - Math.exp(-EXP_CURVATURE);

/**
 * Value of a segment from `from` to `to` at progress x in [0, 1]. The exponential shape is an RC
 * curve, (1 − e^(−kx)) / (1 − e^(−k)): fast at first, slowing down, and exactly `to` at x = 1.
 */
export function shapeSegment(
  from: number,
  to: number,
  x: number,
  curve: CurveKind,
): number {
  const p = clamp(x, 0, 1);
  if (p === 1) return to;
  const s =
    curve === 'exponential' ? (1 - Math.exp(-EXP_CURVATURE * p)) / EXP_NORM : p;
  return from + (to - from) * s;
}

/** Envelope level at time t (seconds, same clock as the state). */
export function envLevel(p: AdsrParams, s: EnvState, t: number): number {
  const e = t - s.t0;
  if (s.gate) {
    if (e < 0) return s.level0;
    if (e < p.attack) return shapeSegment(s.level0, 1, e / p.attack, p.curve);
    const d = e - p.attack;
    if (d < p.decay) return shapeSegment(1, p.sustain, d / p.decay, p.curve);
    return p.sustain;
  }
  if (e < 0) return s.level0;
  if (!(p.release > 0)) return 0;
  if (e < p.release) return shapeSegment(s.level0, 0, e / p.release, p.curve);
  return 0;
}

export function envStage(p: AdsrParams, s: EnvState, t: number): EnvStage {
  const e = t - s.t0;
  if (s.gate) {
    if (e < p.attack) return 'attack';
    if (e < p.attack + p.decay) return 'decay';
    return 'sustain';
  }
  if (s.level0 === 0 || !(e < p.release)) return 'idle';
  return 'release';
}

/** Key down at time t: the attack restarts from the current level (retrigger without a click). */
export function envNoteOn(p: AdsrParams, s: EnvState, t: number): EnvState {
  return { gate: true, t0: t, level0: envLevel(p, s, t) };
}

/** Key up at time t: the release starts from the current level, whatever the stage. */
export function envNoteOff(p: AdsrParams, s: EnvState, t: number): EnvState {
  return { gate: false, t0: t, level0: envLevel(p, s, t) };
}

export interface Breakpoint {
  time: number;
  value: number;
}

/**
 * Points that reproduce the curve from s.t0 to the end of the decay (gate on) or the release
 * (gate off) when joined by straight lines: for AudioParam.linearRampToValueAtTime. Linear
 * segments need only their end points; exponential ones get `pointsPerCurve` points.
 */
export function envBreakpoints(
  p: AdsrParams,
  s: EnvState,
  pointsPerCurve = 24,
): Breakpoint[] {
  const pts: Breakpoint[] = [{ time: s.t0, value: envLevel(p, s, s.t0) }];
  const n = p.curve === 'linear' ? 1 : Math.max(1, Math.floor(pointsPerCurve));
  const segment = (start: number, dur: number, from: number, to: number) => {
    if (!(dur > 0)) return;
    for (let i = 1; i <= n; i++) {
      pts.push({
        time: i === n ? start + dur : start + (dur * i) / n,
        value: i === n ? to : shapeSegment(from, to, i / n, p.curve),
      });
    }
  };
  if (s.gate) {
    segment(s.t0, p.attack, s.level0, 1);
    segment(s.t0 + p.attack, p.decay, 1, p.sustain);
  } else {
    segment(s.t0, p.release, s.level0, 0);
  }
  return pts;
}

export interface GateEvent {
  time: number;
  gate: boolean;
}

/** Sample-accurate rendering of an envelope driven by gate events (sorted by time). */
export function renderEnvelope(
  p: AdsrParams,
  events: readonly GateEvent[],
  sampleRate: number,
  length: number,
): Float32Array {
  const out = new Float32Array(length);
  let s: EnvState = ENV_IDLE;
  let ei = 0;
  for (let n = 0; n < length; n++) {
    const t = n / sampleRate;
    while (ei < events.length && events[ei].time <= t) {
      const ev = events[ei++];
      s = ev.gate ? envNoteOn(p, s, ev.time) : envNoteOff(p, s, ev.time);
    }
    out[n] = envLevel(p, s, t);
  }
  return out;
}

// ---------------------------------------------------------------- filter

/** Keytracking is measured from middle C (MIDI 60): at that note it changes nothing. */
export const KEYTRACK_REF_MIDI = 60;

/** Cutoff after keytracking: amount 1 (100 %) moves the cutoff one octave per octave played. */
export function keytrackedCutoff(
  baseHz: number,
  keytrack: number,
  note: number,
): number {
  return baseHz * 2 ** ((keytrack * (note - KEYTRACK_REF_MIDI)) / 12);
}

export interface CutoffInput {
  baseHz: number;
  keytrack: number;
  note: number;
  /** Filter envelope amount, octaves at full envelope level (can be negative). */
  envAmountOct: number;
  envLevel: number;
  /** Extra offset in octaves (an LFO, for instance). */
  lfoOct?: number;
}

/** cutoff = base · 2^(keytrack·(note − 60)/12) · 2^(amount·env + lfo). Not clamped. */
export function cutoffHz(c: CutoffInput): number {
  return (
    keytrackedCutoff(c.baseHz, c.keytrack, c.note) *
    2 ** (c.envAmountOct * c.envLevel + (c.lfoOct ?? 0))
  );
}

/** Filter envelope contribution in cents (BiquadFilterNode.detune is in cents). */
export function envAmountCents(amountOct: number, level: number): number {
  return amountOct * 1200 * level;
}

/** Keeps a cutoff between 10 Hz and just under Nyquist. */
export function clampCutoff(hz: number, sampleRate: number): number {
  return clamp(
    Number.isFinite(hz) ? hz : sampleRate / 2,
    10,
    sampleRate * 0.49,
  );
}

/** Highest Q the resonance control reaches (a +21.6 dB peak at the cutoff). */
export const MAX_Q = 12;

/** Resonance 0..1 -> linear Q, log-spaced from 1/√2 (Butterworth, no peak) to MAX_Q. */
export function resonanceToQ(resonance: number): number {
  const r = clamp(Number.isFinite(resonance) ? resonance : 0, 0, 1);
  return Math.SQRT1_2 * (MAX_Q / Math.SQRT1_2) ** r;
}

/** Linear Q -> dB. Web Audio's lowpass BiquadFilterNode interprets Q in dB. */
export function qToDb(q: number): number {
  return 20 * Math.log10(q);
}

/**
 * Magnitude response of the RBJ cookbook low-pass (the formula Web Audio's lowpass uses), with a
 * linear Q. |H| = 1 at DC and Q at the cutoff.
 */
export function lowpassMagnitude(
  freqHz: number,
  cutoff: number,
  q: number,
  sampleRate: number,
): number {
  const w0 = (2 * Math.PI * cutoff) / sampleRate;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const b0 = (1 - cw) / 2;
  const b1 = 1 - cw;
  const b2 = b0;
  const a0 = 1 + alpha;
  const a1 = -2 * cw;
  const a2 = 1 - alpha;
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2;
  const ni = -(b1 * s1 + b2 * s2);
  const dr = a0 + a1 * c1 + a2 * c2;
  const di = -(a1 * s1 + a2 * s2);
  return Math.hypot(nr, ni) / Math.hypot(dr, di);
}

// ---------------------------------------------------------------- LFO

export type LfoShape = 'sine' | 'triangle' | 'saw' | 'square';
export const LFO_SHAPES: readonly LfoShape[] = [
  'sine',
  'triangle',
  'saw',
  'square',
];

/**
 * LFO value in −1..1 at `phase` (cycles). Same shapes and phase as OscillatorNode's sine,
 * triangle, sawtooth (rising) and square, so the plots show what the audio graph does.
 */
export function lfoValue(shape: LfoShape, phase: number): number {
  const ph = phase - Math.floor(phase);
  switch (shape) {
    case 'sine':
      return Math.sin(2 * Math.PI * ph);
    case 'triangle':
      if (ph < 0.25) return 4 * ph;
      if (ph < 0.75) return 2 - 4 * ph;
      return 4 * ph - 4;
    case 'saw': {
      const x = ph + 0.5;
      return 2 * (x - Math.floor(x)) - 1;
    }
    case 'square':
      return ph < 0.5 ? 1 : -1;
  }
}

/** Note lengths in beats (quarter notes). "T" = triplet (2/3), "." = dotted (3/2). */
export const NOTE_DIVISIONS: Readonly<Record<string, number>> = Object.freeze({
  '2/1': 8,
  '1/1': 4,
  '1/2': 2,
  '1/2.': 3,
  '1/4': 1,
  '1/4.': 1.5,
  '1/4T': 2 / 3,
  '1/8': 0.5,
  '1/8.': 0.75,
  '1/8T': 1 / 3,
  '1/16': 0.25,
  '1/16.': 0.375,
  '1/16T': 1 / 6,
  '1/32': 0.125,
});

/** Period of a tempo-synced LFO: 60 / bpm × division (division in beats). */
export function syncedPeriodSeconds(
  bpm: number,
  divisionBeats: number,
): number {
  return (60 / bpm) * divisionBeats;
}

export function syncedRateHz(bpm: number, division: string): number {
  const beats = NOTE_DIVISIONS[division];
  if (beats === undefined)
    throw new RangeError(`Unknown note division "${division}".`);
  return 1 / syncedPeriodSeconds(bpm, beats);
}

// ---------------------------------------------------------------- unison

export interface UnisonVoice {
  /** Detune of this copy, cents. */
  cents: number;
  ratio: number;
  /** Stereo position −1 (left) .. 1 (right). */
  pan: number;
  /** 1/√n, so n copies with drifting phases sum to roughly the loudness of one. */
  gain: number;
}

/**
 * Unison copies spread evenly and symmetrically: `detuneCents` is the total spread from the lowest
 * to the highest copy, `width` (0..1) the pan spread. An odd count keeps one copy in the centre.
 */
export function unisonSpread(
  count: number,
  detuneCents: number,
  width: number,
): UnisonVoice[] {
  const n = Math.max(1, Math.floor(count));
  if (n === 1) return [{ cents: 0, ratio: 1, pan: 0, gain: 1 }];
  const gain = 1 / Math.sqrt(n);
  const out: UnisonVoice[] = [];
  for (let i = 0; i < n; i++) {
    const frac = (2 * i - (n - 1)) / (n - 1); // exact mirror pairs
    const cents = (frac * detuneCents) / 2;
    out.push({ cents, ratio: centsToRatio(cents), pan: frac * width, gain });
  }
  return out;
}

// ---------------------------------------------------------------- voice allocation

export type VoiceSlotState = 'idle' | 'held' | 'released';

export interface VoiceSlot {
  state: VoiceSlotState;
  note: number | null;
  /** Order of the latest note-on / note-off (higher = more recent). */
  onOrder: number;
  offOrder: number;
}

export interface Allocation {
  voice: number;
  /** The voice already had this note: restart its envelopes instead of new oscillators. */
  retrigger: boolean;
  /** A different note that was still sounding on this voice and is cut off. */
  stolenNote: number | null;
}

/**
 * Polyphonic voice allocation. A note goes to: the voice already playing it (retrigger), else the
 * lowest idle voice, else the voice whose release started first, else the oldest held voice
 * (voice stealing, oldest note first).
 */
export class VoiceAllocator {
  readonly polyphony: number;
  private slots: VoiceSlot[];
  private counter = 0;

  constructor(polyphony: number) {
    if (!Number.isInteger(polyphony) || polyphony < 1)
      throw new RangeError('Polyphony must be a whole number of at least 1.');
    this.polyphony = polyphony;
    this.slots = Array.from({ length: polyphony }, () => ({
      state: 'idle' as VoiceSlotState,
      note: null,
      onOrder: 0,
      offOrder: 0,
    }));
  }

  get voices(): readonly VoiceSlot[] {
    return this.slots.map((s) => ({ ...s }));
  }

  noteOn(note: number): Allocation {
    const order = ++this.counter;
    const take = (i: number, retrigger: boolean, stolenNote: number | null) => {
      this.slots[i] = { state: 'held', note, onOrder: order, offOrder: 0 };
      return { voice: i, retrigger, stolenNote };
    };
    const same = this.slots.findIndex(
      (s) => s.state !== 'idle' && s.note === note,
    );
    if (same >= 0) return take(same, true, null);
    const idle = this.slots.findIndex((s) => s.state === 'idle');
    if (idle >= 0) return take(idle, false, null);
    const pick = (state: VoiceSlotState, key: 'onOrder' | 'offOrder') => {
      let best = -1;
      this.slots.forEach((s, i) => {
        if (s.state === state && (best < 0 || s[key] < this.slots[best][key]))
          best = i;
      });
      return best;
    };
    let victim = pick('released', 'offOrder');
    if (victim < 0) victim = pick('held', 'onOrder');
    return take(victim, false, this.slots[victim].note);
  }

  /** Releases the held voice playing `note`; returns its index, or null if none. */
  noteOff(note: number): number | null {
    const i = this.slots.findIndex(
      (s) => s.state === 'held' && s.note === note,
    );
    if (i < 0) return null;
    this.slots[i] = {
      ...this.slots[i],
      state: 'released',
      offOrder: ++this.counter,
    };
    return i;
  }

  /** The voice's release has finished. Ignored if it was retriggered meanwhile. */
  markIdle(voice: number): void {
    const s = this.slots[voice];
    if (s && s.state === 'released')
      this.slots[voice] = { ...s, state: 'idle', note: null };
  }

  /** Releases every held voice; returns their indices. */
  allNotesOff(): number[] {
    const out: number[] = [];
    this.slots.forEach((s, i) => {
      if (s.state === 'held') {
        this.slots[i] = { ...s, state: 'released', offOrder: ++this.counter };
        out.push(i);
      }
    });
    return out;
  }
}
