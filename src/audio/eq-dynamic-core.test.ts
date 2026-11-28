import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DYNAMIC_PARAMS,
  DynamicBandDetector,
  dynamicCutDb,
  envelopeStep,
  levelDb,
  timeCoef,
} from './eq-dynamic-core';

const FS = 48000;

function sine(n: number, amp: number, freq = 1000, fs = FS): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++)
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / fs);
  return out;
}

describe('timeCoef and envelopeStep', () => {
  it('gives 0 (instant) for non-positive times', () => {
    expect(timeCoef(0, FS)).toBe(0);
    expect(timeCoef(-5, FS)).toBe(0);
    expect(timeCoef(Number.NaN, FS)).toBe(0);
  });

  it('a rising step covers 1 - 1/e after one attack time constant', () => {
    const a = timeCoef(10, FS);
    const r = timeCoef(200, FS);
    let env = 0;
    for (let i = 0; i < 0.01 * FS; i++) env = envelopeStep(env, 1, a, r);
    expect(env).toBeCloseTo(1 - 1 / Math.E, 3);
  });

  it('a falling step decays to 1/e after one release time constant', () => {
    const a = timeCoef(1, FS);
    const r = timeCoef(50, FS);
    let env = 1;
    for (let i = 0; i < 0.05 * FS; i++) env = envelopeStep(env, 0, a, r);
    expect(env).toBeCloseTo(1 / Math.E, 3);
  });
});

describe('dynamicCutDb (gain computer for a downward dynamic band)', () => {
  it('does nothing at or below the threshold', () => {
    expect(dynamicCutDb(-30, -20, 4, 12)).toBe(0);
    expect(dynamicCutDb(-20, -20, 4, 12)).toBe(0);
  });

  it('cuts (L - T)(1 - 1/R) above the threshold', () => {
    expect(dynamicCutDb(-12, -20, 4, 24)).toBeCloseTo(6, 12);
    expect(dynamicCutDb(-10, -20, 2, 24)).toBeCloseTo(5, 12);
  });

  it('never cuts more than the range', () => {
    expect(dynamicCutDb(0, -40, 10, 6)).toBe(6);
  });

  it('ratio 1 never cuts; ratio infinity cuts the whole overshoot', () => {
    expect(dynamicCutDb(0, -20, 1, 24)).toBe(0);
    expect(dynamicCutDb(-15, -20, Infinity, 24)).toBeCloseTo(5, 12);
  });

  it('levelDb floors silence and NaN instead of returning -Infinity', () => {
    expect(levelDb(0)).toBe(-120);
    expect(levelDb(Number.NaN)).toBe(-120);
    expect(levelDb(1)).toBe(0);
    expect(levelDb(0.5)).toBeCloseTo(-6.0206, 4);
  });
});

describe('DynamicBandDetector', () => {
  it('outputs 0 dB of band gain change for silence', () => {
    const d = new DynamicBandDetector(DEFAULT_DYNAMIC_PARAMS, FS);
    const out = new Float32Array(256);
    d.process([new Float32Array(256)], out, 256);
    expect(out.every((v) => v === 0)).toBe(true);
    expect(d.gainDb).toBe(0);
  });

  it('settles to the static cut for a steady tone above the threshold', () => {
    const params = {
      thresholdDb: -24,
      ratio: 4,
      rangeDb: 18,
      attackMs: 5,
      releaseMs: 150,
    };
    const n = FS; // 1 s
    const amp = 10 ** (-12 / 20); // -12 dBFS, 12 dB over the threshold
    // constant magnitude (alternating +-amp): the envelope settles exactly on amp,
    // so the cut is exactly 12 * (1 - 1/4) = 9 dB
    const square = Float32Array.from({ length: n }, (_, i) =>
      i % 2 ? -amp : amp,
    );
    const d = new DynamicBandDetector(params, FS);
    const out = new Float32Array(n);
    d.process([square], out, n);
    expect(out[n - 1]).toBeCloseTo(-9, 4);
    expect(d.gainDb).toBeCloseTo(out[n - 1], 6);
    // gain change is never positive (it is a downward band)
    expect(Math.max(...out)).toBeLessThanOrEqual(0);

    // a sine with the same peak: the follower sits a little below the peak
    // (it decays between peaks), so the cut is slightly less than 9 dB but more than 8
    const d2 = new DynamicBandDetector(params, FS);
    const out2 = new Float32Array(n);
    d2.process([sine(n, amp)], out2, n);
    expect(out2[n - 1]).toBeLessThan(-8);
    expect(out2[n - 1]).toBeGreaterThan(-9);
  });

  it('recovers towards 0 dB after the signal stops (release)', () => {
    const params = {
      ...DEFAULT_DYNAMIC_PARAMS,
      thresholdDb: -30,
      releaseMs: 50,
    };
    const d = new DynamicBandDetector(params, FS);
    const loud = sine(FS / 2, 0.5);
    const tmp = new Float32Array(loud.length);
    d.process([loud], tmp, loud.length);
    expect(d.gainDb).toBeLessThan(-3);
    const quiet = new Float32Array(FS / 2);
    d.process([quiet], tmp, quiet.length);
    expect(d.gainDb).toBe(0);
  });

  it('is stereo-linked: the louder channel drives the detector', () => {
    const p = { ...DEFAULT_DYNAMIC_PARAMS, thresholdDb: -20 };
    const a = new DynamicBandDetector(p, FS);
    const b = new DynamicBandDetector(p, FS);
    const loud = sine(4800, 0.5);
    const silent = new Float32Array(4800);
    const outA = new Float32Array(4800);
    const outB = new Float32Array(4800);
    a.process([silent, loud], outA, 4800);
    b.process([loud], outB, 4800);
    expect(Array.from(outA)).toEqual(Array.from(outB));
  });

  it('block size does not change the output', () => {
    const p = { ...DEFAULT_DYNAMIC_PARAMS, thresholdDb: -18 };
    const input = sine(1000, 0.7, 440);
    const whole = new Float32Array(1000);
    new DynamicBandDetector(p, FS).process([input], whole, 1000);
    const pieces = new Float32Array(1000);
    const d = new DynamicBandDetector(p, FS);
    for (let i = 0; i < 1000; i += 77) {
      const len = Math.min(77, 1000 - i);
      const o = new Float32Array(len);
      d.process([input.subarray(i, i + len)], o, len);
      pieces.set(o, i);
    }
    expect(Array.from(pieces)).toEqual(Array.from(whole));
  });

  it('treats NaN/Infinity input as silence and clamps bad params', () => {
    const d = new DynamicBandDetector(
      { thresholdDb: -20, ratio: 0.2, rangeDb: -5, attackMs: 1, releaseMs: 10 },
      FS,
    );
    const out = new Float32Array(4);
    d.process([Float32Array.from([NaN, Infinity, -Infinity, NaN])], out, 4);
    expect(out.every((v) => v === 0)).toBe(true);
    // ratio < 1 is clamped to 1 and a negative range to 0: never a boost
    d.process([sine(4800, 1)], new Float32Array(4800), 4800);
    expect(d.gainDb).toBe(0);
  });

  it('setParams applies new values without resetting the envelope', () => {
    const d = new DynamicBandDetector(
      { ...DEFAULT_DYNAMIC_PARAMS, thresholdDb: -6 },
      FS,
    );
    d.process([sine(4800, 0.5)], new Float32Array(4800), 4800);
    expect(d.gainDb).toBe(0); // -6 dBFS tone, threshold -6: no cut
    d.setParams({ thresholdDb: -30 });
    d.process([sine(48, 0.5)], new Float32Array(48), 48);
    expect(d.gainDb).toBeLessThan(0);
  });
});
