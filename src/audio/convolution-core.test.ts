import { describe, expect, it } from 'vitest';
import {
  convolveDirect,
  directMacsPerSecond,
  drawnTapsToIr,
  earlyReflectionsIr,
  echoIr,
  delayedImpulseIr,
  estimateRt60,
  impulseIr,
  irDurationSeconds,
  irEnergy,
  irPeak,
  mixWetDry,
  normalizeEnergy,
  normalizePeak,
  reverseIr,
  rt60TailIr,
  sumIrs,
  tapIndexFromPointer,
  truncateIr,
} from './convolution-core';

const SR = 44100;

/** Deterministic pseudo-random test signal in [-1, 1). */
function testSignal(n: number, seed: number): Float32Array {
  const out = new Float32Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s / 2 ** 31 - 1;
  }
  return out;
}

/** Mean-square level in dB of a window centred on `centre`. */
function windowLevelDb(ir: Float32Array, centre: number, half: number): number {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, centre - half); i < centre + half; i++) {
    if (i >= ir.length) break;
    sum += ir[i] * ir[i];
    n++;
  }
  return 10 * Math.log10(sum / n);
}

describe('convolveDirect', () => {
  it('convolving with a unit impulse returns the input exactly', () => {
    const x = testSignal(257, 1);
    const y = convolveDirect(x, impulseIr());
    expect(y.length).toBe(x.length);
    expect(Array.from(y)).toEqual(Array.from(x));
  });

  it('a delayed impulse delays the input by N samples', () => {
    const x = testSignal(100, 2);
    const n = 37;
    const y = convolveDirect(x, delayedImpulseIr(n));
    expect(y.length).toBe(x.length + n);
    for (let i = 0; i < n; i++) expect(y[i]).toBe(0);
    for (let i = 0; i < x.length; i++) expect(y[i + n]).toBe(x[i]);
  });

  it('a scaled delayed impulse scales as well as delays', () => {
    const x = Float32Array.from([1, -2, 4]);
    const y = convolveDirect(x, delayedImpulseIr(2, 0.5));
    expect(Array.from(y)).toEqual([0, 0, 0.5, -1, 2]);
  });

  it('is linear: conv(a*x1 + b*x2, h) = a*conv(x1,h) + b*conv(x2,h)', () => {
    const x1 = testSignal(60, 3);
    const x2 = testSignal(60, 4);
    const h = testSignal(15, 5);
    const a = 0.7;
    const b = -1.3;
    const mixed = new Float32Array(60);
    for (let i = 0; i < 60; i++) mixed[i] = a * x1[i] + b * x2[i];
    const lhs = convolveDirect(mixed, h);
    const y1 = convolveDirect(x1, h);
    const y2 = convolveDirect(x2, h);
    expect(lhs.length).toBe(y1.length);
    for (let i = 0; i < lhs.length; i++)
      expect(lhs[i]).toBeCloseTo(a * y1[i] + b * y2[i], 4);
  });

  it('output length is N + M - 1', () => {
    for (const [n, m] of [
      [1, 1],
      [10, 3],
      [3, 10],
      [64, 64],
    ]) {
      expect(convolveDirect(testSignal(n, 6), testSignal(m, 7)).length).toBe(
        n + m - 1,
      );
    }
  });

  it('matches a hand-worked example', () => {
    // [1,2,3] * [0,1,0.5] = [0,1,2.5,4,1.5]
    const y = convolveDirect(
      Float32Array.from([1, 2, 3]),
      Float32Array.from([0, 1, 0.5]),
    );
    expect(Array.from(y)).toEqual([0, 1, 2.5, 4, 1.5]);
  });

  it('is commutative', () => {
    const a = testSignal(20, 8);
    const b = testSignal(9, 9);
    const ab = convolveDirect(a, b);
    const ba = convolveDirect(b, a);
    for (let i = 0; i < ab.length; i++) expect(ab[i]).toBeCloseTo(ba[i], 5);
  });

  it('returns an empty array when either input is empty', () => {
    expect(convolveDirect(new Float32Array(0), impulseIr()).length).toBe(0);
    expect(convolveDirect(impulseIr(), new Float32Array(0)).length).toBe(0);
  });

  it('refuses sizes meant for FFT convolution (teaching tool only)', () => {
    expect(() =>
      convolveDirect(new Float32Array(100_000), new Float32Array(100_000)),
    ).toThrow(/teaching/i);
  });
});

describe('impulse and echo generators', () => {
  it('impulseIr is a single 1', () => {
    expect(Array.from(impulseIr())).toEqual([1]);
  });

  it('delayedImpulseIr rejects bad delays', () => {
    expect(() => delayedImpulseIr(-1)).toThrow();
    expect(() => delayedImpulseIr(1.5)).toThrow();
  });

  it('echoIr puts decaying repeats at multiples of the delay', () => {
    const h = echoIr({ delaySamples: 10, repeats: 3, feedback: 0.5 });
    expect(h.length).toBe(31);
    expect(h[0]).toBe(1);
    expect(h[10]).toBeCloseTo(0.5);
    expect(h[20]).toBeCloseTo(0.25);
    expect(h[30]).toBeCloseTo(0.125);
    const nonZero = Array.from(h).filter((v) => v !== 0).length;
    expect(nonZero).toBe(4);
  });

  it('echoIr with no repeats is the identity', () => {
    expect(
      Array.from(echoIr({ delaySamples: 10, repeats: 0, feedback: 0.5 })),
    ).toEqual([1]);
  });
});

describe('rt60TailIr', () => {
  const rt60 = 0.5;
  const ir = rt60TailIr({
    sampleRate: SR,
    rt60Seconds: rt60,
    preDelaySeconds: 0.02,
    lengthSeconds: rt60 * 1.5 + 0.02,
    seed: 11,
  });
  const pre = Math.round(0.02 * SR);

  it('is silent during the pre-delay', () => {
    for (let i = 0; i < pre; i++) expect(ir[i]).toBe(0);
    expect(Math.abs(ir[pre + 1]) + Math.abs(ir[pre + 2])).toBeGreaterThan(0);
  });

  it('is 60 dB lower at the stated RT60 than at the start of the tail (+-5%)', () => {
    const half = 1500;
    const start = windowLevelDb(ir, pre + half, half);
    const end = windowLevelDb(ir, pre + Math.round(rt60 * SR), half);
    // The two window centres are (rt60*SR - half) samples apart, so correct to a full 60 dB span.
    const spacing = (Math.round(rt60 * SR) - half) / SR;
    const decayPer60 = ((start - end) / spacing) * rt60;
    expect(decayPer60).toBeGreaterThan(60 * 0.95);
    expect(decayPer60).toBeLessThan(60 * 1.05);
  });

  it('estimateRt60 recovers the stated RT60 within 5%', () => {
    const measured = estimateRt60(ir, SR);
    expect(measured).toBeGreaterThan(rt60 * 0.95);
    expect(measured).toBeLessThan(rt60 * 1.05);
  });

  it('estimateRt60 stays within 5% for other settings and damping', () => {
    for (const [r, damping] of [
      [0.3, 0],
      [1.2, 0.5],
      [2.5, 0.8],
    ]) {
      const h = rt60TailIr({
        sampleRate: SR,
        rt60Seconds: r,
        lengthSeconds: r * 1.5,
        damping,
        seed: 3,
      });
      const m = estimateRt60(h, SR);
      expect(m / r, `rt60 ${r} damping ${damping}`).toBeGreaterThan(0.95);
      expect(m / r, `rt60 ${r} damping ${damping}`).toBeLessThan(1.05);
    }
  });

  it('is deterministic for a given seed and differs between seeds', () => {
    const a = rt60TailIr({ sampleRate: SR, rt60Seconds: 0.2, seed: 1 });
    const b = rt60TailIr({ sampleRate: SR, rt60Seconds: 0.2, seed: 1 });
    const c = rt60TailIr({ sampleRate: SR, rt60Seconds: 0.2, seed: 2 });
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
  });

  it('default length is pre-delay + RT60', () => {
    const h = rt60TailIr({
      sampleRate: SR,
      rt60Seconds: 0.4,
      preDelaySeconds: 0.05,
      seed: 1,
    });
    expect(h.length).toBe(Math.round(0.45 * SR));
  });

  it('rejects non-positive RT60', () => {
    expect(() => rt60TailIr({ sampleRate: SR, rt60Seconds: 0 })).toThrow();
  });
});

describe('earlyReflectionsIr', () => {
  it('places the direct sound after the pre-delay and later reflections after it', () => {
    const h = earlyReflectionsIr({ sampleRate: SR, preDelaySeconds: 0.01 });
    const pre = Math.round(0.01 * SR);
    expect(h[pre]).toBe(1);
    for (let i = 0; i < pre; i++) expect(h[i]).toBe(0);
    const taps = Array.from(h)
      .map((v, i) => [i, v] as const)
      .filter(([, v]) => v !== 0);
    expect(taps.length).toBeGreaterThan(5);
    // Reflection levels trend down with time.
    const mags = taps.map(([, v]) => Math.abs(v));
    expect(mags[mags.length - 1]).toBeLessThan(mags[1]);
    expect(mags.slice(1).every((m) => m < 1)).toBe(true);
  });

  it('a bigger room stretches the reflection times', () => {
    const small = earlyReflectionsIr({ sampleRate: SR, roomSize: 0.5 });
    const big = earlyReflectionsIr({ sampleRate: SR, roomSize: 2 });
    expect(big.length).toBeGreaterThan(small.length * 3.5);
  });
});

describe('IR helpers', () => {
  it('sumIrs pads to the longest and adds', () => {
    const s = sumIrs(Float32Array.from([1, 1]), Float32Array.from([0, 0, 2]));
    expect(Array.from(s)).toEqual([1, 1, 2]);
  });

  it('reverseIr reverses sample order', () => {
    expect(Array.from(reverseIr(Float32Array.from([1, 2, 3])))).toEqual([
      3, 2, 1,
    ]);
  });

  it('irDurationSeconds is length / sample rate', () => {
    expect(irDurationSeconds(new Float32Array(44100), SR)).toBe(1);
  });

  it('drawnTapsToIr spreads taps evenly over the span', () => {
    const h = drawnTapsToIr([1, 0, -0.5, 0.25], 0.4, 1000);
    expect(h.length).toBe(301);
    expect(h[0]).toBe(1);
    expect(h[100]).toBe(0);
    expect(h[200]).toBe(-0.5);
    expect(h[300]).toBe(0.25);
  });

  it('drawnTapsToIr with all zero taps falls back to the identity', () => {
    expect(Array.from(drawnTapsToIr([0, 0, 0], 0.1, 1000))).toEqual([1]);
  });

  it('tapIndexFromPointer maps x to a column and y to a value in [-1, 1]', () => {
    expect(tapIndexFromPointer(0, 0, 200, 100, 10)).toEqual({
      index: 0,
      value: 1,
    });
    expect(tapIndexFromPointer(199, 100, 200, 100, 10)).toEqual({
      index: 9,
      value: -1,
    });
    expect(tapIndexFromPointer(100, 50, 200, 100, 10)).toEqual({
      index: 5,
      value: 0,
    });
    // clamps outside the canvas
    expect(tapIndexFromPointer(-20, -20, 200, 100, 10)).toEqual({
      index: 0,
      value: 1,
    });
    expect(tapIndexFromPointer(900, 900, 200, 100, 10)).toEqual({
      index: 9,
      value: -1,
    });
  });

  it('directMacsPerSecond is IR length times the sample rate', () => {
    expect(directMacsPerSecond(44100, 44100)).toBe(44100 * 44100);
  });
});

describe('normalisation', () => {
  it('normalizePeak keeps the peak at (not above) the target', () => {
    const h = testSignal(500, 12);
    for (const target of [1, 0.5, 0.1]) {
      const n = normalizePeak(h, target);
      expect(irPeak(n)).toBeLessThanOrEqual(target);
      expect(irPeak(n)).toBeGreaterThan(target * 0.999);
    }
  });

  it('normalizePeak scales quiet IRs up and loud IRs down', () => {
    expect(
      irPeak(normalizePeak(Float32Array.from([0.01, -0.02]), 0.5)),
    ).toBeLessThanOrEqual(0.5);
    expect(
      irPeak(normalizePeak(Float32Array.from([40, -80]), 0.5)),
    ).toBeLessThanOrEqual(0.5);
  });

  it('normalizePeak does not mutate the input and leaves silence alone', () => {
    const h = Float32Array.from([2, -4]);
    normalizePeak(h, 1);
    expect(Array.from(h)).toEqual([2, -4]);
    expect(Array.from(normalizePeak(new Float32Array(4), 1))).toEqual([
      0, 0, 0, 0,
    ]);
  });

  it('normalizeEnergy gives the requested energy', () => {
    const n = normalizeEnergy(testSignal(300, 13), 1);
    expect(irEnergy(n)).toBeCloseTo(1, 5);
  });

  it('rejects a non-positive target', () => {
    expect(() => normalizePeak(impulseIr(), 0)).toThrow();
    expect(() => normalizeEnergy(impulseIr(), -1)).toThrow();
  });
});

describe('truncateIr', () => {
  it('keeps the first samples and fades the cut', () => {
    const h = new Float32Array(100).fill(1);
    const t = truncateIr(h, 50, 10);
    expect(t.length).toBe(50);
    expect(t[0]).toBe(1);
    expect(t[39]).toBe(1);
    expect(t[49]).toBeLessThan(0.1);
    expect(t[45]).toBeLessThan(t[40]);
  });

  it('does not fade or lengthen an IR that is already short enough', () => {
    const h = Float32Array.from([1, 1, 1]);
    expect(Array.from(truncateIr(h, 10, 5))).toEqual([1, 1, 1]);
  });
});

describe('mixWetDry', () => {
  it('mix 0 is dry, mix 1 is wet, in between is a linear blend', () => {
    const dry = Float32Array.from([1, 1, 1]);
    const wet = Float32Array.from([0, 2, 4, 6]);
    expect(Array.from(mixWetDry(dry, wet, 0))).toEqual([1, 1, 1, 0]);
    expect(Array.from(mixWetDry(dry, wet, 1))).toEqual([0, 2, 4, 6]);
    expect(Array.from(mixWetDry(dry, wet, 0.25))).toEqual([
      0.75,
      0.75 + 0.5,
      0.75 + 1,
      1.5,
    ]);
  });

  it('clamps the mix to [0, 1]', () => {
    const d = Float32Array.from([1]);
    const w = Float32Array.from([3]);
    expect(mixWetDry(d, w, -5)[0]).toBe(1);
    expect(mixWetDry(d, w, 5)[0]).toBe(3);
  });
});
