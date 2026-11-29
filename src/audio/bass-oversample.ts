/**
 * Polyphase oversampling for the non-linear bass stages (FM operator pair, distortion).
 * Pure maths, shared by bass.worklet.ts and the offline safety render.
 *
 * A non-linear stage makes harmonics above Nyquist, and at the base rate they fold back
 * (alias) as inharmonic tones. Running the stage at `factor`× the sample rate and low-pass
 * filtering before decimating removes most of them:
 *
 *   x -> zero-stuff ×factor -> FIR low-pass (gain ×factor) -> f(·) at factor·fs -> FIR low-pass -> keep every factor-th
 *
 * The FIR is a Kaiser-windowed sinc, `32·factor + 1` taps, β = 8 (about 80 dB stopband), with
 * its −6 dB point at 0.92 × the base Nyquist (20.3 kHz at 44.1 kHz). At 4×/44.1 kHz it is flat
 * to 15 kHz and more than 75 dB down above 24.1 kHz, so whatever would fold back below 20 kHz is
 * attenuated by at least 75 dB. Each filter is linear phase with (taps − 1)/2 samples of delay at
 * the high rate, so the round trip delays the signal by exactly 32 base-rate samples at 2× and 4×
 * (0.73 ms at 44.1 kHz).
 */

export type OversampleFactor = 1 | 2 | 4;

export const DEFAULT_OVERSAMPLE = Object.freeze({
  factor: 4 as OversampleFactor,
  /** −6 dB point of the anti-alias filter, as a fraction of the base-rate Nyquist. */
  cutoff: 0.92,
  /** Kaiser window β (≈ 80 dB stopband). */
  beta: 8,
});

/** Taps of the anti-alias FIR for a factor: 32 per factor plus 1 (odd: integer group delay). */
export function oversampleTaps(factor: OversampleFactor): number {
  return 32 * factor + 1;
}

/** Round-trip latency (upsampler + downsampler) in base-rate samples. */
export function oversamplingLatency(factor: OversampleFactor): number {
  return factor === 1 ? 0 : (oversampleTaps(factor) - 1) / factor;
}

/** Delay of the decimator alone (a source generated at the high rate), in base-rate samples. */
export function decimationLatency(factor: OversampleFactor): number {
  return factor === 1 ? 0 : (oversampleTaps(factor) - 1) / (2 * factor);
}

/** Modified Bessel function of the first kind, order 0 (power series). */
export function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 200; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

/**
 * Kaiser-windowed sinc low-pass, normalised to unity DC gain.
 * @param cutoff −6 dB frequency in cycles per sample (0..0.5) at the rate the filter runs.
 */
export function kaiserLowpass(
  taps: number,
  cutoff: number,
  beta: number,
): Float64Array {
  const h = new Float64Array(taps);
  const m = (taps - 1) / 2;
  const i0b = besselI0(beta);
  let sum = 0;
  for (let k = 0; k < taps; k++) {
    const t = k - m;
    const sinc =
      t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
    const r = m === 0 ? 0 : t / m;
    const w = besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0b;
    h[k] = sinc * w;
    sum += h[k];
  }
  for (let k = 0; k < taps; k++) h[k] /= sum;
  return h;
}

/** The anti-alias filter used for `factor` (at the high rate). */
export function antiAliasFilter(factor: OversampleFactor): Float64Array {
  return kaiserLowpass(
    oversampleTaps(factor),
    DEFAULT_OVERSAMPLE.cutoff / (2 * factor),
    DEFAULT_OVERSAMPLE.beta,
  );
}

/**
 * Polyphase interpolator: one input sample -> `factor` output samples. Equivalent to
 * zero-stuffing and filtering with `h` at the high rate, times `factor` (to keep the level).
 */
export class Upsampler {
  private readonly phases: Float64Array[];
  private readonly hist: Float64Array;
  private readonly len: number;
  private pos = 0;

  constructor(
    private readonly factor: number,
    h: Float64Array,
  ) {
    this.len = Math.ceil(h.length / factor);
    this.phases = Array.from({ length: factor }, (_, p) => {
      const ph = new Float64Array(this.len);
      for (let k = 0; k < this.len; k++) {
        const i = p + k * factor;
        ph[k] = i < h.length ? h[i] * factor : 0;
      }
      return ph;
    });
    // doubled ring buffer: hist[pos .. pos + len) is always contiguous
    this.hist = new Float64Array(2 * this.len);
  }

  /** Writes `factor` samples into `out`. */
  process(x: number, out: Float64Array): void {
    this.pos = (this.pos - 1 + this.len) % this.len;
    this.hist[this.pos] = x;
    this.hist[this.pos + this.len] = x;
    for (let p = 0; p < this.factor; p++) {
      const ph = this.phases[p];
      let acc = 0;
      for (let k = 0; k < this.len; k++) acc += ph[k] * this.hist[this.pos + k];
      out[p] = acc;
    }
  }

  reset(): void {
    this.hist.fill(0);
  }
}

/** Decimator: `factor` high-rate samples -> one output sample (filter with `h`, keep one). */
export class Downsampler {
  private readonly hist: Float64Array;
  private readonly len: number;
  private pos = 0;

  constructor(
    private readonly factor: number,
    private readonly h: Float64Array,
  ) {
    this.len = h.length;
    this.hist = new Float64Array(2 * this.len);
  }

  process(frame: ArrayLike<number>): number {
    // The kept sample is the filter output at sub-sample 0 (the instant of the base-rate
    // sample), so the round trip with the Upsampler is a whole number of base samples.
    this.push(frame[0]);
    let acc = 0;
    for (let k = 0; k < this.len; k++)
      acc += this.h[k] * this.hist[this.pos + k];
    for (let p = 1; p < this.factor; p++) this.push(frame[p]);
    return acc;
  }

  private push(v: number): void {
    this.pos = (this.pos - 1 + this.len) % this.len;
    this.hist[this.pos] = v;
    this.hist[this.pos + this.len] = v;
  }

  reset(): void {
    this.hist.fill(0);
  }
}

/** Runs a per-sample function at `factor`× the rate, one channel. Factor 1 calls it directly. */
export class Oversampler {
  readonly factor: OversampleFactor;
  readonly latencySamples: number;
  private readonly up: Upsampler | null;
  private readonly down: Downsampler | null;
  private readonly frame: Float64Array;

  constructor(factor: OversampleFactor = DEFAULT_OVERSAMPLE.factor) {
    this.factor = factor;
    this.latencySamples = oversamplingLatency(factor);
    this.frame = new Float64Array(factor);
    if (factor === 1) {
      this.up = null;
      this.down = null;
    } else {
      const h = antiAliasFilter(factor);
      this.up = new Upsampler(factor, h);
      this.down = new Downsampler(factor, h);
    }
  }

  /** Upsamples x, applies fn to every high-rate sample (with its sub-sample index), decimates. */
  run(x: number, fn: (u: number, sub: number) => number): number {
    if (!this.up || !this.down) return fn(x, 0);
    this.up.process(x, this.frame);
    for (let p = 0; p < this.factor; p++) this.frame[p] = fn(this.frame[p], p);
    return this.down.process(this.frame);
  }

  /** Decimates `factor` samples a source generated at the high rate (no upsampling). */
  decimate(gen: (sub: number) => number): number {
    if (!this.down) return gen(0);
    for (let p = 0; p < this.factor; p++) this.frame[p] = gen(p);
    return this.down.process(this.frame);
  }

  reset(): void {
    this.up?.reset();
    this.down?.reset();
  }
}
