import { describe, expect, it } from 'vitest';
import { dbToGain, gainToDb } from './db';
import {
  DEFAULT_MATCH_OPTIONS,
  MAX_BLOCK_SEC,
  type MatchState,
  EMPTY_INTEGRAL,
  accumulate,
  initialMatchState,
  integratedMeanSquare,
  matchGainDb,
  matchStep,
  meanSquare,
  remeasureState,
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

describe('accumulate / integratedMeanSquare (gated, equal weight)', () => {
  it('is null before the first non-silent block', () => {
    expect(integratedMeanSquare(EMPTY_INTEGRAL)).toBeNull();
  });

  it('weights every block equally (a cumulative mean, not a sliding window)', () => {
    let p = EMPTY_INTEGRAL;
    p = accumulate(p, 0.04, 0.05, -60);
    for (let i = 0; i < 99; i++) p = accumulate(p, 0.01, 0.05, -60);
    // the first block still counts 1/100 after 99 later blocks
    expect(integratedMeanSquare(p)).toBeCloseTo((0.04 + 99 * 0.01) / 100, 12);
    expect(p.sec).toBeCloseTo(5, 9);
  });

  it('gates out silent and non-finite blocks', () => {
    let p = accumulate(EMPTY_INTEGRAL, 0.01, 0.05, -60);
    const before = p;
    p = accumulate(p, 0, 0.05, -60);
    p = accumulate(p, 1e-8, 0.05, -60); // -80 dBFS
    p = accumulate(p, NaN, 0.05, -60);
    expect(p).toBe(before);
  });

  it('a throttled timer adds at most MAX_BLOCK_SEC of measured time per block', () => {
    const p = accumulate(EMPTY_INTEGRAL, 0.01, 2, -60);
    expect(p.sec).toBe(MAX_BLOCK_SEC);
  });
});

describe('matchStep (static loudness-match offset)', () => {
  const dt = 0.05;
  /** Runs `seconds` of blocks; returns the final state and the gain after every tick. */
  function run(
    s: MatchState,
    seconds: number,
    msDry: (t: number) => number,
    msWet: (t: number) => number,
    t0 = 0,
    enabled = true,
  ): { s: MatchState; gains: number[]; ramps: number[] } {
    const gains: number[] = [];
    const ramps: number[] = [];
    const n = Math.round(seconds / dt);
    for (let i = 1; i <= n; i++) {
      const t = t0 + i * dt;
      s = matchStep(s, msDry(t), msWet(t), dt, enabled);
      gains.push(s.gainDb);
      if (s.rampSec > 0) ramps.push(s.rampSec);
    }
    return { s, gains, ramps };
  }
  const constant = (v: number) => () => v;

  it('documents the defaults: 3 s minimum measurement, 1 dB drift, +/-24 dB clamp', () => {
    expect(DEFAULT_MATCH_OPTIONS).toMatchObject({
      maxDb: 24,
      silenceDb: -60,
      minMeasureSec: 3,
      driftDb: 1,
    });
  });

  it('measures for minMeasureSec holding 0 dB, then glides to the target once and reports matched', () => {
    // wet is +6 dB louder than dry (amplitude x2 -> mean square x4)
    let r = run(initialMatchState(), 2.9, constant(0.01), constant(0.04));
    expect(r.gains.every((g) => g === 0)).toBe(true);
    expect(r.s.phase).toBe('measuring');
    expect(r.s.matched).toBe(false);
    expect(r.s.targetDb).toBeNull();
    r = run(r.s, 0.2, constant(0.01), constant(0.04));
    expect(r.s.phase).toBe('matched');
    expect(r.s.matched).toBe(true);
    expect(r.s.gainDb).toBeCloseTo(-6.0206, 3);
    expect(r.ramps).toEqual([DEFAULT_MATCH_OPTIONS.glideSec]);
  });

  it('keeps a constant gain when the dry level moves slowly and the wet level does not (compression is not undone)', () => {
    // Dry: +/-6 dB level swing with a 2 s period (a phrase-level ride).
    // Wet: the same material with that swing removed (a slow leveling compressor), louder.
    const swingDb = (t: number) => 6 * Math.sin((2 * Math.PI * t) / 2);
    const msDry = (t: number) => 0.01 * 10 ** (swingDb(t) / 10);
    const msWet = constant(0.02);
    const r = run(initialMatchState(), 20, msDry, msWet);
    const settled = r.gains.slice(Math.round(8 / dt)); // last 12 s
    const mean = settled.reduce((a, b) => a + b, 0) / settled.length;
    const variance =
      settled.reduce((a, g) => a + (g - mean) ** 2, 0) / settled.length;
    expect(variance).toBeLessThan(1e-12);
    expect(Math.max(...settled) - Math.min(...settled)).toBeLessThan(1e-9);
    expect(r.s.matched).toBe(true);
    // an AGC following short-term loudness would have to swing 12 dB to cancel the ride
    const shortTerm = Array.from(
      { length: 40 },
      (_, i) => 10 * Math.log10(msDry(i * dt) / 0.02),
    );
    expect(Math.max(...shortTerm) - Math.min(...shortTerm)).toBeGreaterThan(11);
    // the estimate converges on the integrated (loop-average) difference, and the held
    // gain stays within driftDb of it
    const avgDry =
      Array.from({ length: 4000 }, (_, i) => msDry(i * 0.005)).reduce(
        (a, b) => a + b,
      ) / 4000;
    const integrated = 10 * Math.log10(avgDry / 0.02);
    expect(r.s.targetDb).toBeCloseTo(integrated, 1);
    expect(Math.abs(r.s.gainDb - integrated)).toBeLessThanOrEqual(
      DEFAULT_MATCH_OPTIONS.driftDb,
    );
  });

  it('nudges a drifted gain only slowly and at most once per nudgeIntervalSec', () => {
    // a quiet intro sets the first estimate, then the wet path gets 4 dB louder for good
    let r = run(initialMatchState(), 3.05, constant(0.01), constant(0.01));
    expect(r.s.gainDb).toBeCloseTo(0, 6);
    const louder = 0.01 * 10 ** (4 / 10);
    r = run(r.s, 30, constant(0.01), constant(louder));
    expect(r.ramps.length).toBeGreaterThan(0);
    for (const ramp of r.ramps)
      expect(ramp).toBe(DEFAULT_MATCH_OPTIONS.nudgeSec);
    // gain changes are at least nudgeIntervalSec apart
    const changeTicks: number[] = [];
    for (let i = 1; i < r.gains.length; i++)
      if (r.gains[i] !== r.gains[i - 1]) changeTicks.push(i);
    for (let i = 1; i < changeTicks.length; i++)
      expect((changeTicks[i] - changeTicks[i - 1]) * dt).toBeGreaterThanOrEqual(
        DEFAULT_MATCH_OPTIONS.nudgeIntervalSec - 1e-9,
      );
    expect(r.s.gainDb).toBeLessThan(-2);
  });

  it('does not nudge for a drift within driftDb', () => {
    let r = run(initialMatchState(), 3.05, constant(0.01), constant(0.01));
    const held = r.s.gainDb;
    const slightly = 0.01 * 10 ** (0.8 / 10);
    r = run(r.s, 60, constant(0.01), constant(slightly));
    expect(r.gains.every((g) => g === held)).toBe(true);
  });

  it('remeasure holds the current gain until the new estimate is ready, then glides once', () => {
    let r = run(initialMatchState(), 4, constant(0.01), constant(0.04));
    const held = r.s.gainDb;
    expect(held).toBeCloseTo(-6.0206, 3);
    let s = remeasureState(r.s);
    expect(s.gainDb).toBe(held);
    expect(s.phase).toBe('measuring');
    expect(s.matched).toBe(false);
    expect(s.targetDb).toBeNull();
    // the processor now makes the wet path 12 dB louder than dry
    r = run(s, 2.9, constant(0.01), constant(0.01 * 10 ** 1.2));
    expect(r.gains.every((g) => g === held)).toBe(true);
    expect(r.s.matched).toBe(false);
    r = run(r.s, 0.2, constant(0.01), constant(0.01 * 10 ** 1.2));
    s = r.s;
    expect(s.matched).toBe(true);
    expect(s.gainDb).toBeCloseTo(-12, 6);
    expect(r.ramps).toEqual([DEFAULT_MATCH_OPTIONS.glideSec]);
  });

  it('silence is gated out: the gain is held exactly and measurement does not advance', () => {
    let r = run(initialMatchState(), 4, constant(0.01), constant(0.04));
    const held = r.s.gainDb;
    r = run(r.s, 20, constant(0), constant(0));
    expect(r.gains.every((g) => g === held)).toBe(true);
    // silence after a reset does not count towards the minimum measurement time
    r = run(remeasureState(r.s), 10, constant(0), constant(0));
    expect(r.s.phase).toBe('measuring');
    expect(r.s.dry.sec).toBe(0);
  });

  it('gates both paths on the same (dry) blocks, so a wet gate or expander is not ignored', () => {
    // dry steady; wet as loud as dry but silenced every other block (a gate)
    let t = 0;
    const gatedWet = () => (t++ % 2 === 0 ? 0.01 : 0);
    const r = run(initialMatchState(), 6, constant(0.01), gatedWet);
    // wet integrated = half the dry mean square -> B needs +3 dB
    expect(r.s.wet.count).toBe(r.s.dry.count);
    expect(r.s.wet.sec).toBeCloseTo(r.s.dry.sec, 9);
    expect(r.s.targetDb).toBeCloseTo(3.0103, 2);
    expect(Math.abs(r.s.gainDb - 3.0103)).toBeLessThan(0.1); // set at 3 s, odd count
    // per-path gating would have dropped the silent blocks and matched at 0 dB
    // dry silent: neither path counts, even if wet makes noise (e.g. a reverb tail)
    const before = r.s;
    const s = matchStep(before, 0, 0.5, dt, true);
    expect(s.dry).toBe(before.dry);
    expect(s.wet).toBe(before.wet);
  });

  it('holds an existing gain exactly when there is nothing to measure', () => {
    const s = matchStep(initialMatchState(5), 0, 0, dt, true);
    expect(s.gainDb).toBe(5);
    expect(s.matched).toBe(false);
  });

  it('reports not matched when the gain is clamped', () => {
    // wet 40 dB quieter than dry -> wants +40 dB, clamped at +24
    const r = run(initialMatchState(), 4, constant(0.1), constant(0.1 * 1e-4));
    expect(r.s.gainDb).toBe(24);
    expect(r.s.phase).toBe('matched');
    expect(r.s.matched).toBe(false);
  });

  it('returns 0 dB and not matched when matching is disabled', () => {
    let r = run(initialMatchState(), 4, constant(0.01), constant(0.04));
    r = run(r.s, 0.05, constant(0.01), constant(0.04), 4, false);
    expect(r.s.gainDb).toBe(0);
    expect(r.s.matched).toBe(false);
  });
});
