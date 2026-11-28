import { describe, expect, it } from 'vitest';
import {
  ASYM_NEGATIVE_HARDNESS,
  DEFAULT_SATURATION,
  MAX_DRIVE_DB,
  SATURATION_CURVES,
  SHAPER_TABLE_LENGTH,
  type SaturationCurve,
  sanitizeSaturation,
  saturate,
  shapeUnit,
  shaperTable,
  waveShaperLookup,
} from './vocal-saturation-core';

const DRIVES = [0, 6, 12, 18, MAX_DRIVE_DB];
const SYMMETRIC: SaturationCurve[] = ['tanh', 'atan', 'hard'];

/** Amplitude of harmonic h of a bin-exact periodic signal (single-bin DFT). */
function harmonic(
  signal: ArrayLike<number>,
  cycles: number,
  h: number,
): number {
  const n = signal.length;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const w = (2 * Math.PI * cycles * h * i) / n;
    re += signal[i] * Math.cos(w);
    im -= signal[i] * Math.sin(w);
  }
  return (2 * Math.hypot(re, im)) / n;
}

function processedSine(
  curve: SaturationCurve,
  driveDb: number,
  amplitude: number,
  n = 4096,
  cycles = 32,
): Float64Array {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++)
    out[i] = saturate(
      curve,
      amplitude * Math.sin((2 * Math.PI * cycles * i) / n),
      driveDb,
    );
  return out;
}

const db = (a: number) => 20 * Math.log10(a);

describe('saturation transfer functions', () => {
  it('lists the four curves', () => {
    expect([...SATURATION_CURVES].sort()).toEqual(
      ['asym', 'atan', 'hard', 'tanh'].sort(),
    );
  });

  it('unit curves have slope 1 at 0 and stay within ±1', () => {
    for (const c of SATURATION_CURVES) {
      const e = 1e-7;
      expect((shapeUnit(c, e) - shapeUnit(c, -e)) / (2 * e)).toBeCloseTo(1, 6);
      for (let u = -50; u <= 50; u += 0.01)
        expect(Math.abs(shapeUnit(c, u))).toBeLessThanOrEqual(1);
    }
    expect(shapeUnit('tanh', 0.7)).toBe(Math.tanh(0.7));
    expect(shapeUnit('atan', 0.7)).toBeCloseTo(
      (2 / Math.PI) * Math.atan((Math.PI / 2) * 0.7),
      15,
    );
    expect(shapeUnit('hard', 3)).toBe(1);
    expect(shapeUnit('hard', -0.4)).toBe(-0.4);
  });

  it('tanh, atan and hard clip are odd: f(−x) = −f(x) exactly', () => {
    for (const c of SYMMETRIC)
      for (const d of DRIVES)
        for (let x = -1.5; x <= 1.5; x += 0.001)
          expect(saturate(c, -x, d)).toBe(-saturate(c, x, d));
  });

  it('asym is not odd: the negative half clips harder', () => {
    const d = 12;
    expect(saturate('asym', 0.5, d)).toBeGreaterThan(
      -saturate('asym', -0.5, d) + 1e-3,
    );
    // negative ceiling is 1/hardness of the positive one
    expect(shapeUnit('asym', -1e6)).toBeCloseTo(
      -1 / ASYM_NEGATIVE_HARDNESS,
      12,
    );
    expect(shapeUnit('asym', 1e6)).toBeCloseTo(1, 12);
  });

  it('unity small-signal gain at every drive (drive normalisation)', () => {
    for (const c of SATURATION_CURVES)
      for (const d of DRIVES) {
        const e = 1e-7;
        const slope = (saturate(c, e, d) - saturate(c, -e, d)) / (2 * e);
        expect(slope).toBeCloseTo(1, 5);
        // a −80 dBFS sine comes out at −80 dBFS (fundamental within 0.001 dB)
        const y = processedSine(c, d, 1e-4);
        expect(db(harmonic(y, 32, 1) / 1e-4)).toBeCloseTo(0, 3);
      }
  });

  it('|y| ≤ 1 for any input, including out-of-range, infinite and NaN', () => {
    for (const c of SATURATION_CURVES)
      for (const d of [...DRIVES, -10, 100]) {
        for (let x = -10; x <= 10; x += 0.0037)
          expect(Math.abs(saturate(c, x, d))).toBeLessThanOrEqual(1);
        expect(Math.abs(saturate(c, Infinity, d))).toBeLessThanOrEqual(1);
        expect(Math.abs(saturate(c, -Infinity, d))).toBeLessThanOrEqual(1);
        expect(saturate(c, Number.NaN, d)).toBe(0);
      }
  });

  it('inputs beyond ±1 are clamped first (what a WaveShaperNode does)', () => {
    for (const c of SATURATION_CURVES) {
      expect(saturate(c, 3, 12)).toBe(saturate(c, 1, 12));
      expect(saturate(c, -3, 12)).toBe(saturate(c, -1, 12));
    }
  });

  it('drive bends the curve earlier: more drive, more 3rd harmonic (tanh)', () => {
    const h3 = (d: number) => {
      const y = processedSine('tanh', d, 0.5);
      return harmonic(y, 32, 3) / harmonic(y, 32, 1);
    };
    expect(h3(0)).toBeLessThan(h3(6));
    expect(h3(6)).toBeLessThan(h3(12));
    expect(db(h3(12))).toBeGreaterThan(-30);
  });

  it('symmetric curves make no even harmonics; asym makes a 2nd harmonic', () => {
    for (const c of SYMMETRIC) {
      const y = processedSine(c, 12, 0.5);
      const h1 = harmonic(y, 32, 1);
      expect(db(harmonic(y, 32, 2) / h1)).toBeLessThan(-120);
      expect(db(harmonic(y, 32, 4) / h1)).toBeLessThan(-120);
    }
    const y = processedSine('asym', 12, 0.5);
    const h1 = harmonic(y, 32, 1);
    const h2 = db(harmonic(y, 32, 2) / h1);
    expect(h2).toBeGreaterThan(-30); // clearly audible even-harmonic content
    // more than at light drive (not monotonic: at heavy drive both halves clip and the
    // 2nd-harmonic share falls back, measured −22 / −18 / −27 dB at 3 / 12 / 24 dB drive)
    const yLow = processedSine('asym', 3, 0.5);
    expect(db(harmonic(yLow, 32, 2) / harmonic(yLow, 32, 1))).toBeLessThan(h2);
  });
});

describe('WaveShaperNode curve tables', () => {
  it('have an odd length so x = 0 is a table point (no DC from the table)', () => {
    expect(SHAPER_TABLE_LENGTH % 2).toBe(1);
    for (const c of SATURATION_CURVES) {
      const t = shaperTable(c, 12);
      expect(t).toBeInstanceOf(Float32Array);
      expect(t).toHaveLength(SHAPER_TABLE_LENGTH);
      expect(t[(SHAPER_TABLE_LENGTH - 1) / 2]).toBe(0);
    }
  });

  it('table points are the pure function at x_i = 2i/(N−1) − 1 (float32)', () => {
    for (const c of SATURATION_CURVES)
      for (const d of DRIVES) {
        const t = shaperTable(c, d);
        const n = t.length;
        for (let i = 0; i < n; i++)
          expect(t[i]).toBe(Math.fround(saturate(c, (2 * i) / (n - 1) - 1, d)));
      }
  });

  it('the node’s interpolated lookup matches the pure function between table points', () => {
    const h = 2 / (SHAPER_TABLE_LENGTH - 1);
    for (const c of SATURATION_CURVES)
      for (const d of DRIVES) {
        const t = shaperTable(c, d);
        // smooth curves: linear-interpolation error <= h²/8 · max|f''| (well under 1e-4);
        // hard clip has a kink, where the error is at most h/4
        const tol = c === 'hard' ? h / 4 + 1e-7 : 1e-4;
        let maxErr = 0;
        for (let x = -1.3; x <= 1.3; x += 0.000913)
          maxErr = Math.max(
            maxErr,
            Math.abs(waveShaperLookup(t, x) - saturate(c, x, d)),
          );
        expect(maxErr).toBeLessThan(tol);
      }
  });

  it('waveShaperLookup follows the Web Audio spec (ends clamp, linear between points)', () => {
    const t = Float32Array.of(-1, 0, 0.5);
    expect(waveShaperLookup(t, -2)).toBe(-1);
    expect(waveShaperLookup(t, 2)).toBe(0.5);
    expect(waveShaperLookup(t, 0)).toBe(0);
    expect(waveShaperLookup(t, 0.5)).toBeCloseTo(0.25, 7);
    expect(waveShaperLookup(t, -0.5)).toBeCloseTo(-0.5, 7);
  });
});

describe('sanitizeSaturation', () => {
  it('clamps drive and trim and ignores invalid values', () => {
    const p = sanitizeSaturation(DEFAULT_SATURATION, {
      driveDb: 99,
      trimDb: -99,
      curve: 'nope' as SaturationCurve,
      oversample: '8x' as '4x',
    });
    expect(p.driveDb).toBe(MAX_DRIVE_DB);
    expect(p.trimDb).toBe(-24);
    expect(p.curve).toBe(DEFAULT_SATURATION.curve);
    expect(p.oversample).toBe(DEFAULT_SATURATION.oversample);
    expect(sanitizeSaturation(p, { driveDb: Number.NaN }).driveDb).toBe(
      MAX_DRIVE_DB,
    );
    expect(DEFAULT_SATURATION.oversample).toBe('4x');
  });
});
