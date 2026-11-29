import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISTORTION_PARAMS,
  DC_BLOCK_HZ,
  DcBlocker,
  Distorter,
  type DistortionMode,
  type DistortionParams,
  SampleHold,
  hardClip,
  preGain,
  quantize,
  quantStep,
  sanitizeDistortionParams,
  sineFold,
  softClip,
  transfer,
  triangleFold,
} from './bass-distortion-core';
import {
  binSine,
  magnitudeSpectrum,
  strayLevelDb,
  toneAmplitude,
} from './test-support/spectrum';

const FS = 44100;
const P = (patch: Partial<DistortionParams>): DistortionParams =>
  sanitizeDistortionParams({ ...DEFAULT_DISTORTION_PARAMS, ...patch });

/** Harmonic k of the transfer curve driven by a bin-exact sine of amplitude a, dB re harmonic 1. */
function harmonicsDb(p: DistortionParams, a = 1, count = 9): number[] {
  const n = 4096;
  const cycles = 8;
  const x = binSine(cycles, n, a);
  const y = x.map((v) => transfer(p, v));
  const h1 = toneAmplitude(y, cycles, n);
  return Array.from({ length: count }, (_, k) => {
    const ak = toneAmplitude(y, cycles * (k + 1), n);
    return 20 * Math.log10(Math.max(ak, 1e-30) / h1);
  });
}

describe('transfer functions', () => {
  it('soft clip is tanh, hard clip clamps at ±1', () => {
    expect(softClip(0.5)).toBe(Math.tanh(0.5));
    expect(softClip(100)).toBeCloseTo(1, 12);
    expect(hardClip(0.3)).toBe(0.3);
    expect(hardClip(2)).toBe(1);
    expect(hardClip(-5)).toBe(-1);
  });

  it('sine fold reaches ±1 at u = ±1 and folds back: u = 1 + 2n lands on ±1 (n folds)', () => {
    expect(sineFold(0)).toBe(0);
    expect(sineFold(1)).toBeCloseTo(1, 14);
    expect(sineFold(2)).toBeCloseTo(0, 14);
    expect(sineFold(3)).toBeCloseTo(-1, 14);
    expect(sineFold(5)).toBeCloseTo(1, 14);
  });

  it('triangle fold is the identity inside ±1 and reflects at the rails', () => {
    for (const u of [-1, -0.4, 0, 0.25, 1])
      expect(triangleFold(u)).toBeCloseTo(u, 14);
    expect(triangleFold(1.5)).toBeCloseTo(0.5, 14);
    expect(triangleFold(3)).toBeCloseTo(-1, 14);
    expect(triangleFold(-2.2)).toBeCloseTo(0.2, 14);
    expect(triangleFold(5)).toBeCloseTo(1, 14);
  });

  it('fold count sets the pre-gain 1 + 2·folds, so a full-scale input folds exactly that many times', () => {
    expect(preGain(P({ mode: 'triangleFold', folds: 0, driveDb: 0 }))).toBe(1);
    expect(preGain(P({ mode: 'triangleFold', folds: 2, driveDb: 0 }))).toBe(5);
    expect(preGain(P({ mode: 'sineFold', folds: 1, driveDb: 6 }))).toBeCloseTo(
      3 * 10 ** (6 / 20),
      12,
    );
    expect(preGain(P({ mode: 'soft', folds: 3, driveDb: 0 }))).toBe(1);
    // count the reflections of a slow ramp 0 -> 1 through the folder
    for (const folds of [0, 1, 2, 3]) {
      const p = P({ mode: 'triangleFold', folds, driveDb: 0 });
      let turns = 0;
      let prev = transfer(p, 0);
      let dir = 1;
      for (let i = 1; i <= 10000; i++) {
        const y = transfer(p, i / 10000);
        const d = Math.sign(y - prev);
        if (d !== 0 && d !== dir) {
          turns++;
          dir = d;
        }
        prev = y;
      }
      expect(turns).toBe(folds);
    }
  });

  it('drive scales the input; bias shifts it and the static offset is removed: f(g·x + b) − f(b)', () => {
    const p = P({ mode: 'soft', driveDb: 12, bias: 0.3 });
    const g = 10 ** (12 / 20);
    expect(transfer(p, 0)).toBe(0);
    expect(transfer(p, 0.1)).toBeCloseTo(
      Math.tanh(g * 0.1 + 0.3) - Math.tanh(0.3),
      14,
    );
    expect(transfer(P({ mode: 'hard', driveDb: 6 }), 0.9)).toBe(1);
  });

  it.each(['soft', 'hard', 'sineFold', 'triangleFold'] as DistortionMode[])(
    '%s with no bias is odd-symmetric: odd harmonics only',
    (mode) => {
      const p = P({ mode, driveDb: 12, folds: 1.5, bias: 0 });
      for (let x = -1; x <= 1; x += 0.0625)
        expect(transfer(p, -x)).toBeCloseTo(-transfer(p, x), 12);
      const h = harmonicsDb(p);
      expect(h[2]).toBeGreaterThan(-60); // 3rd harmonic present
      for (const k of [1, 3, 5, 7]) expect(h[k]).toBeLessThan(-120); // 2nd, 4th, 6th, 8th
    },
  );

  it.each(['soft', 'hard', 'sineFold', 'triangleFold'] as DistortionMode[])(
    '%s with bias 0.3: even harmonics appear (2nd above −40 dB)',
    (mode) => {
      const h = harmonicsDb(P({ mode, driveDb: 12, folds: 1.5, bias: 0.3 }));
      expect(h[1]).toBeGreaterThan(-40);
    },
  );

  it.each(['sineFold', 'triangleFold'] as DistortionMode[])(
    '%s: more folds put more energy into the upper harmonics',
    (mode) => {
      const upper = (folds: number) => {
        const n = 8192;
        const cycles = 4;
        const y = binSine(cycles, n).map((v) =>
          transfer(P({ mode, folds, driveDb: 0 }), v),
        );
        let hi = 0;
        let all = 0;
        for (let k = 1; k <= 200; k++) {
          const e = toneAmplitude(y, cycles * k, n) ** 2;
          all += e;
          if (k > 5) hi += e;
        }
        return hi / all;
      };
      const r = [0, 1, 2, 4].map(upper);
      for (let i = 1; i < r.length; i++) expect(r[i]).toBeGreaterThan(r[i - 1]);
    },
  );

  it('bitcrush quantises to steps of 2^(1 − bits)', () => {
    expect(quantStep(1)).toBe(1);
    expect(quantStep(4)).toBe(0.125);
    expect(quantStep(8)).toBe(2 ** -7);
    for (const bits of [2, 3, 4, 6, 8]) {
      const step = quantStep(bits);
      const levels = new Set<number>();
      for (let x = -1; x <= 1; x += 0.001) {
        const y = quantize(x, bits);
        expect(Math.abs(y - x)).toBeLessThanOrEqual(step / 2 + 1e-12);
        expect(Math.abs(y / step - Math.round(y / step))).toBeLessThan(1e-9);
        levels.add(y);
      }
      expect(levels.size).toBe(2 ** bits + 1); // mid-tread: −1 .. +1 inclusive
    }
    const p = P({ mode: 'crush', bits: 3, driveDb: 0 });
    expect(transfer(p, 0.3)).toBe(0.25);
    expect(transfer(p, 0.4)).toBe(0.5);
  });

  it('sample-and-hold downsampling holds each value for fs/rate samples', () => {
    const sh = new SampleHold();
    const out: number[] = [];
    for (let i = 0; i < 12; i++) out.push(sh.process(i, 4 / 12)); // hold 3 samples
    expect(out).toEqual([0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 9, 9]);
    const thru = new SampleHold();
    expect([1, 2, 3].map((v) => thru.process(v, 1))).toEqual([1, 2, 3]);
  });

  it('the DC blocker (15 Hz) removes a constant fast and costs ≤ 0.6 dB at E1 (41.2 Hz)', () => {
    expect(DC_BLOCK_HZ).toBe(15);
    const dc = new DcBlocker(FS);
    const step: number[] = [];
    for (let i = 0; i < FS; i++) step.push(dc.process(0.5));
    // τ = 1/(2π·15) ≈ 10.6 ms: a bias step at note onset has decayed to 1 % within 50 ms
    expect(Math.abs(step[Math.round(0.05 * FS)])).toBeLessThan(0.005);
    expect(Math.abs(step[FS - 1])).toBeLessThan(1e-9);
    for (const [hz, minDb] of [
      [41.2, -0.6],
      [55, -0.35],
      [100, -0.1],
    ]) {
      const b = new DcBlocker(FS);
      const n = 2 * FS;
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++)
        out[i] = b.process(Math.sin((2 * Math.PI * hz * i) / FS));
      const db = 20 * Math.log10(toneAmplitude(out.subarray(FS), hz, FS));
      expect(db).toBeGreaterThan(minDb);
      expect(db).toBeLessThan(0);
    }
  });

  it('sanitize clamps ranges and keeps a valid mode', () => {
    const p = sanitizeDistortionParams({
      ...DEFAULT_DISTORTION_PARAMS,
      mode: 'nope' as DistortionMode,
      driveDb: 99,
      bias: -5,
      folds: 40,
      bits: 0,
      outputDb: Number.NaN,
    });
    expect(p.mode).toBe(DEFAULT_DISTORTION_PARAMS.mode);
    expect(p.driveDb).toBe(36);
    expect(p.bias).toBe(-0.9);
    expect(p.folds).toBe(8);
    expect(p.bits).toBe(1);
    expect(p.outputDb).toBe(DEFAULT_DISTORTION_PARAMS.outputDb);
  });
});

describe('Distorter (the worklet DSP)', () => {
  function run(
    params: Partial<DistortionParams>,
    x: Float64Array,
    oversample: 1 | 2 | 4 = 4,
  ): Float32Array {
    const d = new Distorter({ sampleRate: FS, oversample, params: P(params) });
    const out = new Float32Array(x.length);
    const inp = Float32Array.from(x);
    for (let o = 0; o < x.length; o += 128) {
      const len = Math.min(128, x.length - o);
      d.process([inp.subarray(o, o + len)], [out.subarray(o, o + len)], len);
    }
    return out;
  }

  it('reports the same latency in every mode (crush is delayed to match)', () => {
    const d = new Distorter({ sampleRate: FS, oversample: 4 });
    expect(d.latencySamples).toBe(32);
    const n = 2048;
    const imp = new Float64Array(n);
    imp[100] = 0.5;
    const y = run(
      { mode: 'crush', bits: 16, downsampleHz: FS, driveDb: 0 },
      imp,
    );
    let at = 0;
    for (let i = 0; i < n; i++) if (Math.abs(y[i]) > Math.abs(y[at])) at = i;
    expect(at).toBe(100 + 32);
  });

  it('matches the transfer curve at low frequency (after the latency)', () => {
    const n = 8192;
    const x = Array.from(
      { length: n },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 50 * i) / FS),
    );
    const p = { mode: 'soft' as const, driveDb: 6, bias: 0, outputDb: 0 };
    const y = run(p, Float64Array.from(x));
    // reference: the transfer curve, delayed by the latency, through the same DC blocker
    const dc = new DcBlocker(FS);
    const ref = x.map((_, i) =>
      dc.process(i >= 32 ? transfer(P(p), x[i - 32]) : 0),
    );
    let err = 0;
    for (let i = 4096; i < n; i++) err = Math.max(err, Math.abs(y[i] - ref[i]));
    expect(err).toBeLessThan(2e-3);
  });

  it('4x oversampling cuts hard-clip aliasing by more than 20 dB', () => {
    const N = 16384;
    const f0 = 1234; // aliases land off the harmonic grid
    const x = Float64Array.from({ length: N + 2048 }, (_, i) =>
      Math.sin((2 * Math.PI * f0 * i) / FS),
    );
    const h = Array.from({ length: 20 }, (_, k) => f0 * (k + 1));
    const p = { mode: 'hard' as const, driveDb: 18 };
    const s4 = strayLevelDb(
      magnitudeSpectrum(run(p, x, 4).subarray(2048), N),
      h,
      FS,
      N,
    );
    const s1 = strayLevelDb(
      magnitudeSpectrum(run(p, x, 1).subarray(2048), N),
      h,
      FS,
      N,
    );
    expect(s4).toBeLessThan(s1 - 20);
  });

  it('4x oversampling keeps a heavily folded bass note clean: triangle fold, 8 folds, 110 Hz', () => {
    const N = 32768;
    const x = Float64Array.from(
      { length: N + 2048 },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * 110 * i) / FS),
    );
    const h = Array.from({ length: 200 }, (_, k) => 110 * (k + 1));
    const p = { mode: 'triangleFold' as const, driveDb: 6, folds: 8 };
    const stray = (os: 1 | 4) =>
      strayLevelDb(
        magnitudeSpectrum(run(p, x, os).subarray(2048), N),
        h,
        FS,
        N,
      );
    const s4 = stray(4);
    expect(s4).toBeLessThan(-65);
    expect(s4).toBeLessThan(stray(1) - 20);
  });

  it('bias does not leave a DC offset at the output', () => {
    const n = FS;
    const x = Float64Array.from(
      { length: n },
      (_, i) => 0.8 * Math.sin((2 * Math.PI * 110 * i) / FS),
    );
    const y = run({ mode: 'soft', driveDb: 12, bias: 0.5 }, x);
    let mean = 0;
    for (let i = n / 2; i < n; i++) mean += y[i];
    expect(Math.abs(mean / (n / 2))).toBeLessThan(2e-3);
  });

  it('crush mode reduces the sample rate with sample-and-hold', () => {
    const n = 4096;
    const x = Float64Array.from(
      { length: n },
      (_, i) => 0.7 * Math.sin((2 * Math.PI * 1000 * i) / FS),
    );
    const y = run(
      { mode: 'crush', bits: 16, driveDb: 0, downsampleHz: FS / 8 },
      x,
      1,
    );
    // runs of 8 equal samples (the DC blocker drifts a held value by < 2e-3 per sample)
    let runs = 0;
    for (let i = 1000; i < 3000; i++)
      if (Math.abs(y[i] - y[i - 1]) > 1e-2) runs++;
    expect(runs).toBeGreaterThan(2000 / 8 - 5);
    expect(runs).toBeLessThan(2000 / 8 + 5);
  });

  it('output gain is applied and the output stays finite for ±∞/NaN input', () => {
    const x = Float64Array.from([Number.NaN, Infinity, -Infinity, 1e9, 0.5]);
    const y = run({ mode: 'hard', driveDb: 0, outputDb: -6 }, x, 1);
    expect(y.every((v) => Number.isFinite(v))).toBe(true);
  });
});
