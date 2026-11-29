/**
 * FM / phase-modulation operator pair for the bass sound-design lesson. Pure maths, shared by
 * bass.worklet.ts (processor `fl-bass-fm`) and the offline safety render.
 *
 *   modulator:  m = sin(2π·φm + feedback·(m₁ + m₂)/2)      φm runs at ratio × carrier frequency
 *   carrier:    y = amp(t) · level · sin(2π·φc + index(t)·m)
 *   index(t) = clamp(index + indexEnv.amount · indexEnv(t), 0, MAX_FM_INDEX)
 *
 * This is phase modulation, which is what "FM" synths (Yamaha DX7, Serum's FM) actually do: with
 * a sine modulator the spectrum is the same as FM, lines at fc + n·fm with amplitudes J_n(index)
 * (Bessel functions of the first kind). The modulator's self-feedback averages its last two
 * outputs, the DX7 trick that stops the feedback loop from oscillating at Nyquist; feedback
 * bends the modulator from a sine towards a sawtooth.
 *
 * Band-limiting: a time-varying index and feedback cannot be a static PeriodicWave, so the pair
 * is computed at 4× the sample rate (by default) and decimated through the anti-alias FIR in
 * bass-oversample.ts. Most energy sits inside Carson's bandwidth 2·(index + 1)·fm, which for a
 * bass note (55 Hz, ratio 1, index 12) is 1.4 kHz, far below Nyquist, so bass notes hardly alias
 * even without oversampling (110 Hz, index 12, full feedback: the largest off-harmonic component
 * below 20 kHz is −94 dB re the strongest harmonic at 1× and at 4×). Oversampling matters for
 * bright, high patches: a 440 Hz screech at ratio 3, index 12 aliases at −44 dB at 1× and −96 dB
 * at 4× (bass-fm-core.test.ts checks > −70 dB and < −80 dB). The decimator delays the output by
 * 16 samples at 4×.
 */

import {
  type OversampleFactor,
  Oversampler,
  decimationLatency,
} from './bass-oversample';
import { Smoother, num, sanitizeAdsr } from './bass-util';
import { dbToGain } from './db';
import {
  type AdsrParams,
  ENV_IDLE,
  type EnvState,
  envLevel,
  envNoteOff,
  envNoteOn,
  envStage,
} from './synth-core';

export const MAX_FM_INDEX = 12;
export const MAX_FM_FEEDBACK = 1;
export const MIN_FM_RATIO = 0.25;
export const MAX_FM_RATIO = 16;
export const MIN_FM_LEVEL_DB = -60;
export const MAX_FM_INDEX_ENV_AMOUNT = MAX_FM_INDEX;

export interface FmIndexEnvelope extends AdsrParams {
  /** Index added at the envelope's peak (negative values subtract). */
  amount: number;
}

export interface FmParams {
  /** Modulator frequency / carrier frequency. Integer ratios give harmonic spectra. */
  ratio: number;
  /** Static modulation index (peak phase deviation, radians). 0 = a pure carrier sine. */
  index: number;
  /** Modulator self-feedback, 0..MAX_FM_FEEDBACK. */
  feedback: number;
  indexEnv: FmIndexEnvelope;
  /** Amplitude envelope, gated by noteOn/noteOff. */
  ampEnv: AdsrParams;
  /** Output level, dB (≤ 0). */
  levelDb: number;
  /** true = index 0 and no feedback: the bare carrier sine. */
  bypass: boolean;
}

export const DEFAULT_FM_PARAMS: Readonly<FmParams> = Object.freeze({
  ratio: 1,
  index: 2,
  feedback: 0,
  indexEnv: Object.freeze({
    attack: 0.005,
    decay: 0.3,
    sustain: 0.3,
    release: 0.2,
    curve: 'exponential' as const,
    amount: 0,
  }),
  ampEnv: Object.freeze({
    attack: 0.005,
    decay: 0,
    sustain: 1,
    release: 0.08,
    curve: 'linear' as const,
  }),
  levelDb: -6,
  bypass: false,
});

export function sanitizeFmParams(p: Partial<FmParams>): FmParams {
  const d = DEFAULT_FM_PARAMS;
  const env = p.indexEnv;
  return {
    ratio: num(p.ratio, MIN_FM_RATIO, MAX_FM_RATIO, d.ratio),
    index: num(p.index, 0, MAX_FM_INDEX, d.index),
    feedback: num(p.feedback, 0, MAX_FM_FEEDBACK, d.feedback),
    indexEnv: {
      ...sanitizeAdsr(env, d.indexEnv),
      amount: num(
        env?.amount,
        -MAX_FM_INDEX_ENV_AMOUNT,
        MAX_FM_INDEX_ENV_AMOUNT,
        d.indexEnv.amount,
      ),
    },
    ampEnv: sanitizeAdsr(p.ampEnv, d.ampEnv),
    levelDb: num(p.levelDb, MIN_FM_LEVEL_DB, 0, d.levelDb),
    bypass: typeof p.bypass === 'boolean' ? p.bypass : d.bypass,
  };
}

/** Merges a patch (nested envelopes merge field by field) and sanitises. */
export function mergeFmParams(
  base: FmParams,
  patch: Partial<FmParams>,
): FmParams {
  return sanitizeFmParams({
    ...base,
    ...patch,
    indexEnv: { ...base.indexEnv, ...patch.indexEnv },
    ampEnv: { ...base.ampEnv, ...patch.ampEnv },
  });
}

/** Index at envelope level `level` (0..1): index + amount·level, clamped to 0..MAX_FM_INDEX. */
export function instantaneousIndex(
  index: number,
  env: FmIndexEnvelope,
  level: number,
): number {
  return Math.min(MAX_FM_INDEX, Math.max(0, index + env.amount * level));
}

/** Bessel function of the first kind, integer order n (periodic trapezoid rule, ~1e-15). */
export function besselJ(n: number, x: number): number {
  // J_n(x) = 1/(2π) ∫_0^{2π} cos(nτ − x·sin τ) dτ. The integrand is periodic and smooth, so the
  // trapezoid rule with M points is exact up to terms of order J_{n±M}(x), negligible here.
  const m = 64 + 2 * Math.ceil(Math.abs(x) + Math.abs(n));
  let s = 0;
  for (let k = 0; k < m; k++) {
    const t = (2 * Math.PI * k) / m;
    s += Math.cos(n * t - x * Math.sin(t));
  }
  const v = s / m;
  return Math.abs(v) < 1e-15 ? 0 : v;
}

/** Carson's rule: bandwidth holding about 98 % of an FM signal's power. */
export function carsonBandwidthHz(modulatorHz: number, index: number): number {
  return 2 * (index + 1) * modulatorHz;
}

export interface SpectrumLine {
  hz: number;
  amplitude: number;
}

/**
 * Predicted spectrum of sin(2π·fc·t + index·sin(2π·ratio·fc·t)) (no feedback): lines at
 * fc + n·fm, n = −maxN..maxN, amplitude J_n(index). Negative frequencies fold onto positive ones
 * with their sign flipped (sin(−x) = −sin(x)) and coinciding lines add. The DC line is dropped.
 */
export function fmSpectrum(
  carrierHz: number,
  ratio: number,
  index: number,
  maxN: number,
): SpectrumLine[] {
  const lines = new Map<number, SpectrumLine & { signed: number }>();
  const fm = ratio * carrierHz;
  for (let n = -maxN; n <= maxN; n++) {
    const f = carrierHz + n * fm;
    const hz = Math.round(Math.abs(f) * 1e9) / 1e9;
    if (hz === 0) continue;
    const a = besselJ(n, index) * Math.sign(f);
    const line = lines.get(hz) ?? { hz, amplitude: 0, signed: 0 };
    line.signed += a;
    line.amplitude = Math.abs(line.signed);
    lines.set(hz, line);
  }
  return [...lines.values()]
    .map(({ hz, amplitude }) => ({ hz, amplitude }))
    .sort((a, b) => a.hz - b.hz);
}

export interface FmOptions {
  sampleRate: number;
  /** Internal rate multiplier. Default 4. 1 = no oversampling (exact, for tests and plots). */
  oversample?: OversampleFactor;
  params?: Partial<FmParams>;
}

/** The operator pair as a mono sound source. Writes the same signal to every output channel. */
export class FmOperatorPair {
  readonly sampleRate: number;
  readonly oversample: OversampleFactor;
  /** Decimator delay, base-rate samples. */
  readonly latencySamples: number;
  private p: FmParams;
  private readonly os: Oversampler;
  private hz = 110;
  private phaseC = 0;
  private phaseM = 0;
  private m1 = 0;
  private m2 = 0;
  private frame = 0;
  private amp: EnvState = ENV_IDLE;
  private idx: EnvState = ENV_IDLE;
  private readonly sIndex: Smoother;
  private readonly sFeedback: Smoother;
  private readonly sRatio: Smoother;
  private readonly sLevel: Smoother;
  // per-sample constants read by `gen` (hoisted so the hot loop allocates no closure)
  private kDc = 0;
  private kDm = 0;
  private kIndex = 0;
  private kFb = 0;
  private kGain = 0;
  /** One high-rate sample of the pair. */
  private readonly gen = (): number => {
    const m = Math.sin(
      2 * Math.PI * this.phaseM + this.kFb * 0.5 * (this.m1 + this.m2),
    );
    this.m2 = this.m1;
    this.m1 = m;
    const y = Math.sin(2 * Math.PI * this.phaseC + this.kIndex * m);
    this.phaseC += this.kDc;
    this.phaseM += this.kDm;
    if (this.phaseC >= 1) this.phaseC -= Math.floor(this.phaseC);
    if (this.phaseM >= 1) this.phaseM -= Math.floor(this.phaseM);
    return this.kGain * y;
  };

  constructor(o: FmOptions) {
    this.sampleRate = o.sampleRate;
    this.oversample = o.oversample ?? 4;
    this.os = new Oversampler(this.oversample);
    this.latencySamples = decimationLatency(this.oversample);
    this.p = sanitizeFmParams({ ...DEFAULT_FM_PARAMS, ...o.params });
    this.sIndex = new Smoother(this.p.bypass ? 0 : this.p.index, o.sampleRate);
    this.sFeedback = new Smoother(
      this.p.bypass ? 0 : this.p.feedback,
      o.sampleRate,
    );
    this.sRatio = new Smoother(this.p.ratio, o.sampleRate);
    this.sLevel = new Smoother(dbToGain(this.p.levelDb), o.sampleRate);
  }

  get params(): Readonly<FmParams> {
    return this.p;
  }

  /** Live changes glide over 10 ms; while silent (no note sounding) they apply at once. */
  setParams(patch: Partial<FmParams>): void {
    this.p = mergeFmParams(this.p, patch);
    const now = !this.active;
    const to = (s: Smoother, v: number) => (now ? s.reset(v) : s.set(v));
    to(this.sIndex, this.p.bypass ? 0 : this.p.index);
    to(this.sFeedback, this.p.bypass ? 0 : this.p.feedback);
    to(this.sRatio, this.p.ratio);
    to(this.sLevel, dbToGain(this.p.levelDb));
  }

  private get now(): number {
    return this.frame / this.sampleRate;
  }

  /** True while the amplitude envelope is above zero (gate on, or releasing). */
  get active(): boolean {
    return envStage(this.p.ampEnv, this.amp, this.now) !== 'idle';
  }

  /** Starts (or retriggers, legato) a note at `hz`. From silence the phases restart at 0. */
  noteOn(hz: number): void {
    if (!(hz > 0) || !Number.isFinite(hz)) return;
    if (!this.active) {
      this.phaseC = 0;
      this.phaseM = 0;
      this.m1 = 0;
      this.m2 = 0;
      this.os.reset();
    }
    this.hz = Math.min(hz, this.sampleRate / 2);
    const t = this.now;
    this.amp = envNoteOn(this.p.ampEnv, this.amp, t);
    this.idx = envNoteOn(this.p.indexEnv, this.idx, t);
  }

  noteOff(): void {
    const t = this.now;
    this.amp = envNoteOff(this.p.ampEnv, this.amp, t);
    this.idx = envNoteOff(this.p.indexEnv, this.idx, t);
  }

  /** Fills `n` samples of every channel in `out`. */
  process(out: Float32Array[], n: number): void {
    const first = out[0];
    if (!first) return;
    const L = this.oversample;
    const p = this.p;
    for (let i = 0; i < n; i++) {
      const t = this.now;
      this.frame++;
      const a = envLevel(p.ampEnv, this.amp, t);
      if (a === 0 && !this.active) {
        first[i] = 0;
        continue;
      }
      const index = instantaneousIndex(
        this.sIndex.next(),
        p.indexEnv,
        p.bypass ? 0 : envLevel(p.indexEnv, this.idx, t),
      );
      const fb = this.sFeedback.next();
      const ratio = this.sRatio.next();
      const g = a * this.sLevel.next();
      this.kDc = this.hz / (this.sampleRate * L);
      this.kDm = this.kDc * ratio;
      this.kIndex = index;
      this.kFb = fb;
      this.kGain = g;
      first[i] = this.os.decimate(this.gen);
    }
    for (let c = 1; c < out.length; c++) out[c].set(first.subarray(0, n));
  }
}
