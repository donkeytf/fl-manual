/**
 * Distortion as a sound source (bass sound-design lesson). Pure maths, shared by
 * bass.worklet.ts (processor `fl-bass-distortion`) and the offline safety render.
 *
 * Every mode is a static transfer curve f applied to the driven, biased input, with the static
 * offset of the bias removed so silence stays silent:
 *
 *   y = f(g·x + bias) − f(bias)        g = 10^(drive/20) · (1 + 2·folds for the folders)
 *
 * | mode           | f(u)                               | character                              |
 * | -------------- | ---------------------------------- | -------------------------------------- |
 * | `soft`         | tanh(u)                            | soft clip, odd harmonics               |
 * | `hard`         | clamp(u, −1, 1)                    | hard clip, odd harmonics, buzzier      |
 * | `sineFold`     | sin(π/2·u)                         | wavefolder (smooth): ±1 at u = ±1 ± 4k |
 * | `triangleFold` | reflect u back into −1..1          | wavefolder (sharp): identity inside ±1 |
 * | `crush`        | quantise clamp(u) to 2^(1−bits)    | bitcrush, plus sample-and-hold         |
 *
 * - Fold count: the folders' pre-gain 1 + 2·folds makes a full-scale input reflect exactly
 *   `folds` times off the rails (u = 1 + 2n lands on ±1). More folds, more upper harmonics.
 * - Bias makes the curve asymmetric around the operating point, which adds even harmonics. With
 *   bias 0 every curve is odd, so only odd harmonics appear. A 15 Hz DC blocker follows.
 * - Oversampling: the four curve modes run at 4× (default) through bass-oversample.ts, so the
 *   harmonics above Nyquist are filtered instead of folding back (latency 32 samples). Largest
 *   off-harmonic component below 20 kHz, re the strongest harmonic, at 1× -> 4×: 1234 Hz sine,
 *   hard clip at 18 dB drive: −41 -> −68 dB; 110 Hz at −6 dBFS, triangle fold, 6 dB drive:
 *   4 folds −50 -> −83 dB, 8 folds −42 -> −72 dB. The sine folder and tanh are smooth and stay
 *   below −90 dB there. Limit: the triangle folder's corners have unlimited bandwidth, so a high
 *   note at extreme drive × folds (1234 Hz, 18 dB, 2 folds: gain 40) still aliases at −19 dB. `crush`
 *   is not oversampled: its aliasing is the effect. It is delayed by the same 32 samples, so the
 *   stage latency does not depend on the mode (the graph delays the bypass path by it).
 * - Sample-rate reduction: sample-and-hold at `downsampleHz` (0 = off), a phase accumulator,
 *   so non-integer ratios work.
 */

import {
  type OversampleFactor,
  Oversampler,
  oversamplingLatency,
} from './bass-oversample';
import { Smoother, num } from './bass-util';
import { dbToGain } from './db';

export type DistortionMode =
  'soft' | 'hard' | 'sineFold' | 'triangleFold' | 'crush';

export const DISTORTION_MODES: readonly DistortionMode[] = [
  'soft',
  'hard',
  'sineFold',
  'triangleFold',
  'crush',
];

export const MAX_DRIVE_DB = 36;
export const MAX_BIAS = 0.9;
export const MAX_FOLDS = 8;
export const MIN_DOWNSAMPLE_HZ = 50;
export const MAX_DOWNSAMPLE_HZ = 96000;
/**
 * DC blocker corner. A biased curve's output mean depends on the signal, so each note onset is a
 * DC step that the blocker turns into a decaying offset (a thump) with τ = 1/(2π·fc). 15 Hz makes
 * it 10.6 ms (5 Hz: 32 ms) and still costs only about 0.5 dB at E1 (41.2 Hz), the lowest bass
 * note the demos play (−0.2 dB at A1).
 */
export const DC_BLOCK_HZ = 15;

export interface DistortionParams {
  mode: DistortionMode;
  /** Input gain before the curve, dB (0..36). */
  driveDb: number;
  /** Offset added before the curve (−0.9..0.9). Non-zero = asymmetric = even harmonics. */
  bias: number;
  /** Wavefolder fold count (0..8, continuous). Folder modes only. */
  folds: number;
  /** Bitcrush depth (1..16 bits, integer). `crush` only. */
  bits: number;
  /** Sample-and-hold rate, Hz. 0 (or ≥ the sample rate) = off. `crush` only. */
  downsampleHz: number;
  /** Output trim, dB (−36..+6). */
  outputDb: number;
}

export const DEFAULT_DISTORTION_PARAMS: Readonly<DistortionParams> =
  Object.freeze({
    mode: 'soft',
    driveDb: 12,
    bias: 0,
    folds: 1,
    bits: 8,
    downsampleHz: 0,
    outputDb: 0,
  });

export function sanitizeDistortionParams(
  p: Partial<DistortionParams>,
): DistortionParams {
  const d = DEFAULT_DISTORTION_PARAMS;
  const ds = num(p.downsampleHz, 0, MAX_DOWNSAMPLE_HZ, d.downsampleHz);
  return {
    mode: DISTORTION_MODES.includes(p.mode as DistortionMode)
      ? (p.mode as DistortionMode)
      : d.mode,
    driveDb: num(p.driveDb, 0, MAX_DRIVE_DB, d.driveDb),
    bias: num(p.bias, -MAX_BIAS, MAX_BIAS, d.bias),
    folds: num(p.folds, 0, MAX_FOLDS, d.folds),
    bits: Math.round(num(p.bits, 1, 16, d.bits)),
    downsampleHz: ds === 0 ? 0 : Math.max(MIN_DOWNSAMPLE_HZ, ds),
    outputDb: num(p.outputDb, -36, 6, d.outputDb),
  };
}

// ---------------------------------------------------------------- curves

export function softClip(u: number): number {
  return Math.tanh(u);
}

export function hardClip(u: number): number {
  return u > 1 ? 1 : u < -1 ? -1 : u;
}

/** Sine wavefolder: sin(π/2·u). ±1 at u = ±1, folds back past it. */
export function sineFold(u: number): number {
  return Math.sin((Math.PI / 2) * u);
}

/** Triangle wavefolder: identity on −1..1, then reflects off ±1 (period 4). */
export function triangleFold(u: number): number {
  const v = (u + 1) / 4;
  const frac = v - Math.floor(v);
  return 1 - 4 * Math.abs(frac - 0.5);
}

/** Quantiser step for `bits`: 2^(1 − bits) (full scale −1..1). */
export function quantStep(bits: number): number {
  return 2 ** (1 - bits);
}

/** Mid-tread quantiser (0 is a level), odd-symmetric, output clamped to ±1. */
export function quantize(u: number, bits: number): number {
  const step = quantStep(bits);
  const c = hardClip(u);
  const q = Math.sign(c) * step * Math.round(Math.abs(c) / step);
  return hardClip(q) + 0; // + 0 turns −0 into 0
}

/** Gain in front of the curve: drive, times 1 + 2·folds for the wavefolders. */
export function preGain(p: DistortionParams): number {
  const g = dbToGain(p.driveDb);
  return p.mode === 'sineFold' || p.mode === 'triangleFold'
    ? g * (1 + 2 * p.folds)
    : g;
}

function curveOf(p: DistortionParams): (u: number) => number {
  switch (p.mode) {
    case 'soft':
      return softClip;
    case 'hard':
      return hardClip;
    case 'sineFold':
      return sineFold;
    case 'triangleFold':
      return triangleFold;
    case 'crush': {
      const bits = p.bits;
      return (u) => quantize(u, bits);
    }
  }
}

/** The static transfer curve: f(g·x + bias) − f(bias). */
export function transfer(p: DistortionParams, x: number): number {
  const f = curveOf(p);
  return f(preGain(p) * x + p.bias) - f(p.bias);
}

// ---------------------------------------------------------------- stateful helpers

/** Sample-and-hold: takes a new sample whenever the phase (advancing by `ratio`) wraps. */
export class SampleHold {
  private phase = 1;
  private held = 0;

  /** `ratio` = target rate / sample rate. ≥ 1 passes the input through. */
  process(x: number, ratio: number): number {
    if (!(ratio < 1)) {
      this.phase = 1;
      this.held = x;
      return x;
    }
    if (this.phase >= 1 - 1e-9) {
      this.phase -= 1;
      if (this.phase < 0) this.phase = 0;
      this.held = x;
    }
    this.phase += ratio;
    return this.held;
  }
}

/** One-pole DC blocker, y = x − x₁ + R·y₁, corner DC_BLOCK_HZ. */
export class DcBlocker {
  private x1 = 0;
  private y1 = 0;
  private readonly r: number;

  constructor(sampleRate: number, cornerHz = DC_BLOCK_HZ) {
    this.r = Math.exp((-2 * Math.PI * cornerHz) / sampleRate);
  }

  process(x: number): number {
    const y = x - this.x1 + this.r * this.y1;
    this.x1 = x;
    this.y1 = y;
    return y;
  }
}

/** Integer delay line (keeps `crush` aligned with the oversampled modes). Length 0 = wire. */
class Delay {
  private readonly buf: Float64Array;
  private pos = 0;
  constructor(private readonly length: number) {
    this.buf = new Float64Array(Math.max(1, length));
  }
  process(x: number): number {
    if (this.length === 0) return x;
    const y = this.buf[this.pos];
    this.buf[this.pos] = x;
    this.pos = (this.pos + 1) % this.length;
    return y;
  }
}

interface ChannelState {
  os: Oversampler;
  dc: DcBlocker;
  sh: SampleHold;
  delay: Delay;
}

export interface DistorterOptions {
  sampleRate: number;
  /** Default 4. */
  oversample?: OversampleFactor;
  params?: Partial<DistortionParams>;
}

export class Distorter {
  readonly sampleRate: number;
  readonly oversample: OversampleFactor;
  /** Same in every mode, base-rate samples. */
  readonly latencySamples: number;
  private p: DistortionParams;
  private readonly channels: ChannelState[] = [];
  private readonly sDrive: Smoother;
  private readonly sBias: Smoother;
  private readonly sOut: Smoother;
  private gains = new Float64Array(128);
  private biases = new Float64Array(128);
  private outs = new Float64Array(128);
  // per-sample constants read by `shape` (hoisted so the hot loop allocates no closure)
  private kF: (u: number) => number = softClip;
  private kG = 1;
  private kB = 0;
  private kFb = 0;
  private readonly shape = (u: number): number =>
    this.kF(this.kG * u + this.kB) - this.kFb;

  constructor(o: DistorterOptions) {
    this.sampleRate = o.sampleRate;
    this.oversample = o.oversample ?? 4;
    this.latencySamples = oversamplingLatency(this.oversample);
    this.p = sanitizeDistortionParams({
      ...DEFAULT_DISTORTION_PARAMS,
      ...o.params,
    });
    this.sDrive = new Smoother(preGain(this.p), o.sampleRate);
    this.sBias = new Smoother(this.p.bias, o.sampleRate);
    this.sOut = new Smoother(dbToGain(this.p.outputDb), o.sampleRate);
  }

  get params(): Readonly<DistortionParams> {
    return this.p;
  }

  setParams(patch: Partial<DistortionParams>): void {
    this.p = sanitizeDistortionParams({ ...this.p, ...patch });
    this.sDrive.set(preGain(this.p));
    this.sBias.set(this.p.bias);
    this.sOut.set(dbToGain(this.p.outputDb));
  }

  private channel(c: number): ChannelState {
    while (this.channels.length <= c)
      this.channels.push({
        os: new Oversampler(this.oversample),
        dc: new DcBlocker(this.sampleRate),
        sh: new SampleHold(),
        delay: new Delay(this.latencySamples),
      });
    return this.channels[c];
  }

  /** Processes `n` samples. Missing input channels count as silence. */
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
  ): void {
    if (this.gains.length < n) {
      this.gains = new Float64Array(n);
      this.biases = new Float64Array(n);
      this.outs = new Float64Array(n);
    }
    for (let i = 0; i < n; i++) {
      this.gains[i] = this.sDrive.next();
      this.biases[i] = this.sBias.next();
      this.outs[i] = this.sOut.next();
    }
    const p = this.p;
    const f = curveOf(p);
    this.kF = f;
    const crush = p.mode === 'crush';
    const ratio = p.downsampleHz > 0 ? p.downsampleHz / this.sampleRate : 1;
    for (let c = 0; c < output.length; c++) {
      const out = output[c];
      const inp = input[c] ?? input[0];
      const st = this.channel(c);
      for (let i = 0; i < n; i++) {
        const raw = inp ? inp[i] : 0;
        const x = Number.isFinite(raw) ? raw : 0;
        const g = this.gains[i];
        const b = this.biases[i];
        const fb = f(b);
        let y: number;
        if (crush) {
          y = st.delay.process(st.sh.process(f(g * x + b) - fb, ratio));
        } else {
          this.kG = g;
          this.kB = b;
          this.kFb = fb;
          y = st.os.run(x, this.shape);
        }
        out[i] = st.dc.process(y) * this.outs[i];
      }
    }
  }
}
