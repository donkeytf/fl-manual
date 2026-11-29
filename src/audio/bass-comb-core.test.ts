import { describe, expect, it } from 'vitest';
import {
  CombFilter,
  type CombParams,
  DEFAULT_COMB_PARAMS,
  MAX_COMB_FEEDBACK,
  clampCombFeedback,
  combMagnitude,
  delaySamplesFor,
  sanitizeCombParams,
} from './bass-comb-core';
import { magnitudeSpectrum } from './test-support/spectrum';

const FS = 44100;
const P = (patch: Partial<CombParams>): CombParams =>
  sanitizeCombParams({ ...DEFAULT_COMB_PARAMS, ...patch });

function run(params: CombParams, x: Float32Array): Float32Array {
  const c = new CombFilter({ sampleRate: FS, params });
  const out = new Float32Array(x.length);
  for (let o = 0; o < x.length; o += 128) {
    const len = Math.min(128, x.length - o);
    c.process([x.subarray(o, o + len)], [out.subarray(o, o + len)], len);
  }
  return out;
}

/** Local extrema of |H| on a fine grid from 20 Hz to `top`. */
function extrema(p: CombParams, top: number, step = 0.5) {
  const maxima: number[] = [];
  const minima: number[] = [];
  let a = combMagnitude(p, 20 - step, FS);
  let b = combMagnitude(p, 20, FS);
  for (let f = 20 + step; f <= top; f += step) {
    const c = combMagnitude(p, f, FS);
    if (b > a && b >= c) maxima.push(f - step);
    if (b < a && b <= c) minima.push(f - step);
    a = b;
    b = c;
  }
  return { maxima, minima };
}

describe('comb filter maths', () => {
  it('delay is set by frequency: D = fs / f0 samples', () => {
    expect(delaySamplesFor(441, FS)).toBe(100);
    expect(delaySamplesFor(110, FS)).toBeCloseTo(400.909, 3);
    // clamped: at least 2 samples, at most the 20 Hz delay
    expect(delaySamplesFor(30000, FS)).toBe(2);
    expect(delaySamplesFor(1, FS)).toBe(FS / 20);
  });

  it('feedback is clamped strictly below 1 in magnitude', () => {
    expect(MAX_COMB_FEEDBACK).toBeLessThan(1);
    expect(clampCombFeedback(2)).toBe(MAX_COMB_FEEDBACK);
    expect(clampCombFeedback(-1)).toBe(-MAX_COMB_FEEDBACK);
    expect(clampCombFeedback(0.5)).toBe(0.5);
    expect(clampCombFeedback(Number.NaN)).toBe(0);
  });

  it.each([
    ['feedback', 441, 0.9],
    ['feedback', 110, 0.9],
    ['feedforward', 441, 0.9],
  ] as const)(
    '%s comb at %i Hz, g = %d: peaks at k·f0 (within 1 %)',
    (mode, f0, feedback) => {
      const p = P({ mode, frequencyHz: f0, feedback, damping: 0, mix: 1 });
      const { maxima } = extrema(p, 10 * f0 + f0 / 2);
      const interior = maxima.filter((f) => f > f0 / 2);
      expect(interior.length).toBeGreaterThanOrEqual(9);
      interior.slice(0, 9).forEach((f, i) => {
        expect(Math.abs(f - (i + 1) * f0) / f0).toBeLessThan(0.01);
      });
    },
  );

  it('positive feed-forward: notches halfway between the peaks, at (k + ½)·f0, spacing f0', () => {
    const f0 = 441;
    const p = P({
      mode: 'feedforward',
      frequencyHz: f0,
      feedback: 0.95,
      damping: 0,
      mix: 1,
    });
    const { minima } = extrema(p, 10 * f0);
    minima.slice(0, 8).forEach((f, i) => {
      expect(Math.abs(f - (i + 0.5) * f0)).toBeLessThan(2);
    });
    // depth: |1 − g| at the notch
    expect(combMagnitude(p, 1.5 * f0, FS) * (1 + 0.95)).toBeCloseTo(0.05, 3);
  });

  it('negative feedback swaps them: notches at k·f0, peaks at (k + ½)·f0', () => {
    const f0 = 441;
    const p = P({
      mode: 'feedback',
      frequencyHz: f0,
      feedback: -0.9,
      damping: 0,
      mix: 1,
    });
    const { maxima, minima } = extrema(p, 6 * f0);
    minima
      .filter((f) => f > 100)
      .slice(0, 4)
      .forEach((f, i) => expect(Math.abs(f - (i + 1) * f0)).toBeLessThan(2));
    maxima
      .slice(0, 4)
      .forEach((f, i) => expect(Math.abs(f - (i + 0.5) * f0)).toBeLessThan(2));
  });

  it('normalised: the gain never exceeds 1 (no boost), in both modes, any sign, with or without damping', () => {
    for (const mode of ['feedback', 'feedforward'] as const)
      for (const damping of [0, 0.5, 0.95])
        for (const feedback of [0.3, 0.95, -0.3, -0.95])
          for (const frequencyHz of [55, 441, 5000, 15000]) {
            const p = P({ mode, frequencyHz, feedback, damping, mix: 1 });
            let peak = 0;
            for (let f = 0; f < FS / 2; f += 1)
              peak = Math.max(peak, combMagnitude(p, f, FS));
            expect(peak).toBeLessThanOrEqual(1 + 1e-9);
            // g > 0: the DC peak is exactly unity
            if (feedback > 0)
              expect(combMagnitude(p, 0, FS)).toBeCloseTo(1, 12);
          }
  });

  it('g < 0 with damping at a high f0: the peak is below 1 (the "exactly 1" claim holds for g > 0 only)', () => {
    const p = P({
      mode: 'feedback',
      frequencyHz: 5000,
      feedback: -0.95,
      damping: 0.5,
      mix: 1,
    });
    let peak = 0;
    for (let f = 0; f < FS / 2; f += 1)
      peak = Math.max(peak, combMagnitude(p, f, FS));
    expect(peak).toBeLessThan(0.5);
  });

  it('damping darkens the upper peaks of the feedback comb', () => {
    const bright = P({
      mode: 'feedback',
      frequencyHz: 441,
      feedback: 0.9,
      damping: 0,
      mix: 1,
    });
    const dark = P({ ...bright, damping: 0.6 });
    expect(combMagnitude(dark, 441 * 20, FS)).toBeLessThan(
      0.5 * combMagnitude(bright, 441 * 20, FS),
    );
    expect(combMagnitude(dark, 0, FS)).toBeCloseTo(1, 9);
  });
});

describe('CombFilter (the worklet DSP)', () => {
  it('impulse response spectrum matches combMagnitude (fractional delay included)', () => {
    const p = P({
      mode: 'feedback',
      frequencyHz: 123.4,
      feedback: 0.7,
      damping: 0.3,
      mix: 1,
      outputDb: 0,
    });
    const n = 1 << 15;
    const imp = new Float32Array(n);
    imp[0] = 1;
    const h = run(p, imp);
    // plain DFT magnitude at a few frequencies
    for (const f of [123.4, 246.8, 185.1, 1000, 3000]) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < n; i++) {
        re += h[i] * Math.cos((2 * Math.PI * f * i) / FS);
        im -= h[i] * Math.sin((2 * Math.PI * f * i) / FS);
      }
      expect(Math.hypot(re, im)).toBeCloseTo(combMagnitude(p, f, FS), 3);
    }
  });

  it('is stable at maximum feedback: an impulse decays to silence, noise stays within ±1', () => {
    const p = P({
      mode: 'feedback',
      frequencyHz: 55,
      feedback: 5,
      damping: 0,
      mix: 1,
      outputDb: 0,
    });
    expect(p.feedback).toBe(MAX_COMB_FEEDBACK);
    const n = 10 * FS;
    const imp = new Float32Array(n);
    imp[0] = 1;
    const h = run(p, imp);
    const tail = h
      .subarray(n - FS)
      .reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(tail).toBeLessThan(1e-6);

    let seed = 7;
    const noise = Float32Array.from({ length: 4 * FS }, () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647 > 0.5 ? 1 : -1;
    });
    const y = run({ ...p, frequencyHz: 441 }, noise);
    // |H| ≤ 1, but a full-scale square-ish input can still peak above 1 by phase alignment;
    // the bound for a feedback comb is Σ|h| = 1 for g > 0 (h ≥ 0, sums to H(0) = 1).
    expect(y.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThanOrEqual(
      1 + 1e-5,
    );
  });

  it('mix 0 is the dry signal, mix blends linearly', () => {
    const x = Float32Array.from({ length: 1024 }, (_, i) => Math.sin(i * 0.05));
    const dry = run(P({ mix: 0, outputDb: 0 }), x);
    for (let i = 0; i < x.length; i++) expect(dry[i]).toBeCloseTo(x[i], 6);
    const wet = run(P({ mix: 1, outputDb: 0 }), x);
    const half = run(P({ mix: 0.5, outputDb: 0 }), x);
    for (let i = 0; i < x.length; i++)
      expect(half[i]).toBeCloseTo(0.5 * x[i] + 0.5 * wet[i], 5);
  });

  it('the comb spectrum shows peaks at f0 multiples on noise input', () => {
    const p = P({
      mode: 'feedback',
      frequencyHz: 441,
      feedback: 0.9,
      damping: 0,
      mix: 1,
    });
    let seed = 3;
    const N = 1 << 14;
    const noise = Float32Array.from({ length: N + 4096 }, () => {
      seed = (seed * 16807) % 2147483647;
      return (seed / 2147483647) * 2 - 1;
    });
    const s = magnitudeSpectrum(run(p, noise).subarray(4096), N);
    const binHz = FS / N;
    const at = (f: number) => s[Math.round(f / binHz)];
    // average over the first 5 peaks and the troughs between them
    let pk = 0;
    let tr = 0;
    for (let k = 1; k <= 5; k++) {
      pk += at(441 * k);
      tr += at(441 * (k + 0.5));
    }
    expect(20 * Math.log10(pk / tr)).toBeGreaterThan(15);
  });
});
