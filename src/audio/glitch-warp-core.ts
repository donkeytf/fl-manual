/**
 * The time-warp glitch effects: stutter/retrigger, reverse, tape-stop/tape-start and
 * slice-shuffle. Pure maths, shared by glitch.worklet.ts (processors `fl-glitch-stutter`,
 * `-reverse`, `-tape`, `-shuffle`) and the offline safety render (glitch-render.ts).
 *
 * Every effect is a map from output time t to a read position p(t) in the stage's own input,
 * recorded into a CaptureRing (glitch-buffer-core.ts). The map is a piecewise function made of
 * segments; a segment is one of
 *
 *   dry     p = t                                   (the live input, passed through bit-exact)
 *   linear  p = p0 + rate·(t − t0), constant gain   (stutter repeats, reverse, shuffle slices)
 *   tape    p = p0 + D·F(u), u = (t − t0)/D         (F = ∫ speed, the tape curve)
 *
 * Every map is causal (p(t) ≤ t), so the stages need no lookahead and add no latency. The first
 * FADE_SECONDS (2 ms) of each segment crossfade from the previous segment, extended past its end,
 * to the new one with a raised cosine, so slice edges do not click. Segments are a pure function
 * of t, the pattern and the parameters (segmentAt), which is what the tests check.
 *
 * Which steps a stage acts on comes from the glitch sequencer (glitch-sequencer-core.ts): the
 * stutter stage plays `stutter` runs, the tape stage `tapestop` and `tapestart` runs, and so on.
 * Outside its runs a stage is a wire.
 *
 * - Stutter: the slice of `division` length starting at the run start is captured and replayed
 *   every `division` until the run ends (or after `repeats`, then dry). Repeat 0 is the live
 *   signal itself, so the run starts seamlessly. Repeat r plays at 2^(r·pitchStepSt/12) (clamped
 *   0.25–4×, wrapping inside the slice when faster than 1×), at −decayDb·r dB.
 * - Reverse: every `division`, the slice just heard is played backwards (p = t0 − 1 − (t − t0)).
 *   It starts on the sample the dry signal just played, so the start is seamless too.
 * - Tape stop: speed (1 − u)^curve falls from 1 to 0 over the run (a synced length), pitch
 *   12·log2(speed). Position is the integral, (1 − (1 − u)^(c+1))/(c+1) of the run. The last
 *   10 % fades out. Tape start: speed u^curve, from a held first sample up to normal speed.
 * - Shuffle: the bar is cut into `slices` equal slices (sample-accurate grid) and slice j plays
 *   slice perm[j]: this bar's copy if it has already been heard (perm[j] ≤ j), else the previous
 *   bar's. perm is a seeded Fisher–Yates shuffle (mulberry32) or a fixed pattern. In the first
 *   bar after the transport origin there is no previous bar, so those slices play straight
 *   (slice j itself) instead of silence.
 * - Resampling: fractional positions use 4-point Hermite interpolation (hermite4). Rates above 1×
 *   are not band-limited (pitched-up stutters alias a little, as in most glitch plugins).
 */

import { num } from './bass-util';
import {
  CaptureRing,
  crossfadeWeight,
  fadeLength,
  mulberry32,
} from './glitch-buffer-core';
import {
  type ActiveRun,
  type GlitchFx,
  type GlitchPattern,
  MIN_BPM,
  type NoteDivision,
  type StepRun,
  type Transport,
  barSamples,
  barStart,
  divisionSamples,
  gridBoundary,
  gridIndexAt,
  isNoteDivision,
  patternRuns,
  runAt,
  sanitizeTransport,
  stepIndexAt,
  stepStart,
} from './glitch-sequencer-core';

export type WarpKind = 'stutter' | 'reverse' | 'tape' | 'shuffle';
export const WARP_KINDS: readonly WarpKind[] = [
  'stutter',
  'reverse',
  'tape',
  'shuffle',
];

/** The sequencer effects each stage plays. */
export const WARP_FX: Readonly<Record<WarpKind, readonly GlitchFx[]>> =
  Object.freeze({
    stutter: ['stutter'],
    reverse: ['reverse'],
    tape: ['tapestop', 'tapestart'],
    shuffle: ['shuffle'],
  });

// ---------------------------------------------------------------- parameters

export const MAX_REPEATS = 64;
export const MAX_PITCH_STEP_ST = 12;
export const MAX_DECAY_DB = 12;
export const MIN_STUTTER_RATE = 0.25;
export const MAX_STUTTER_RATE = 4;
/** Tape stop: fraction of the run, at its end, faded to silence. */
export const TAPE_FADE_FRACTION = 0.1;
/** Stutter repeats decayed below this (−120 dB) are silent. */
export const MIN_STUTTER_GAIN = 1e-6;

export interface StutterParams {
  /** Slice length (a step can override it). */
  division: NoteDivision;
  /** Repeats per run, 0 = until the run ends (0..64). */
  repeats: number;
  /** Pitch change per repeat, semitones (−12..12). */
  pitchStepSt: number;
  /** Level drop per repeat, dB (0..12). */
  decayDb: number;
}

export interface ReverseParams {
  division: NoteDivision;
}

export interface TapeParams {
  /** Speed curve exponent (0.5..3): 1 = linear speed ramp. */
  curve: number;
}

export type ShuffleOrder = 'random' | 'reverse' | 'swapPairs' | 'custom';
export const SHUFFLE_ORDERS: readonly ShuffleOrder[] = [
  'random',
  'reverse',
  'swapPairs',
  'custom',
];
export const MIN_SLICES = 2;
export const MAX_SLICES = 32;

export interface ShuffleParams {
  /** Equal slices per bar (2..32). */
  slices: number;
  order: ShuffleOrder;
  /** PRNG seed for `random` (uint32). */
  seed: number;
  /** Source slice for each slice (`custom`), length `slices`. */
  custom?: number[];
  /** `random`: a new (still deterministic) order every bar. */
  reseedEachBar: boolean;
}

export const DEFAULT_STUTTER_PARAMS: Readonly<StutterParams> = Object.freeze({
  division: '1/16',
  repeats: 0,
  pitchStepSt: 0,
  decayDb: 1,
});
export const DEFAULT_REVERSE_PARAMS: Readonly<ReverseParams> = Object.freeze({
  division: '1/8',
});
export const DEFAULT_TAPE_PARAMS: Readonly<TapeParams> = Object.freeze({
  curve: 1,
});
export const DEFAULT_SHUFFLE_PARAMS: Readonly<ShuffleParams> = Object.freeze({
  slices: 8,
  order: 'random',
  seed: 1,
  reseedEachBar: false,
});

const division = (v: unknown, d: NoteDivision) => (isNoteDivision(v) ? v : d);

export function sanitizeStutterParams(
  p: Partial<StutterParams>,
): StutterParams {
  const d = DEFAULT_STUTTER_PARAMS;
  return {
    division: division(p.division, d.division),
    repeats: Math.round(num(p.repeats, 0, MAX_REPEATS, d.repeats)),
    pitchStepSt: num(
      p.pitchStepSt,
      -MAX_PITCH_STEP_ST,
      MAX_PITCH_STEP_ST,
      d.pitchStepSt,
    ),
    decayDb: num(p.decayDb, 0, MAX_DECAY_DB, d.decayDb),
  };
}

export function sanitizeReverseParams(
  p: Partial<ReverseParams>,
): ReverseParams {
  return { division: division(p.division, DEFAULT_REVERSE_PARAMS.division) };
}

export function sanitizeTapeParams(p: Partial<TapeParams>): TapeParams {
  return { curve: num(p.curve, 0.5, 3, DEFAULT_TAPE_PARAMS.curve) };
}

export function sanitizeShuffleParams(
  p: Partial<ShuffleParams>,
): ShuffleParams {
  const d = DEFAULT_SHUFFLE_PARAMS;
  const slices = Math.round(num(p.slices, MIN_SLICES, MAX_SLICES, d.slices));
  const order = SHUFFLE_ORDERS.includes(p.order as ShuffleOrder)
    ? (p.order as ShuffleOrder)
    : d.order;
  const out: ShuffleParams = {
    slices,
    order,
    seed: Math.floor(num(p.seed, 0, 4294967295, d.seed)) >>> 0,
    reseedEachBar:
      typeof p.reseedEachBar === 'boolean' ? p.reseedEachBar : d.reseedEachBar,
  };
  if (Array.isArray(p.custom) || order === 'custom') {
    const src = Array.isArray(p.custom) ? p.custom : [];
    out.custom = Array.from({ length: slices }, (_, i) =>
      Math.round(num(src[i], 0, slices - 1, i)),
    );
  }
  return out;
}

// ---------------------------------------------------------------- pure maths

/** Seeded Fisher–Yates permutation of 0..n−1 (mulberry32). */
export function shuffleOrder(n: number, seed: number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  const rnd = mulberry32(seed);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Source slice for every slice of bar `bar`. */
export function shufflePermutation(p: ShuffleParams, bar: number): number[] {
  const n = p.slices;
  switch (p.order) {
    case 'random':
      return shuffleOrder(
        n,
        p.reseedEachBar ? (p.seed + Math.imul(bar, 0x9e3779b1)) >>> 0 : p.seed,
      );
    case 'reverse':
      return Array.from({ length: n }, (_, i) => n - 1 - i);
    case 'swapPairs':
      return Array.from({ length: n }, (_, i) =>
        i % 2 === 0 ? (i + 1 < n ? i + 1 : i) : i - 1,
      );
    case 'custom':
      return Array.from({ length: n }, (_, i) => p.custom?.[i] ?? i);
  }
}

export type TapeDirection = 'stop' | 'start';

/** Tape speed at run progress u (0..1). */
export function tapeSpeed(
  dir: TapeDirection,
  u: number,
  curve: number,
): number {
  const v = Math.min(1, Math.max(0, u));
  return dir === 'stop' ? (1 - v) ** curve : v ** curve;
}

/** Tape pitch, semitones: 12·log2(speed) (−∞ when stopped). */
export function tapePitchSt(
  dir: TapeDirection,
  u: number,
  curve: number,
): number {
  return 12 * Math.log2(tapeSpeed(dir, u, curve));
}

/** ∫₀ᵘ speed: distance travelled, as a fraction of the run length. */
export function tapeProgress(
  dir: TapeDirection,
  u: number,
  curve: number,
): number {
  const v = Math.min(1, Math.max(0, u));
  const c1 = curve + 1;
  return dir === 'stop' ? (1 - (1 - v) ** c1) / c1 : v ** c1 / c1;
}

export interface Segment {
  kind: 'dry' | 'linear' | 'tape';
  /** First output frame. */
  t0: number;
  /** One past the last output frame. */
  t1: number;
  /** Read position at t0. */
  p0: number;
  /** Read speed (linear). */
  rate: number;
  gain: number;
  /** Tape only. */
  dir?: TapeDirection;
  D?: number;
  curve?: number;
}

const DRY_FOREVER: Segment = Object.freeze({
  kind: 'dry',
  t0: -Infinity,
  t1: Infinity,
  p0: 0,
  rate: 1,
  gain: 1,
});

export function segmentPosition(s: Segment, t: number): number {
  if (s.kind === 'dry') return t;
  if (s.kind === 'linear') return s.p0 + s.rate * (t - s.t0);
  const D = s.D ?? 1;
  return s.p0 + D * tapeProgress(s.dir ?? 'stop', (t - s.t0) / D, s.curve ?? 1);
}

export function segmentGain(s: Segment, t: number): number {
  if (s.kind !== 'tape' || s.dir !== 'stop') return s.gain;
  const u = Math.min(1, Math.max(0, (t - s.t0) / (s.D ?? 1)));
  return s.gain * Math.min(1, (1 - u) / TAPE_FADE_FRACTION);
}

interface Ctx {
  tr: Transport;
  run: ActiveRun;
  t: number;
}

function stutterSegment(p: StutterParams, { tr, run, t }: Ctx): Segment {
  const L = divisionSamples(tr.bpm, tr.sampleRate, run.division ?? p.division);
  const r = gridIndexAt(run.t0, L, t);
  if (p.repeats > 0 && r >= p.repeats) {
    return {
      ...DRY_FOREVER,
      t0: gridBoundary(run.t0, L, p.repeats),
      t1: run.t1,
    };
  }
  const tr0 = gridBoundary(run.t0, L, r);
  const trEnd = Math.min(gridBoundary(run.t0, L, r + 1), run.t1);
  const rate = Math.min(
    MAX_STUTTER_RATE,
    Math.max(MIN_STUTTER_RATE, 2 ** ((r * p.pitchStepSt) / 12)),
  );
  const decay = 10 ** ((-p.decayDb * r) / 20);
  const gain = decay < MIN_STUTTER_GAIN ? 0 : decay; // below −120 dB: silent
  // Source slice: long enough that no 1x repeat wraps (repeat durations are ⌊L⌋ or ⌈L⌉).
  const Ls = Math.ceil(L);
  const wrapAt = (m: number) => tr0 + Math.ceil((m * Ls) / rate);
  let m = Math.floor(((t - tr0) * rate) / Ls);
  while (m > 0 && wrapAt(m) > t) m--;
  while (wrapAt(m + 1) <= t) m++;
  const t0 = wrapAt(m);
  return {
    kind: 'linear',
    t0,
    t1: Math.min(wrapAt(m + 1), trEnd),
    p0: run.t0 + (rate * (t0 - tr0) - m * Ls),
    rate,
    gain,
  };
}

function reverseSegment(p: ReverseParams, { tr, run, t }: Ctx): Segment {
  const L = divisionSamples(tr.bpm, tr.sampleRate, run.division ?? p.division);
  const r = gridIndexAt(run.t0, L, t);
  const t0 = gridBoundary(run.t0, L, r);
  return {
    kind: 'linear',
    t0,
    t1: Math.min(gridBoundary(run.t0, L, r + 1), run.t1),
    p0: t0 - 1,
    rate: -1,
    gain: 1,
  };
}

function tapeSegment(p: TapeParams, { run }: Ctx): Segment {
  return {
    kind: 'tape',
    t0: run.t0,
    t1: run.t1,
    p0: run.t0,
    rate: 1,
    gain: 1,
    dir: run.fx === 'tapestart' ? 'start' : 'stop',
    D: Math.max(1, run.t1 - run.t0),
    curve: p.curve,
  };
}

function shuffleSegment(p: ShuffleParams, { tr, run, t }: Ctx): Segment {
  const bs = barStart(tr, run.bar);
  const S = barSamples(tr.bpm, tr.sampleRate) / p.slices;
  const j = Math.min(p.slices - 1, Math.max(0, gridIndexAt(bs, S, t)));
  const sliceStart = gridBoundary(bs, S, j);
  const sliceEnd = gridBoundary(bs, S, j + 1);
  const q = shufflePermutation(p, run.bar)[j];
  // No bar before the origin: a slice that would come from it plays straight (q = j).
  const straight = q > j && run.bar <= 0;
  const srcBar = q <= j || straight ? run.bar : run.bar - 1;
  const srcStart = straight
    ? sliceStart
    : gridBoundary(barStart(tr, srcBar), S, q);
  const t0 = Math.max(sliceStart, run.t0);
  return {
    kind: 'linear',
    t0,
    t1: Math.min(sliceEnd, run.t1),
    p0: srcStart + (t0 - sliceStart),
    rate: 1,
    gain: 1,
  };
}

// ---------------------------------------------------------------- the stage

export type WarpParamPatch = Partial<StutterParams> &
  Partial<TapeParams> &
  Partial<ShuffleParams>;

export interface WarpStageOptions {
  sampleRate: number;
  kind: WarpKind;
  params?: WarpParamPatch;
  pattern?: GlitchPattern;
  /** null = no transport (stopped): the stage is a wire. */
  transport?: Transport | null;
  /** Crossfade length at segment edges, samples (default 2 ms). */
  fadeSamples?: number;
}

type KindParams = StutterParams | ReverseParams | TapeParams | ShuffleParams;

function sanitizeFor(kind: WarpKind, p: WarpParamPatch): KindParams {
  switch (kind) {
    case 'stutter':
      return sanitizeStutterParams(p);
    case 'reverse':
      return sanitizeReverseParams(p);
    case 'tape':
      return sanitizeTapeParams(p);
    case 'shuffle':
      return sanitizeShuffleParams(p);
  }
}

/** Ring length: the oldest read is 1 bar back (2 for shuffle) at the slowest tempo, plus margin. */
export function warpCapacitySamples(
  kind: WarpKind,
  sampleRate: number,
): number {
  const bars = kind === 'shuffle' ? 2 : 1;
  return Math.ceil(bars * barSamples(MIN_BPM, sampleRate) + 0.5 * sampleRate);
}

export class WarpStage {
  readonly sampleRate: number;
  readonly kind: WarpKind;
  private p: KindParams;
  private runs: StepRun[] = [];
  private ownRuns = false;
  private tr: Transport | null;
  private readonly ring: CaptureRing;
  private readonly X: number;
  private seg: Segment = DRY_FOREVER;
  private prev: Segment = DRY_FOREVER;
  private segValid = false;
  private readonly frame = new Float64Array(2);

  constructor(o: WarpStageOptions) {
    this.sampleRate = o.sampleRate;
    this.kind = o.kind;
    this.p = sanitizeFor(o.kind, o.params ?? {});
    this.tr = o.transport ? sanitizeTransport(o.transport) : null;
    this.ring = new CaptureRing(2, warpCapacitySamples(o.kind, o.sampleRate));
    this.X = Math.max(1, Math.round(o.fadeSamples ?? fadeLength(o.sampleRate)));
    this.setPattern(o.pattern ?? []);
  }

  get params(): Readonly<KindParams> {
    return this.p;
  }

  setParams(patch: WarpParamPatch): void {
    this.p = sanitizeFor(this.kind, { ...this.p, ...patch });
    this.segValid = false;
  }

  setPattern(pattern: GlitchPattern): void {
    const own = WARP_FX[this.kind];
    this.runs = patternRuns(pattern).filter((r) => own.includes(r.fx));
    this.ownRuns = this.runs.length > 0;
    this.segValid = false;
  }

  setTransport(tr: Transport | null): void {
    this.tr = tr ? sanitizeTransport(tr) : null;
    this.segValid = false;
  }

  /** The segment playing at frame t (without the crossfade). */
  segmentAt(t: number): Segment {
    const tr = this.tr;
    if (!tr || !this.ownRuns) return DRY_FOREVER;
    const run = runAt(this.runs, tr, t);
    if (!run) {
      const g = stepIndexAt(tr, t);
      return {
        ...DRY_FOREVER,
        t0: stepStart(tr, g),
        t1: stepStart(tr, g + 1),
      };
    }
    const c: Ctx = { tr, run, t };
    switch (this.kind) {
      case 'stutter':
        return stutterSegment(this.p as StutterParams, c);
      case 'reverse':
        return reverseSegment(this.p as ReverseParams, c);
      case 'tape':
        return tapeSegment(this.p as TapeParams, c);
      case 'shuffle':
        return shuffleSegment(this.p as ShuffleParams, c);
    }
  }

  /** Read position at frame t (without the crossfade). */
  positionAt(t: number): number {
    return segmentPosition(this.segmentAt(t), t);
  }

  private value(s: Segment, t: number, ch: number, dry: number): number {
    if (s.kind === 'dry') return dry;
    return segmentGain(s, t) * this.ring.read(ch, segmentPosition(s, t));
  }

  /** Processes n frames starting at absolute frame `frame`. Missing inputs are silence. */
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
    frame: number,
  ): void {
    if (this.ring.written !== frame) this.ring.seek(frame);
    const nCh = output.length;
    const fast = !this.tr || !this.ownRuns;
    for (let i = 0; i < n; i++) {
      const t = frame + i;
      for (let c = 0; c < 2; c++) {
        const src = input[c] ?? input[0];
        const v = src ? src[i] : 0;
        this.frame[c] = Number.isFinite(v) ? v : 0;
      }
      this.ring.writeFrame(this.frame);
      if (fast) {
        for (let c = 0; c < nCh; c++) output[c][i] = this.frame[c < 2 ? c : 0];
        continue;
      }
      if (!this.segValid || t < this.seg.t0 || t >= this.seg.t1) {
        this.seg = this.segmentAt(t);
        this.prev = Number.isFinite(this.seg.t0)
          ? this.segmentAt(this.seg.t0 - 1)
          : DRY_FOREVER;
        this.segValid = true;
      }
      const seg = this.seg;
      const k = t - seg.t0;
      const mix =
        k < this.X && !(seg.kind === 'dry' && this.prev.kind === 'dry');
      const w = mix ? crossfadeWeight(k, this.X) : 1;
      for (let c = 0; c < nCh; c++) {
        const ch = c < 2 ? c : 0;
        const dry = this.frame[ch];
        let y = this.value(seg, t, ch, dry);
        if (mix) y = w * y + (1 - w) * this.value(this.prev, t, ch, dry);
        output[c][i] = y;
      }
    }
  }
}
