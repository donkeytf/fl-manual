/**
 * Pure maths for the Linkwitz-Riley band splitter (no Web Audio).
 *
 * - **LR4 crossover** (24 dB/oct): two cascaded 2nd-order Butterworth sections (Q = 1/√2)
 *   at the same fc. Low-pass LR4 + high-pass LR4 = a 2nd-order allpass at fc with Q = 1/√2
 *   (analog: (1 + s⁴)/(s² + √2·s + 1)² = (s² − √2·s + 1)/(s² + √2·s + 1)). Both outputs
 *   are −6.02 dB and in phase at fc.
 * - **Coefficients:** RBJ Audio EQ Cookbook LPF/HPF/APF, i.e. the bilinear transform
 *   prewarped at fc. The LP, HP and AP at one fc share the same mapping, so the identity
 *   above holds exactly in the digital domain too (tested).
 * - **Tree** for crossovers c0 < c1 < … (2–4 bands): split at c0; the high side is split
 *   again at c1, and so on. Band k = HP4(c0) … HP4(c(k−1)) · LP4(ck) · AP(c(k+1)) … AP(last).
 *   The allpasses give every band the phase of the splits it did not go through, so the
 *   sum of all bands is the product of the allpasses: magnitude exactly 1 (flat), phase not.
 * - **Solo/mute mask:** solo is additive (every soloed band plays; if any band is soloed,
 *   the others are silent). Mute always wins over solo. Same rule as the engine's stems.
 *
 * Web Audio note: a BiquadFilterNode's `Q` is in **dB** for `lowpass`/`highpass`
 * (α = sin ω0 / (2·10^(Q/20))) and linear for `allpass`. A Butterworth section is
 * therefore `Q = 20·log10(1/√2) = −3.0103` on a lowpass/highpass node, not `Math.SQRT1_2`
 * (that would be a resonant Q of 1.085). See `toWebAudioBiquad`.
 */

/** 2nd-order section, normalised so a0 = 1: y = b0·x + b1·x₁ + b2·x₂ − a1·y₁ − a2·y₂. */
export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface Complex {
  re: number;
  im: number;
}

export type SectionType = 'lowpass' | 'highpass' | 'allpass';

/** One biquad stage in a band's path. `crossover` is the index of the crossover it belongs to. */
export interface Stage {
  type: SectionType;
  frequency: number;
  q: number;
  crossover: number;
}

/** Values to put on a native BiquadFilterNode (Web Audio semantics, see header). */
export interface WebAudioBiquad {
  type: SectionType;
  frequency: number;
  Q: number;
}

export interface BandState {
  solo: boolean;
  muted: boolean;
}

export const BUTTERWORTH_Q = Math.SQRT1_2;
export const MIN_BANDS = 2;
export const MAX_BANDS = 4;
export const MIN_CROSSOVER_HZ = 20;
/** Neighbouring crossovers stay at least 1/6 octave apart when moved with `clampCrossover`. */
export const MIN_CROSSOVER_RATIO = 2 ** (1 / 6);

/** Highest allowed crossover: 20 kHz, or 0.45·fs at low sample rates. */
export function maxCrossoverHz(sampleRate: number): number {
  return Math.min(20000, (sampleRate * 9) / 20);
}

/** RBJ cookbook LPF/HPF/APF coefficients (bilinear transform prewarped at fc). */
export function butterworthSection(
  type: SectionType,
  fc: number,
  sampleRate: number,
  q: number = BUTTERWORTH_Q,
): Biquad {
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  let b0: number;
  let b1: number;
  let b2: number;
  if (type === 'lowpass') {
    b0 = (1 - cw) / 2;
    b1 = 1 - cw;
    b2 = b0;
  } else if (type === 'highpass') {
    b0 = (1 + cw) / 2;
    b1 = -(1 + cw);
    b2 = b0;
  } else {
    b0 = 1 - alpha;
    b1 = -2 * cw;
    b2 = 1 + alpha;
  }
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function mul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

/** H(e^jω) of one biquad at frequency f (Hz). */
export function biquadResponse(
  c: Biquad,
  f: number,
  sampleRate: number,
): Complex {
  const w = (2 * Math.PI * f) / sampleRate;
  // z⁻¹ = e^(−jω), z⁻² = e^(−2jω)
  const c1 = Math.cos(w);
  const s1 = -Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = -Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2;
  const ni = c.b1 * s1 + c.b2 * s2;
  const dr = 1 + c.a1 * c1 + c.a2 * c2;
  const di = c.a1 * s1 + c.a2 * s2;
  const d = dr * dr + di * di;
  return { re: (nr * dr + ni * di) / d, im: (ni * dr - nr * di) / d };
}

/** Product of the section responses (a series chain). An empty chain is 1. */
export function cascadeResponse(
  sections: readonly Biquad[],
  f: number,
  sampleRate: number,
): Complex {
  let h: Complex = { re: 1, im: 0 };
  for (const s of sections) h = mul(h, biquadResponse(s, f, sampleRate));
  return h;
}

export function magnitudeDb(c: Complex): number {
  return 20 * Math.log10(Math.hypot(c.re, c.im));
}

/** `n` log-spaced frequencies from `lo` to `hi`, both included. */
export function logFrequencies(n: number, lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++)
    out.push(lo * (hi / lo) ** (n > 1 ? i / (n - 1) : 0));
  return out;
}

/** Throws a RangeError unless there are 1–3 positive, finite, strictly increasing crossovers. */
export function validateCrossovers(
  crossovers: readonly number[],
  sampleRate?: number,
): void {
  const n = crossovers.length + 1;
  if (n < MIN_BANDS || n > MAX_BANDS)
    throw new RangeError(
      `A band splitter has ${MIN_BANDS}–${MAX_BANDS} bands (${MIN_BANDS - 1}–${MAX_BANDS - 1} crossovers); got ${crossovers.length} crossovers.`,
    );
  crossovers.forEach((c, i) => {
    if (!Number.isFinite(c) || c <= 0)
      throw new RangeError(
        `Crossover ${i} must be a positive frequency; got ${c}.`,
      );
    if (i > 0 && c <= crossovers[i - 1])
      throw new RangeError(
        `Crossovers must be strictly increasing; got ${crossovers.join(', ')} Hz.`,
      );
    if (sampleRate !== undefined && c >= sampleRate / 2)
      throw new RangeError(
        `Crossover ${c} Hz is not below Nyquist (${sampleRate / 2} Hz).`,
      );
  });
}

/** The biquad stages of every band, in signal order (see the header for the tree). */
export function bandPaths(crossovers: readonly number[]): Stage[][] {
  validateCrossovers(crossovers);
  const st = (type: SectionType, crossover: number): Stage => ({
    type,
    frequency: crossovers[crossover],
    q: BUTTERWORTH_Q,
    crossover,
  });
  const last = crossovers.length - 1;
  const paths: Stage[][] = [];
  for (let k = 0; k <= crossovers.length; k++) {
    const path: Stage[] = [];
    for (let j = 0; j < k; j++) path.push(st('highpass', j), st('highpass', j));
    if (k <= last) {
      path.push(st('lowpass', k), st('lowpass', k));
      for (let j = k + 1; j <= last; j++) path.push(st('allpass', j));
    }
    paths.push(path);
  }
  return paths;
}

export function stageCoefficients(stage: Stage, sampleRate: number): Biquad {
  return butterworthSection(stage.type, stage.frequency, sampleRate, stage.q);
}

export function bandResponse(
  path: readonly Stage[],
  f: number,
  sampleRate: number,
): Complex {
  return cascadeResponse(
    path.map((s) => stageCoefficients(s, sampleRate)),
    f,
    sampleRate,
  );
}

/** Complex response of every band at frequency f. */
export function bandResponses(
  crossovers: readonly number[],
  f: number,
  sampleRate: number,
): Complex[] {
  return bandPaths(crossovers).map((p) => bandResponse(p, f, sampleRate));
}

/** Σ gain_k · H_k(f). Default gains are all 1 (the full sum, which is an allpass). */
export function summedResponse(
  crossovers: readonly number[],
  f: number,
  sampleRate: number,
  gains?: readonly number[],
): Complex {
  const bands = bandResponses(crossovers, f, sampleRate);
  if (gains && gains.length !== bands.length)
    throw new RangeError(
      `Expected ${bands.length} gains; got ${gains.length}.`,
    );
  let re = 0;
  let im = 0;
  bands.forEach((h, k) => {
    const g = gains ? gains[k] : 1;
    re += g * h.re;
    im += g * h.im;
  });
  return { re, im };
}

/**
 * Moves crossover `index` to `hz` and returns a new list. The value is clamped so the order
 * holds (at least `MIN_CROSSOVER_RATIO` from each neighbour) and it stays inside
 * `MIN_CROSSOVER_HZ … maxCrossoverHz(fs)`. NaN leaves the list unchanged.
 */
export function clampCrossover(
  crossovers: readonly number[],
  index: number,
  hz: number,
  sampleRate: number,
): number[] {
  if (!Number.isInteger(index) || index < 0 || index >= crossovers.length)
    throw new RangeError(
      `Crossover index ${index} is out of range (0–${crossovers.length - 1}).`,
    );
  const out = [...crossovers];
  if (Number.isNaN(hz)) return out;
  const lo = Math.max(
    MIN_CROSSOVER_HZ,
    index > 0 ? crossovers[index - 1] * MIN_CROSSOVER_RATIO : 0,
  );
  const hi = Math.min(
    maxCrossoverHz(sampleRate),
    index < crossovers.length - 1
      ? crossovers[index + 1] / MIN_CROSSOVER_RATIO
      : Infinity,
  );
  out[index] = Math.min(hi, Math.max(lo, hz));
  return out;
}

/**
 * Per-band linear gain (0 or 1) from solo/mute. Solo is additive: if any band is soloed,
 * only soloed bands play. Mute always wins over solo.
 */
export function bandGains(states: readonly BandState[]): number[] {
  const anySolo = states.some((s) => s.solo);
  return states.map((s) => (s.muted || (anySolo && !s.solo) ? 0 : 1));
}

/** Stage -> native node values. Lowpass/highpass Q is in dB on a BiquadFilterNode. */
export function toWebAudioBiquad(stage: Stage): WebAudioBiquad {
  return {
    type: stage.type,
    frequency: stage.frequency,
    Q: stage.type === 'allpass' ? stage.q : 20 * Math.log10(stage.q),
  };
}

/**
 * The coefficients a spec-compliant BiquadFilterNode computes from its parameter values
 * (Web Audio API, "Filters characteristics"). Written from the spec formulas, separately
 * from `butterworthSection`, so the tests compare two derivations.
 */
export function webAudioBiquadCoefficients(
  p: WebAudioBiquad,
  sampleRate: number,
): Biquad {
  const w0 = (2 * Math.PI * p.frequency) / sampleRate;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  let b: [number, number, number];
  let a: [number, number, number];
  if (p.type === 'allpass') {
    const aQ = sw / (2 * p.Q);
    b = [1 - aQ, -2 * cw, 1 + aQ];
    a = [1 + aQ, -2 * cw, 1 - aQ];
  } else {
    const aQdB = sw / (2 * 10 ** (p.Q / 20));
    b =
      p.type === 'lowpass'
        ? [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
        : [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2];
    a = [1 + aQdB, -2 * cw, 1 - aQdB];
  }
  return {
    b0: b[0] / a[0],
    b1: b[1] / a[0],
    b2: b[2] / a[0],
    a1: a[1] / a[0],
    a2: a[2] / a[0],
  };
}

/** Runs one biquad over a buffer (transposed direct form II, float64 state). */
export function processBiquad(
  c: Biquad,
  input: ArrayLike<number>,
): Float64Array {
  const out = new Float64Array(input.length);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = c.b0 * x + s1;
    s1 = c.b1 * x - c.a1 * y + s2;
    s2 = c.b2 * x - c.a2 * y;
    out[i] = y;
  }
  return out;
}

/** Splits a buffer into its bands (offline, float64). Summing the result gives the allpassed input. */
export function processBands(
  crossovers: readonly number[],
  sampleRate: number,
  input: ArrayLike<number>,
): Float64Array[] {
  validateCrossovers(crossovers, sampleRate);
  return bandPaths(crossovers).map((path) => {
    let buf: ArrayLike<number> = input;
    for (const stage of path)
      buf = processBiquad(stageCoefficients(stage, sampleRate), buf);
    return buf instanceof Float64Array ? buf : Float64Array.from(buf);
  });
}
