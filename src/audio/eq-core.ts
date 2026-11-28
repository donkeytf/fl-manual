/**
 * Pure EQ maths: biquad coefficients from Robert Bristow-Johnson's "Audio EQ Cookbook",
 * magnitude/phase evaluation, Q <-> bandwidth, Butterworth cascades, and the mapping to
 * the Web Audio BiquadFilterNode parameters. No Web Audio API here, so it runs in tests,
 * on the main thread (plots before audio starts) and in worklets.
 *
 * Reference: R. Bristow-Johnson, "Cookbook formulae for audio EQ biquad filter coefficients"
 * (also published as the W3C Audio EQ Cookbook note).
 *
 * Web Audio differences (W3C Web Audio API, BiquadFilterNode "Filters characteristics"):
 * - `lowpass` / `highpass`: the `Q` AudioParam is in dB. The spec uses
 *   alpha_QdB = sin(w0) / (2 * 10^(Q/20)), so a linear Q of 0.7071 is Q = -3.01 on the node,
 *   and the node default Q = 1 means a linear Q of about 1.122 (a small resonant bump).
 * - `bandpass`, `notch`, `peaking` (and `allpass`): `Q` is linear, exactly as in the cookbook.
 *   `bandpass` is the cookbook's "constant 0 dB peak gain" variant.
 * - `lowshelf` / `highshelf`: `Q` is not used. The spec fixes the cookbook's shelf slope at
 *   S = 1, which is the same as Q = 1/sqrt(2) at any gain. A shelf with a resonant
 *   overshoot (S > 1) cannot be built from one native node.
 * - `gain` uses A = 10^(gain/40) for peaking and shelves, as in the cookbook.
 * Uncertainty: this follows the Web Audio API 1.0 Recommendation text as recalled here.
 * Later drafts (1.1) have discussed letting `Q` shape the shelves; if browsers adopt that,
 * WEB_AUDIO_SHELF_Q and toWebAudioParams() need revisiting. The playground plots with
 * getFrequencyResponse() from the real nodes, so a change would show up there as a mismatch
 * against eq-core, not as silently wrong audio.
 */

export type FilterType =
  | 'lowpass'
  | 'highpass'
  | 'bandpass'
  | 'notch'
  | 'peaking'
  | 'lowshelf'
  | 'highshelf';

export const FILTER_TYPES: readonly FilterType[] = [
  'lowpass',
  'highpass',
  'bandpass',
  'notch',
  'peaking',
  'lowshelf',
  'highshelf',
];

/** Biquad coefficients normalized so that a0 = 1. */
export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** One cookbook filter. `q` is always the cookbook's linear Q. `gainDb` is used by peaking and shelves only. */
export interface FilterParams {
  type: FilterType;
  frequency: number;
  q: number;
  gainDb: number;
}

/** HP/LP slope in dB per octave: 12 = one biquad, 24 = two, 48 = four (Butterworth). */
export type FilterSlope = 12 | 24 | 48;

/** One EQ band as the playground and lessons use it. */
export interface EqBand extends FilterParams {
  /** HP/LP only. Above 12 dB/oct the stages use Butterworth Q values and `q` is ignored. */
  slope?: FilterSlope;
  /** Default true. */
  enabled?: boolean;
}

/** Q of a Web Audio shelf: the spec fixes the shelf slope at S = 1. */
export const WEB_AUDIO_SHELF_Q = Math.SQRT1_2;

export function usesGain(type: FilterType): boolean {
  return type === 'peaking' || type === 'lowshelf' || type === 'highshelf';
}

export function isShelf(type: FilterType): boolean {
  return type === 'lowshelf' || type === 'highshelf';
}

/** Cookbook coefficients for one biquad, normalized by a0. */
export function rbjCoefficients(
  p: FilterParams,
  sampleRate: number,
): BiquadCoefficients {
  const nyquist = sampleRate / 2;
  if (!(p.frequency > 0 && p.frequency < nyquist)) {
    throw new RangeError(
      `frequency must be between 0 and ${nyquist} Hz (exclusive), got ${p.frequency}`,
    );
  }
  if (!(p.q > 0) || !Number.isFinite(p.q)) {
    throw new RangeError(`Q must be a positive number, got ${p.q}`);
  }
  const A = 10 ** (p.gainDb / 40);
  const w0 = (2 * Math.PI * p.frequency) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * p.q);

  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (p.type) {
    case 'lowpass':
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case 'bandpass': // constant 0 dB peak gain
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case 'notch':
      b0 = 1;
      b1 = -2 * cos;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case 'peaking':
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    case 'lowshelf': {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cos + s);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - s);
      a0 = A + 1 + (A - 1) * cos + s;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - s;
      break;
    }
    case 'highshelf': {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cos + s);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - s);
      a0 = A + 1 - (A - 1) * cos + s;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - s;
      break;
    }
    default:
      throw new RangeError(`unknown filter type ${String(p.type)}`);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Complex response H(e^jw) at frequency f: linear magnitude and phase in radians. */
export function biquadResponse(
  c: BiquadCoefficients,
  frequency: number,
  sampleRate: number,
): { magnitude: number; phase: number } {
  const w = (2 * Math.PI * frequency) / sampleRate;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  // z^-1 = cos w - j sin w
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2;
  const ni = -(c.b1 * s1 + c.b2 * s2);
  const dr = 1 + c.a1 * c1 + c.a2 * c2;
  const di = -(c.a1 * s1 + c.a2 * s2);
  const den = dr * dr + di * di;
  const re = (nr * dr + ni * di) / den;
  const im = (ni * dr - nr * di) / den;
  return { magnitude: Math.hypot(re, im), phase: Math.atan2(im, re) };
}

/** |H(f)| in dB. Exact zeros give -Infinity clamped to -400 dB so sums stay finite. */
export function magnitudeDb(
  c: BiquadCoefficients,
  frequency: number,
  sampleRate: number,
): number {
  const m = biquadResponse(c, frequency, sampleRate).magnitude;
  return m > 0 ? Math.max(-400, 20 * Math.log10(m)) : -400;
}

export function filterResponseDb(
  p: FilterParams,
  frequency: number,
  sampleRate: number,
): number {
  return magnitudeDb(rbjCoefficients(p, sampleRate), frequency, sampleRate);
}

/**
 * Bandwidth in octaves -> Q, using the analog-prototype relation from the cookbook:
 * 1/Q = 2 sinh(ln(2)/2 * BW). (BW is measured between the -3 dB points for band-pass and notch,
 * and between the half-gain points for a peaking band.)
 */
export function bandwidthToQ(octaves: number): number {
  return 1 / (2 * Math.sinh((Math.LN2 / 2) * octaves));
}

/** Q -> bandwidth in octaves (inverse of bandwidthToQ). */
export function qToBandwidth(q: number): number {
  return (2 / Math.LN2) * Math.asinh(1 / (2 * q));
}

/** Cookbook shelf slope S -> equivalent Q: 1/Q = sqrt((A + 1/A)(1/S - 1) + 2). */
export function shelfSlopeToQ(slope: number, gainDb: number): number {
  const A = 10 ** (gainDb / 40);
  return 1 / Math.sqrt((A + 1 / A) * (1 / slope - 1) + 2);
}

/** Q of each biquad stage of an even-order Butterworth filter, lowest first. */
export function butterworthQs(order: number): number[] {
  if (!Number.isInteger(order) || order < 2 || order % 2 !== 0) {
    throw new RangeError(
      `Butterworth order must be an even integer >= 2, got ${order}`,
    );
  }
  const qs: number[] = [];
  for (let k = 1; k <= order / 2; k++) {
    qs.push(1 / (2 * Math.cos(((2 * k - 1) * Math.PI) / (2 * order))));
  }
  return qs;
}

/** The biquad stages a band is built from (HP/LP slopes cascade Butterworth stages). */
export function bandStages(band: EqBand): FilterParams[] {
  const { type, frequency, q, gainDb } = band;
  const slope = band.slope ?? 12;
  if ((type === 'highpass' || type === 'lowpass') && slope > 12) {
    return butterworthQs(slope / 6).map((sq) => ({
      type,
      frequency,
      q: sq,
      gainDb: 0,
    }));
  }
  return [{ type, frequency, q, gainDb }];
}

export function bandResponseDb(
  band: EqBand,
  frequency: number,
  sampleRate: number,
): number {
  let db = 0;
  for (const s of bandStages(band)) {
    db += filterResponseDb(s, frequency, sampleRate);
  }
  return db;
}

/** Response of several bands in series: the dB sum of every enabled band. */
export function combinedResponseDb(
  bands: readonly EqBand[],
  frequencies: ArrayLike<number>,
  sampleRate: number,
): Float64Array {
  const out = new Float64Array(frequencies.length);
  for (const band of bands) {
    if (band.enabled === false) continue;
    for (const s of bandStages(band)) {
      const c = rbjCoefficients(s, sampleRate);
      for (let i = 0; i < frequencies.length; i++) {
        out[i] += magnitudeDb(c, frequencies[i], sampleRate);
      }
    }
  }
  return out;
}

/** Combined phase (radians, wrapped to -pi..pi) of several bands in series. */
export function combinedPhase(
  bands: readonly EqBand[],
  frequencies: ArrayLike<number>,
  sampleRate: number,
): Float64Array {
  const out = new Float64Array(frequencies.length);
  for (const band of bands) {
    if (band.enabled === false) continue;
    for (const s of bandStages(band)) {
      const c = rbjCoefficients(s, sampleRate);
      for (let i = 0; i < frequencies.length; i++) {
        out[i] += biquadResponse(c, frequencies[i], sampleRate).phase;
      }
    }
  }
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.atan2(Math.sin(out[i]), Math.cos(out[i]));
  }
  return out;
}

/** n frequencies spaced evenly on a log axis from fMin to fMax (inclusive). */
export function logFrequencies(
  n: number,
  fMin: number,
  fMax: number,
): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = fMin * (fMax / fMin) ** (n > 1 ? i / (n - 1) : 0);
  }
  return out;
}

/** The values to put on a native BiquadFilterNode (Web Audio semantics). */
export interface WebAudioBiquadParams {
  type: FilterType;
  frequency: number;
  /** Linear for bandpass/notch/peaking, dB for lowpass/highpass, ignored for shelves. */
  Q: number;
  gain: number;
}

/** Cookbook params -> native node params. Shelves are forced to S = 1 (see header). */
export function toWebAudioParams(p: FilterParams): WebAudioBiquadParams {
  let Q: number;
  if (p.type === 'lowpass' || p.type === 'highpass') Q = 20 * Math.log10(p.q);
  else if (isShelf(p.type))
    Q = 1; // ignored by the node; 1 is the spec default
  else Q = p.q;
  return {
    type: p.type,
    frequency: p.frequency,
    Q,
    gain: usesGain(p.type) ? p.gainDb : 0,
  };
}

/** Native node params -> the cookbook params the node actually implements. */
export function fromWebAudioParams(wa: WebAudioBiquadParams): FilterParams {
  let q: number;
  if (wa.type === 'lowpass' || wa.type === 'highpass') q = 10 ** (wa.Q / 20);
  else if (isShelf(wa.type)) q = WEB_AUDIO_SHELF_Q;
  else q = wa.Q;
  return { type: wa.type, frequency: wa.frequency, q, gainDb: wa.gain };
}

/** Coefficients a spec-compliant BiquadFilterNode computes for these parameter values. */
export function webAudioCoefficients(
  wa: WebAudioBiquadParams,
  sampleRate: number,
): BiquadCoefficients {
  const p = fromWebAudioParams(wa);
  return rbjCoefficients(
    { ...p, gainDb: usesGain(p.type) ? p.gainDb : 0 },
    sampleRate,
  );
}

/** A band as a native node chain will actually play it (shelves at S = 1). */
export function normalizeForWebAudio(band: EqBand): EqBand {
  return isShelf(band.type) ? { ...band, q: WEB_AUDIO_SHELF_Q } : band;
}
