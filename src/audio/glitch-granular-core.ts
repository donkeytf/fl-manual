/**
 * Granular engine for the glitch and granular lesson. Pure maths, shared by glitch.worklet.ts
 * (processor `fl-glitch-granular`) and the offline safety render.
 *
 * A grain is a short windowed read of the source: `length` samples starting at `position`,
 * read at `rate` (pitch) with cubic interpolation, panned by a balance gain. The scheduler starts
 * one grain every fs/density samples (optionally jittered by up to ±half an interval) and draws,
 * in a fixed order from a seeded mulberry32 PRNG: onset jitter, spray, pitch spread, pan. So the
 * same seed and settings always give the same cloud. Every freeze run and every new transport
 * (a new play) restarts the scheduler from the seed, so each one sounds the same.
 *
 * Parameters (ranges from the brief): grain size 5–500 ms; density 1–400 grains/s, lowered so the
 * overlap (density × size) stays ≤ 100 (MAX_OVERLAP, under the 128-grain cap); position 0..1 of a 2 s window behind the newest audio, plus a scan rate;
 * spray (random position jitter, ±ms); pitch (semitones) and random pitch spread (±st), with
 * pitch + spread ≤ 24 st (4×, what the capture ring is sized for); window
 * (Hann, Gaussian σ = 0.15, trapezoid with 25 % ramps); stereo spread (random balance ±);
 * freeze (position held, recording stopped); jitter; mix; output trim.
 *
 * Normalisation: the expected sum of the windows at any moment is overlap × mean(window), so
 * every grain is scaled by 1 / max(1, overlap × mean(window)). A coherent source (frozen grains
 * reading the same spot) then sums to its own level on average. At overlap 2 the Gaussian and
 * trapezoid sums ripple up to 4/3 of the mean; from overlap 4 the ripple is under 5 %. Uncorrelated
 * grains (spray, pitch spread) sum in power, so they come out quieter than the input; presets add
 * make-up gain. The safety limiter catches whatever is left (glitch-safety.test.ts).
 *
 * GranularStage runs the engine on its own input, recorded into a CaptureRing (stream mode):
 * - `cloud` mode: always on, wet/dry `mix`. The read head sits `position` × 2 s behind the newest
 *   audio and moves through it at `scan` (1 = real time, so the lag stays put; 0 = stands still
 *   until it falls off the window and jumps back; 2 = catches up and jumps back). `freeze` stops
 *   recording and holds the head, once enough audio is recorded.
 * - `steps` mode: a wire except during `freeze` runs of the glitch sequencer. A freeze run lets
 *   the first grain's worth of audio through dry (the downbeat plays), then stops recording and
 *   plays a cloud of grains from the run start until the run ends. The cloud starts full (warm
 *   start: grains already part-way through their window), and dry and wet crossfade over 2 ms.
 * Grain positions are clamped so a grain never reads audio not yet recorded or already
 * overwritten.
 */

import { Smoother, num } from './bass-util';
import { dbToGain } from './db';
import {
  CaptureRing,
  type SampleSource,
  fadeLength,
  mulberry32,
} from './glitch-buffer-core';
import {
  type ActiveRun,
  type GlitchPattern,
  type StepRun,
  type Transport,
  patternRuns,
  runAt,
  sanitizeTransport,
  stepIndexAt,
  stepStart,
} from './glitch-sequencer-core';

export type GrainWindow = 'hann' | 'gaussian' | 'trapezoid';
export const GRAIN_WINDOWS: readonly GrainWindow[] = [
  'hann',
  'gaussian',
  'trapezoid',
];
export const GAUSSIAN_SIGMA = 0.15;
export const TRAPEZOID_RAMP = 0.25;
export const MAX_GRAINS = 128;
/** Largest density × size accepted (density is lowered to fit), below MAX_GRAINS with room for jitter. */
export const MAX_OVERLAP = 100;
/** Highest grain pitch including the spread, semitones (4× speed: the capture ring is sized for it). */
export const MAX_GRAIN_PITCH_ST = 24;
/** Span of `position` behind the newest audio, s. */
export const POSITION_WINDOW_SECONDS = 2;
export const MIN_GRAIN_MS = 5;
export const MAX_GRAIN_MS = 500;
export const MAX_DENSITY = 400;
export const MAX_SPRAY_MS = 1000;

export type GranularMode = 'cloud' | 'steps';

export interface GranularParams {
  mode: GranularMode;
  /** Grain length, ms (5..500). */
  sizeMs: number;
  /** Grains per second (1..400). */
  density: number;
  /** Read head, 0 = newest audio .. 1 = 2 s back. */
  position: number;
  /** Head speed through the audio, × real time (−2..2). */
  scan: number;
  /** Random position jitter, ± ms (0..1000). */
  sprayMs: number;
  /** Grain pitch, semitones (−24..24). */
  pitchSt: number;
  /** Random pitch spread, ± semitones (0..24). */
  pitchSpreadSt: number;
  window: GrainWindow;
  /** Random balance per grain, ± (0..1). */
  stereoSpread: number;
  /** Hold the head and stop recording (cloud mode). */
  freeze: boolean;
  /** Onset jitter, fraction of the interval (0..1, ± half of it). */
  jitter: number;
  /** Wet share while active (0..1). */
  mix: number;
  /** Wet trim, dB (−24..12). */
  outputDb: number;
}

export const DEFAULT_GRANULAR_PARAMS: Readonly<GranularParams> = Object.freeze({
  mode: 'steps',
  sizeMs: 80,
  density: 40,
  position: 0,
  scan: 1,
  sprayMs: 20,
  pitchSt: 0,
  pitchSpreadSt: 0,
  window: 'hann',
  stereoSpread: 0.3,
  freeze: false,
  jitter: 0,
  mix: 1,
  outputDb: 0,
});

export function sanitizeGranularParams(
  p: Partial<GranularParams>,
): GranularParams {
  const d = DEFAULT_GRANULAR_PARAMS;
  const sizeMs = num(p.sizeMs, MIN_GRAIN_MS, MAX_GRAIN_MS, d.sizeMs);
  const pitchSt = num(p.pitchSt, -24, 24, d.pitchSt);
  return {
    mode: p.mode === 'cloud' || p.mode === 'steps' ? p.mode : d.mode,
    sizeMs,
    // overlap = density × size stays ≤ MAX_OVERLAP, so the normalisation matches what sounds
    density: Math.min(
      num(p.density, 1, MAX_DENSITY, d.density),
      (MAX_OVERLAP * 1000) / sizeMs,
    ),
    position: num(p.position, 0, 1, d.position),
    scan: num(p.scan, -2, 2, d.scan),
    sprayMs: num(p.sprayMs, 0, MAX_SPRAY_MS, d.sprayMs),
    pitchSt,
    // pitch + spread ≤ 24 st: a grain never reads more than 4× ahead
    pitchSpreadSt: Math.min(
      num(p.pitchSpreadSt, 0, 24, d.pitchSpreadSt),
      MAX_GRAIN_PITCH_ST - Math.max(0, pitchSt),
    ),
    window: GRAIN_WINDOWS.includes(p.window as GrainWindow)
      ? (p.window as GrainWindow)
      : d.window,
    stereoSpread: num(p.stereoSpread, 0, 1, d.stereoSpread),
    freeze: typeof p.freeze === 'boolean' ? p.freeze : d.freeze,
    jitter: num(p.jitter, 0, 1, d.jitter),
    mix: num(p.mix, 0, 1, d.mix),
    outputDb: num(p.outputDb, -24, 12, d.outputDb),
  };
}

// ---------------------------------------------------------------- windows

const GAUSS_EDGE = Math.exp(-0.5 * (0.5 / GAUSSIAN_SIGMA) ** 2);

/** Window value at x (0..1 across the grain); 0 outside. Peak 1 at x = 0.5. */
export function windowValue(shape: GrainWindow, x: number): number {
  if (!(x > 0 && x < 1)) return 0;
  switch (shape) {
    case 'hann':
      return 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
    case 'gaussian': {
      // shifted and rescaled so it reaches 0 at the edges (no click)
      const g = Math.exp(-0.5 * ((x - 0.5) / GAUSSIAN_SIGMA) ** 2);
      return (g - GAUSS_EDGE) / (1 - GAUSS_EDGE);
    }
    case 'trapezoid':
      if (x < TRAPEZOID_RAMP) return x / TRAPEZOID_RAMP;
      if (x > 1 - TRAPEZOID_RAMP) return (1 - x) / TRAPEZOID_RAMP;
      return 1;
  }
}

function simpson(f: (x: number) => number, n = 8192): number {
  const h = 1 / n;
  let s = f(0) + f(1);
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(i * h);
  return (s * h) / 3;
}

const meanCache = new Map<GrainWindow, [number, number]>();

function moments(shape: GrainWindow): [number, number] {
  let m = meanCache.get(shape);
  if (!m) {
    if (shape === 'hann') m = [0.5, 3 / 8];
    else if (shape === 'trapezoid')
      m = [1 - TRAPEZOID_RAMP, 1 - (4 * TRAPEZOID_RAMP) / 3];
    else
      m = [
        simpson((x) => windowValue(shape, x)),
        simpson((x) => windowValue(shape, x) ** 2),
      ];
    meanCache.set(shape, m);
  }
  return m;
}

/** Mean of the window over the grain (∫₀¹ w). */
export function windowMean(shape: GrainWindow): number {
  return moments(shape)[0];
}

/** Mean energy of the window (∫₀¹ w²). */
export function windowEnergy(shape: GrainWindow): number {
  return moments(shape)[1];
}

const TABLE_SIZE = 2048;
const tables = new Map<GrainWindow, Float64Array>();

function windowTable(shape: GrainWindow): Float64Array {
  let t = tables.get(shape);
  if (!t) {
    t = new Float64Array(TABLE_SIZE + 2);
    for (let i = 0; i <= TABLE_SIZE; i++)
      t[i] = windowValue(shape, i / TABLE_SIZE);
    tables.set(shape, t);
  }
  return t;
}

/** Expected number of overlapping grains: density × size. */
export function overlapOf(p: GranularParams): number {
  return (p.density * p.sizeMs) / 1000;
}

/** Per-grain gain: 1 / max(1, overlap × mean(window)). */
export function normalisationGain(p: GranularParams): number {
  return 1 / Math.max(1, overlapOf(p) * windowMean(p.window));
}

// ---------------------------------------------------------------- scheduling

export interface GrainEvent {
  /** First output frame. */
  onset: number;
  /** Length, samples. */
  length: number;
  /** Source position at the onset. */
  position: number;
  /** Read speed, 2^(semitones/12). */
  rate: number;
  gainL: number;
  gainR: number;
}

export type HeadFn = (t: number) => number;
export type ClampFn = (pos: number, length: number, rate: number) => number;

/** Seeded grain scheduler. Four PRNG draws per grain, always in the same order. */
export class GrainScheduler {
  private p: GranularParams;
  private readonly fs: number;
  private rnd: () => number;
  private readonly seed: number;
  private nextBase = 0;
  private pendingOnset = 0;
  private draws: [number, number, number, number] = [0.5, 0.5, 0.5, 0.5];
  private started = false;

  constructor(params: GranularParams, sampleRate: number, seed = 1) {
    this.p = params;
    this.fs = sampleRate;
    this.seed = seed;
    this.rnd = mulberry32(seed);
  }

  setParams(p: GranularParams): void {
    this.p = p;
  }

  get interval(): number {
    return this.fs / this.p.density;
  }

  get isStarted(): boolean {
    return this.started;
  }

  /**
   * Restarts the clock at frame t. `warm` pre-schedules the grains that would already be under
   * way had the cloud been running (onsets t − m·interval with m·interval < length).
   */
  reset(t: number, warm = false, reseed = false): void {
    if (reseed) this.rnd = mulberry32(this.seed);
    const len = this.lengthSamples();
    const m = warm ? Math.max(0, Math.ceil(len / this.interval) - 1) : 0;
    this.nextBase = t - m * this.interval;
    this.started = true;
    this.prepare();
  }

  private lengthSamples(): number {
    return Math.max(1, Math.round((this.p.sizeMs * this.fs) / 1000));
  }

  private prepare(): void {
    const r = this.rnd;
    this.draws = [r(), r(), r(), r()];
    this.pendingOnset = Math.round(
      this.nextBase + this.p.jitter * (this.draws[0] - 0.5) * this.interval,
    );
  }

  /** Onset of the next grain (not yet taken). */
  get nextOnset(): number {
    return this.pendingOnset;
  }

  /** Takes the next grain; `head` is the read head at its onset. */
  take(head: number): GrainEvent {
    const p = this.p;
    const [, ds, dp, dn] = this.draws;
    const spray = (p.sprayMs * this.fs) / 1000;
    const st = p.pitchSt + p.pitchSpreadSt * (2 * dp - 1);
    const pan = p.stereoSpread * (2 * dn - 1);
    const ev: GrainEvent = {
      onset: this.pendingOnset,
      length: this.lengthSamples(),
      position: head + spray * (2 * ds - 1),
      rate: 2 ** (st / 12),
      gainL: pan > 0 ? 1 - pan : 1,
      gainR: pan < 0 ? 1 + pan : 1,
    };
    this.nextBase += this.interval;
    this.prepare();
    return ev;
  }
}

export interface PlanOptions {
  seed?: number;
  head?: HeadFn;
  warm?: boolean;
}

/** All grains with onsets in [from, to) (plus the warm-start ones before `from`). */
export function planGrains(
  params: GranularParams,
  sampleRate: number,
  from: number,
  to: number,
  o: PlanOptions = {},
): GrainEvent[] {
  const s = new GrainScheduler(params, sampleRate, o.seed ?? 1);
  s.reset(from, o.warm ?? false);
  const head = o.head ?? (() => 0);
  const out: GrainEvent[] = [];
  while (s.nextOnset < to) out.push(s.take(head(s.nextOnset)));
  return out;
}

// ---------------------------------------------------------------- engine

interface Grain extends GrainEvent {
  table: Float64Array;
}

export interface GranularEngineOptions {
  sampleRate: number;
  params?: Partial<GranularParams>;
  seed?: number;
}

/** Spawns and sums grains, one frame at a time (tick) or a block at a time (process). */
export class GranularEngine {
  readonly sampleRate: number;
  private p: GranularParams;
  private readonly sched: GrainScheduler;
  private readonly grains: Grain[] = [];
  private gain: number;
  private reseedNext = false;
  private pendingStart = false;
  /** Last tick's output. */
  outL = 0;
  outR = 0;

  constructor(o: GranularEngineOptions) {
    this.sampleRate = o.sampleRate;
    this.p = sanitizeGranularParams({
      ...DEFAULT_GRANULAR_PARAMS,
      ...o.params,
    });
    this.sched = new GrainScheduler(this.p, o.sampleRate, o.seed ?? 1);
    this.gain = normalisationGain(this.p);
  }

  get params(): Readonly<GranularParams> {
    return this.p;
  }

  get activeGrains(): number {
    return this.grains.length;
  }

  setParams(patch: Partial<GranularParams>): void {
    this.p = sanitizeGranularParams({ ...this.p, ...patch });
    this.sched.setParams(this.p);
    this.gain = normalisationGain(this.p);
  }

  /** Drops every grain and restarts the clock at t. */
  reset(t: number, warm = false, reseed = true): void {
    this.grains.length = 0;
    this.reseedNext = false;
    this.pendingStart = false;
    this.sched.reset(t, warm, reseed);
  }

  /**
   * The next tick restarts the clock there with the seed's first values. Grains already sounding
   * play to the end of their window (dropping them would click).
   */
  reseed(): void {
    this.reseedNext = true;
    this.pendingStart = true;
  }

  clear(): void {
    this.grains.length = 0;
    this.outL = 0;
    this.outR = 0;
  }

  tick(t: number, src: SampleSource, head: HeadFn, clamp?: ClampFn): void {
    if (!this.sched.isStarted || this.pendingStart) {
      this.sched.reset(t, false, this.reseedNext);
      this.reseedNext = false;
      this.pendingStart = false;
    }
    while (this.sched.nextOnset <= t) {
      const ev = this.sched.take(head(this.sched.nextOnset));
      if (ev.onset + ev.length <= t) continue; // already over (a long stall)
      if (clamp) ev.position = clamp(ev.position, ev.length, ev.rate);
      if (this.grains.length < MAX_GRAINS)
        this.grains.push({ ...ev, table: windowTable(this.p.window) });
    }
    let l = 0;
    let r = 0;
    const stereo = src.channels > 1;
    for (let i = this.grains.length - 1; i >= 0; i--) {
      const g = this.grains[i];
      const k = t - g.onset;
      if (k >= g.length) {
        this.grains[i] = this.grains[this.grains.length - 1];
        this.grains.pop();
        continue;
      }
      const x = (k / g.length) * TABLE_SIZE;
      const xi = Math.floor(x);
      const w = g.table[xi] + (x - xi) * (g.table[xi + 1] - g.table[xi]);
      if (w === 0) continue;
      const pos = g.position + g.rate * k;
      const a = src.read(0, pos);
      l += w * g.gainL * a;
      r += w * g.gainR * (stereo ? src.read(1, pos) : a);
    }
    this.outL = l * this.gain;
    this.outR = r * this.gain;
  }

  /** Writes n frames of wet output (stereo: out[0], out[1]). */
  process(
    out: Float32Array[],
    n: number,
    frame: number,
    src: SampleSource,
    head: HeadFn,
    clamp?: ClampFn,
  ): void {
    for (let i = 0; i < n; i++) {
      this.tick(frame + i, src, head, clamp);
      if (out[0]) out[0][i] = this.outL;
      if (out[1]) out[1][i] = this.outR;
    }
  }
}

// ---------------------------------------------------------------- stream stage

export interface GranularStageOptions {
  sampleRate: number;
  params?: Partial<GranularParams>;
  pattern?: GlitchPattern;
  transport?: Transport | null;
  seed?: number;
}

/** Capture length: the position window, plus a 500 ms grain at 4× pitch, plus 1 s spray, plus 1 s. */
export function granularCapacitySamples(sampleRate: number): number {
  // a frozen 500 ms grain at 4× (MAX_GRAIN_PITCH_ST) reads 2 s ahead of its start
  return Math.ceil((POSITION_WINDOW_SECONDS + 2 + 1 + 1) * sampleRate);
}

export class GranularStage {
  readonly sampleRate: number;
  private p: GranularParams;
  private readonly engine: GranularEngine;
  private readonly ring: CaptureRing;
  private runs: StepRun[] = [];
  private tr: Transport | null;
  private readonly X: number;
  private readonly frame = new Float64Array(2);
  private wet = 0;
  private outGain: Smoother;
  private headPos = 0;
  private frozen = false;
  private freezeHead = 0;
  private run: ActiveRun | null = null;
  private runChecked = { t0: 0, t1: -1 };
  private runGrabEnd = 0;
  private runHead = 0;
  private activeRunT0 = NaN;

  constructor(o: GranularStageOptions) {
    this.sampleRate = o.sampleRate;
    this.p = sanitizeGranularParams({
      ...DEFAULT_GRANULAR_PARAMS,
      ...o.params,
    });
    this.engine = new GranularEngine({
      sampleRate: o.sampleRate,
      params: this.p,
      seed: o.seed ?? 1,
    });
    this.ring = new CaptureRing(2, granularCapacitySamples(o.sampleRate));
    this.tr = o.transport ? sanitizeTransport(o.transport) : null;
    this.X = fadeLength(o.sampleRate);
    this.outGain = new Smoother(dbToGain(this.p.outputDb), o.sampleRate);
    this.setPattern(o.pattern ?? []);
  }

  get params(): Readonly<GranularParams> {
    return this.p;
  }

  setParams(patch: Partial<GranularParams>): void {
    this.p = sanitizeGranularParams({ ...this.p, ...patch });
    this.engine.setParams(this.p);
    this.outGain.set(dbToGain(this.p.outputDb));
    this.runChecked = { t0: 0, t1: -1 };
  }

  setPattern(pattern: GlitchPattern): void {
    this.runs = patternRuns(pattern).filter((r) => r.fx === 'freeze');
    this.runChecked = { t0: 0, t1: -1 };
  }

  /**
   * A new transport (a new play) restarts the scheduler from its seed, so every play sounds the same.
   * Nothing is cut: sounding grains finish their windows, and a freeze run that loses its transport
   * fades out over the 2 ms crossfade like any run end.
   */
  setTransport(tr: Transport | null): void {
    this.tr = tr ? sanitizeTransport(tr) : null;
    this.runChecked = { t0: 0, t1: -1 };
    if (tr) {
      this.activeRunT0 = NaN;
      this.engine.reseed();
    }
  }

  private lengthSamples(): number {
    return Math.round((this.p.sizeMs * this.sampleRate) / 1000);
  }

  private maxRate(): number {
    return 2 ** ((this.p.pitchSt + this.p.pitchSpreadSt) / 12);
  }

  private positionDelay(): number {
    return this.p.position * POSITION_WINDOW_SECONDS * this.sampleRate;
  }

  /** Audio a frozen cloud needs behind the head before recording may stop, samples. */
  private freezeFill(): number {
    return (
      Math.ceil(this.lengthSamples() * this.maxRate()) +
      Math.ceil((this.p.sprayMs * this.sampleRate) / 1000) +
      8
    );
  }

  private readonly clamp: ClampFn = (pos, length, rate) => {
    const W = this.ring.written;
    const ahead = this.frozen ? rate * length : Math.max(0, rate - 1) * length;
    const hi = W - ahead - 3;
    const lo = W - this.ring.capacity + (this.frozen ? 0 : length) + 4;
    let p = Math.min(pos, hi);
    if (lo <= hi) p = Math.max(p, lo);
    return p;
  };

  private freezeRunAt(t: number): ActiveRun | null {
    if (!this.tr || this.runs.length === 0) return null;
    if (t < this.runChecked.t0 || t >= this.runChecked.t1) {
      this.run = runAt(this.runs, this.tr, t);
      // cache until the run's end, or the next step boundary (runs start on step boundaries)
      const g = stepIndexAt(this.tr, t);
      this.runChecked = this.run
        ? { t0: this.run.t0, t1: this.run.t1 }
        : { t0: stepStart(this.tr, g), t1: stepStart(this.tr, g + 1) };
    }
    return this.run;
  }

  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
    frame: number,
  ): void {
    const p = this.p;
    const nCh = output.length;
    const cloud = p.mode === 'cloud';
    const step = 1 / this.X;
    for (let i = 0; i < n; i++) {
      const t = frame + i;
      for (let c = 0; c < 2; c++) {
        const src = input[c] ?? input[0];
        const v = src ? src[i] : 0;
        this.frame[c] = Number.isFinite(v) ? v : 0;
      }
      const W = this.ring.written;
      let active: boolean;
      let wantFreeze: boolean;
      if (cloud) {
        active = true;
        wantFreeze = p.freeze;
        this.activeRunT0 = NaN;
      } else {
        const run = this.freezeRunAt(t);
        active = run !== null;
        wantFreeze = active;
        if (run && run.t0 !== this.activeRunT0) {
          // a new freeze run: grab from its first frame
          this.activeRunT0 = run.t0;
          this.frozen = false;
          this.runHead = W - this.positionDelay();
          this.runGrabEnd =
            W + Math.min(this.freezeFill(), Math.floor((run.t1 - run.t0) / 2));
        } else if (!run) this.activeRunT0 = NaN;
      }

      if (wantFreeze && !this.frozen) {
        if (cloud && W >= this.positionDelay() + this.freezeFill()) {
          this.frozen = true;
          this.freezeHead = this.headPos;
        } else if (!cloud && W >= this.runGrabEnd) {
          this.frozen = true;
          this.freezeHead = this.runHead;
          this.engine.reset(t, true, true); // every freeze run: same seed, same cloud
        }
      } else if (!wantFreeze && this.frozen) {
        this.frozen = false;
        this.headPos = W - this.positionDelay();
      }

      if (!this.frozen) this.ring.writeFrame(this.frame);

      if (cloud && !this.frozen) {
        this.headPos += p.scan;
        const delay = this.ring.written - this.headPos;
        const span = POSITION_WINDOW_SECONDS * this.sampleRate;
        if (delay < 0 || delay > span)
          this.headPos = this.ring.written - this.positionDelay();
      }

      const target = active && (cloud || this.frozen) ? p.mix : 0;
      if (this.wet < target) this.wet = Math.min(target, this.wet + step);
      else if (this.wet > target) this.wet = Math.max(target, this.wet - step);
      const og = this.outGain.next();

      if (this.wet === 0 && target === 0) {
        if (this.engine.activeGrains > 0) this.engine.clear();
        for (let c = 0; c < nCh; c++) output[c][i] = this.frame[c < 2 ? c : 0];
        continue;
      }
      const head = this.frozen ? this.freezeHead : this.headPos;
      this.engine.tick(t, this.ring, () => head, this.clamp);
      const a = this.wet;
      const wl = this.engine.outL * og;
      const wr = this.engine.outR * og;
      for (let c = 0; c < nCh; c++) {
        const dry = this.frame[c < 2 ? c : 0];
        const w = c === 1 ? wr : wl;
        output[c][i] = dry * (1 - a) + w * a;
      }
    }
  }
}
