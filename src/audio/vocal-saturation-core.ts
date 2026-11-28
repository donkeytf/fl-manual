/**
 * Saturation transfer functions for the vocal chain demo. Pure: no Web Audio.
 * `vocal-saturation.ts` turns them into a WaveShaperNode curve table.
 *
 * Every unit curve f(u) has slope 1 at u = 0 and |f(u)| ≤ 1:
 *
 *   tanh   f(u) = tanh(u)                                   soft clip, odd
 *   atan   f(u) = (2/π)·atan(π·u/2)                         softer knee, odd
 *   hard   f(u) = clamp(u, −1, 1)                           hard clip, odd
 *   asym   f(u) = tanh(u) for u ≥ 0, tanh(k·u)/k for u < 0  k = ASYM_NEGATIVE_HARDNESS
 *
 * `asym` is not odd: the negative half bends earlier and tops out at −1/k. Both halves
 * have slope 1 and zero curvature at 0, so small signals pass cleanly, but the cubic term
 * differs per side (u − u³/3 vs u − k²·u³/3). That difference is an even function of u,
 * so a driven sine gains even harmonics (2nd, 4th, …), the "warm" asymmetric sound.
 * It also creates a DC offset when driven; the node removes it with a high-pass.
 *
 * **Drive normalisation:** with d = 10^(drive/20) ≥ 1,
 *
 *   y = f(d·x) / d
 *
 * so the small-signal gain is 1 at every drive (quiet parts keep their level) and drive
 * only moves where the curve bends: the output ceiling is 1/d. Turning drive up adds
 * distortion, not loudness. Use the output trim (or the engine's matched A/B) to compare.
 *
 * Inputs are clamped to [−1, 1] first, which is what a WaveShaperNode does with its curve
 * (values beyond the ends of the table map to the end values). So `saturate()` and the
 * node agree for every input, and |y| ≤ 1 always holds.
 */

export type SaturationCurve = 'tanh' | 'atan' | 'asym' | 'hard';
export type Oversample = 'none' | '2x' | '4x';

export const SATURATION_CURVES: readonly SaturationCurve[] = [
  'tanh',
  'atan',
  'asym',
  'hard',
];
const OVERSAMPLE: readonly Oversample[] = ['none', '2x', '4x'];

/** How much earlier the negative half of `asym` bends (its ceiling is −1/k). */
export const ASYM_NEGATIVE_HARDNESS = 2;
export const MAX_DRIVE_DB = 24;
export const MIN_TRIM_DB = -24;
export const MAX_TRIM_DB = 24;
/**
 * Table length for the WaveShaperNode. Odd, so x = 0 is a table point and silence maps
 * to exactly 0 (an even length would interpolate between two points around 0).
 */
export const SHAPER_TABLE_LENGTH = 4097;

export interface SaturationParams {
  curve: SaturationCurve;
  /** 0 … MAX_DRIVE_DB. Where the curve bends (ceiling = −drive dBFS). Default 12. */
  driveDb: number;
  /** Output gain after the shaper, MIN_TRIM_DB … MAX_TRIM_DB. Default 0. */
  trimDb: number;
  /**
   * WaveShaperNode oversampling. '4x' (default) runs the curve at 4× the sample rate, so
   * the harmonics the curve creates above Nyquist are filtered instead of folding back
   * as aliasing. Costs CPU; any latency it adds is browser-specific and not compensated.
   */
  oversample: Oversample;
}

export const DEFAULT_SATURATION: Readonly<SaturationParams> = {
  curve: 'tanh',
  driveDb: 12,
  trimDb: 0,
  oversample: '4x',
};

/** The unit curve f(u) (see the header). NaN gives 0. */
export function shapeUnit(curve: SaturationCurve, u: number): number {
  if (Number.isNaN(u)) return 0;
  switch (curve) {
    case 'tanh':
      return Math.tanh(u);
    case 'atan':
      return (2 / Math.PI) * Math.atan((Math.PI / 2) * u);
    case 'hard':
      return u > 1 ? 1 : u < -1 ? -1 : u;
    case 'asym': {
      const k = ASYM_NEGATIVE_HARDNESS;
      return u >= 0 ? Math.tanh(u) : Math.tanh(k * u) / k;
    }
  }
}

/** Drive in dB -> linear pre-gain d, clamped to 1 … 10^(MAX_DRIVE_DB/20). */
export function driveGain(driveDb: number): number {
  const db = Number.isNaN(driveDb)
    ? 0
    : Math.min(MAX_DRIVE_DB, Math.max(0, driveDb));
  return 10 ** (db / 20);
}

/** y = f(d·clamp(x, −1, 1)) / d. Unity small-signal gain, |y| ≤ 1. NaN gives 0. */
export function saturate(
  curve: SaturationCurve,
  x: number,
  driveDb: number,
): number {
  if (Number.isNaN(x)) return 0;
  const xc = x > 1 ? 1 : x < -1 ? -1 : x;
  const d = driveGain(driveDb);
  return shapeUnit(curve, d * xc) / d;
}

/** The WaveShaperNode curve: entry i is saturate(x_i) with x_i = 2i/(N−1) − 1. */
export function shaperTable(
  curve: SaturationCurve,
  driveDb: number,
  length = SHAPER_TABLE_LENGTH,
): Float32Array<ArrayBuffer> {
  if (!Number.isInteger(length) || length < 2)
    throw new RangeError('A shaper table needs at least 2 points.');
  const t = new Float32Array(length);
  for (let i = 0; i < length; i++)
    t[i] = saturate(curve, (2 * i) / (length - 1) - 1, driveDb);
  return t;
}

/**
 * What a WaveShaperNode outputs for input x with this curve (Web Audio spec, "WaveShaper
 * curve"): v = (N−1)/2·(x + 1); inputs below −1 / above 1 give the first / last entry;
 * otherwise linear interpolation between entries floor(v) and floor(v)+1.
 */
export function waveShaperLookup(table: ArrayLike<number>, x: number): number {
  const n = table.length;
  const v = ((n - 1) / 2) * (x + 1);
  if (!(v > 0)) return table[0]; // also NaN
  if (v >= n - 1) return table[n - 1];
  const k = Math.floor(v);
  const f = v - k;
  return (1 - f) * table[k] + f * table[k + 1];
}

/** Copy of `base` with the valid fields of `patch` applied and clamped. */
export function sanitizeSaturation(
  base: SaturationParams,
  patch: Partial<SaturationParams>,
): SaturationParams {
  const p = { ...base };
  if (patch.curve !== undefined && SATURATION_CURVES.includes(patch.curve))
    p.curve = patch.curve;
  if (typeof patch.driveDb === 'number' && !Number.isNaN(patch.driveDb))
    p.driveDb = Math.min(MAX_DRIVE_DB, Math.max(0, patch.driveDb));
  if (typeof patch.trimDb === 'number' && !Number.isNaN(patch.trimDb))
    p.trimDb = Math.min(MAX_TRIM_DB, Math.max(MIN_TRIM_DB, patch.trimDb));
  if (patch.oversample !== undefined && OVERSAMPLE.includes(patch.oversample))
    p.oversample = patch.oversample;
  return p;
}
