import { describe, expect, it } from 'vitest';
import { dbToGain, gainToDb } from './db';
import {
  DEFAULT_MATCH_OPTIONS,
  initialMatchState,
  integrateMeanSquare,
  matchGainDb,
  matchStep,
  meanSquare,
  smoothDb,
} from './loudness';

describe('dB helpers', () => {
  it('converts between dB and linear gain', () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.501187, 6);
    expect(dbToGain(20)).toBeCloseTo(10, 10);
    expect(gainToDb(0.5)).toBeCloseTo(-6.0206, 4);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(dbToGain(-Infinity)).toBe(0);
  });
});

describe('meanSquare', () => {
  it('measures a full-scale sine as 0.5 (RMS 0.7071)', () => {
    const n = 4800;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++)
      x[i] = Math.sin((2 * Math.PI * 100 * i) / 48000);
    expect(Math.sqrt(meanSquare(x))).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it('returns 0 for an empty block and ignores non-finite samples', () => {
    expect(meanSquare(new Float32Array(0))).toBe(0);
    expect(meanSquare(Float32Array.from([NaN, Infinity, 1, -1]))).toBe(0.5);
  });
});

describe('matchGainDb', () => {
  it('returns the gain that brings the wet path to the dry level', () => {
    expect(matchGainDb(0.5, 0.25)).toBeCloseTo(6.0206, 4);
    expect(matchGainDb(0.25, 0.5)).toBeCloseTo(-6.0206, 4);
    expect(matchGainDb(0.3, 0.3)).toBe(0);
  });

  it('clamps to +/- maxDb (default 24 dB)', () => {
    expect(DEFAULT_MATCH_OPTIONS.maxDb).toBe(24);
    // wet at -46 dBFS (above the -60 dBFS silence threshold) wants +40 dB
    expect(matchGainDb(0.5, 0.005)).toBe(24);
    expect(matchGainDb(0.005, 0.5)).toBe(-24);
    expect(matchGainDb(0.5, 0.05, { maxDb: 6 })).toBe(6);
  });

  it('returns null when either path is below the silence threshold (no Infinity, no NaN)', () => {
    expect(matchGainDb(0.5, 0)).toBeNull();
    expect(matchGainDb(0, 0.5)).toBeNull();
    expect(matchGainDb(0, 0)).toBeNull();
    // -70 dBFS is below the default -60 dBFS threshold
    expect(matchGainDb(dbToGain(-70), 0.5)).toBeNull();
    expect(matchGainDb(NaN, 0.5)).toBeNull();
  });
});

describe('smoothDb (one-pole smoothing step)', () => {
  it('moves 63.2 % of the way after one time constant', () => {
    expect(smoothDb(0, 10, 0.3, 0.3)).toBeCloseTo(10 * (1 - Math.exp(-1)), 10);
  });

  it('does not move for dt = 0 and never overshoots for large dt', () => {
    expect(smoothDb(3, 10, 0, 0.3)).toBe(3);
    const v = smoothDb(3, 10, 1000, 0.3);
    expect(v).toBeLessThanOrEqual(10);
    expect(v).toBeCloseTo(10, 6);
    expect(smoothDb(3, -10, 1000, 0.3)).toBeGreaterThanOrEqual(-10);
  });

  it('jumps straight to the target when tau is 0', () => {
    expect(smoothDb(3, 10, 0.05, 0)).toBe(10);
  });
});

describe('integrateMeanSquare (sliding window)', () => {
  it('starts from the first block when there is no history', () => {
    expect(integrateMeanSquare(null, 0.25, 0.05, 0.4)).toBe(0.25);
  });

  it('converges to a steady block value', () => {
    let ms: number | null = null;
    ms = integrateMeanSquare(ms, 1, 0.05, 0.4);
    for (let i = 0; i < 200; i++) ms = integrateMeanSquare(ms, 0.01, 0.05, 0.4);
    expect(ms).toBeCloseTo(0.01, 6);
  });
});

describe('matchStep (loudness-match controller)', () => {
  const dt = 0.05;

  it('converges to the matching gain and reports matched', () => {
    // wet is +6 dB louder than dry (amplitude x2 -> mean square x4)
    let s = initialMatchState();
    for (let i = 0; i < 100; i++) s = matchStep(s, 0.01, 0.04, dt, true);
    expect(s.targetDb).toBeCloseTo(-6.0206, 3);
    expect(s.gainDb).toBeCloseTo(-6.0206, 2);
    expect(s.matched).toBe(true);
  });

  it('is not matched while still converging', () => {
    let s = initialMatchState();
    s = matchStep(s, 0.01, 0.04, dt, true);
    expect(s.matched).toBe(false);
  });

  it('holds the gain and reports not matched during silence', () => {
    let s = initialMatchState();
    for (let i = 0; i < 400; i++) s = matchStep(s, 0.01, 0.04, dt, true);
    const held = s.gainDb;
    // both paths fade out together: the ratio (and so the gain) must not drift
    for (let i = 0; i < 400; i++) s = matchStep(s, 0, 0, dt, true);
    expect(s.gainDb).toBeCloseTo(held, 9);
    expect(s.targetDb).toBeNull();
    expect(s.matched).toBe(false);
    // once silent, the gain is held exactly
    const silentGain = s.gainDb;
    s = matchStep(s, 0, 0, dt, true);
    expect(s.gainDb).toBe(silentGain);
  });

  it('holds an existing gain exactly when there is nothing to measure', () => {
    const s = matchStep({ ...initialMatchState(), gainDb: 5 }, 0, 0, dt, true);
    expect(s.gainDb).toBe(5);
    expect(s.matched).toBe(false);
  });

  it('reports not matched when the gain is clamped', () => {
    let s = initialMatchState();
    // wet 40 dB quieter than dry -> wants +40 dB, clamped at +24
    for (let i = 0; i < 200; i++) s = matchStep(s, 0.01, 0.01 * 1e-4, dt, true);
    expect(s.gainDb).toBeCloseTo(24, 3);
    expect(s.matched).toBe(false);
  });

  it('returns 0 dB and not matched when matching is disabled', () => {
    let s = initialMatchState();
    for (let i = 0; i < 100; i++) s = matchStep(s, 0.01, 0.04, dt, true);
    s = matchStep(s, 0.01, 0.04, dt, false);
    expect(s.gainDb).toBe(0);
    expect(s.matched).toBe(false);
  });
});
