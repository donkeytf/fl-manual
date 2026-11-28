/** Pure coordinate helpers for the EQ response plot (log frequency axis, dB axis). */

import { clamp, normToValue, valueToNorm, type Scale } from '../ui/mapping';

export const FREQ_MIN = 20;
export const FREQ_MAX = 20000;
const FREQ_SCALE: Scale = { kind: 'log', min: FREQ_MIN, max: FREQ_MAX };

/** Grid lines (Hz) drawn on the plot. */
export const FREQ_GRID = [
  20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000,
] as const;

export function freqToX(f: number, width: number): number {
  return valueToNorm(FREQ_SCALE, f) * width;
}

export function xToFreq(x: number, width: number): number {
  return normToValue(FREQ_SCALE, width > 0 ? x / width : 0);
}

/** dB -> y, with +range at the top, -range at the bottom, 0 dB in the middle. */
export function dbToY(db: number, height: number, range: number): number {
  const t = (clamp(db, -range, range) + range) / (2 * range);
  return (1 - t) * height;
}

export function yToDb(y: number, height: number, range: number): number {
  const t = 1 - clamp(height > 0 ? y / height : 0.5, 0, 1);
  return t * 2 * range - range;
}

/** SVG path through (freq, dB) points. */
export function curvePath(
  freqs: ArrayLike<number>,
  dbs: ArrayLike<number>,
  width: number,
  height: number,
  range: number,
): string {
  let d = '';
  for (let i = 0; i < freqs.length; i++) {
    const x = freqToX(freqs[i], width).toFixed(1);
    const y = dbToY(dbs[i], height, range).toFixed(1);
    d += `${i === 0 ? 'M' : 'L'}${x} ${y}`;
  }
  return d;
}

/**
 * SVG path for an analyser spectrum (AnalyserNode.getFloatFrequencyData output, dBFS per bin).
 * Bins are merged per pixel column, keeping the loudest, so the line stays readable.
 */
export function spectrumPath(
  binsDb: ArrayLike<number>,
  sampleRate: number,
  fftSize: number,
  width: number,
  height: number,
  floorDb = -100,
  ceilDb = -10,
): string {
  const cols = new Map<number, number>();
  for (let i = 1; i < binsDb.length; i++) {
    const f = (i * sampleRate) / fftSize;
    if (f < FREQ_MIN || f > FREQ_MAX) continue;
    const x = Math.round(freqToX(f, width));
    const v = Number.isFinite(binsDb[i]) ? binsDb[i] : floorDb;
    const prev = cols.get(x);
    if (prev === undefined || v > prev) cols.set(x, v);
  }
  const xs = [...cols.keys()].sort((a, b) => a - b);
  let d = '';
  xs.forEach((x, i) => {
    const t =
      (clamp(cols.get(x)!, floorDb, ceilDb) - floorDb) / (ceilDb - floorDb);
    d += `${i === 0 ? 'M' : 'L'}${x} ${((1 - t) * height).toFixed(1)}`;
  });
  return d;
}
