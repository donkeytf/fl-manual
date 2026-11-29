import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FM_PARAMS,
  FmOperatorPair,
  MAX_FM_FEEDBACK,
  MAX_FM_INDEX,
  type FmParams,
  besselJ,
  carsonBandwidthHz,
  fmSpectrum,
  instantaneousIndex,
  sanitizeFmParams,
} from './bass-fm-core';
import {
  magnitudeSpectrum,
  strayLevelDb,
  toneAmplitude,
} from './test-support/spectrum';

const FS = 44100;
/** Gate on, no envelope shaping: amplitude 1 from the first sample, index constant. */
const FLAT: Partial<FmParams> = {
  ampEnv: { attack: 0, decay: 0, sustain: 1, release: 0.01, curve: 'linear' },
  indexEnv: {
    attack: 0,
    decay: 0,
    sustain: 0,
    release: 0,
    curve: 'linear',
    amount: 0,
  },
  levelDb: 0,
};

function render(
  params: Partial<FmParams>,
  hz: number,
  n: number,
  oversample: 1 | 2 | 4 = 1,
): Float32Array {
  const fm = new FmOperatorPair({ sampleRate: FS, oversample, params });
  fm.noteOn(hz);
  const out = new Float32Array(n);
  for (let o = 0; o < n; o += 128) {
    const len = Math.min(128, n - o);
    fm.process([out.subarray(o, o + len)], len);
  }
  return out;
}

describe('Bessel functions (sideband amplitudes)', () => {
  it('J_n(x) matches tabulated values', () => {
    expect(besselJ(0, 0)).toBe(1);
    expect(besselJ(3, 0)).toBe(0);
    expect(besselJ(0, 1)).toBeCloseTo(0.7651976865579666, 12);
    expect(besselJ(1, 1)).toBeCloseTo(0.4400505857449335, 12);
    expect(besselJ(0, 2.404825557695773)).toBeCloseTo(0, 10);
    expect(besselJ(2, 5)).toBeCloseTo(0.04656511627775222, 10);
    expect(besselJ(5, 10)).toBeCloseTo(-0.2340615281867936, 10);
    expect(besselJ(-3, 2)).toBeCloseTo(-besselJ(3, 2), 14);
  });
});

describe('FM / phase modulation operator pair', () => {
  it('index 0 is a pure carrier sine, sample for sample', () => {
    const y = render({ ...FLAT, index: 0, feedback: 0, ratio: 3 }, 110, 2048);
    for (let i = 0; i < y.length; i++)
      expect(y[i]).toBeCloseTo(Math.sin((2 * Math.PI * 110 * i) / FS), 5);
  });

  it('bypass forces a pure carrier whatever the index and feedback', () => {
    const y = render(
      { ...FLAT, index: 8, feedback: 1, ratio: 2, bypass: true },
      55,
      1024,
    );
    for (let i = 0; i < y.length; i++)
      expect(y[i]).toBeCloseTo(Math.sin((2 * Math.PI * 55 * i) / FS), 5);
  });

  it('integer ratio 3: sidebands at fc ± n·fm with amplitudes |J_n(index)|, nothing else', () => {
    // fc = 100 Hz, fm = 300 Hz: lines at 100·{1, 2, 4, 5, 7, 8, ...}; multiples of 300 stay empty.
    const fc = 100;
    const index = 2;
    const n = FS; // 1 s: 1 Hz bins, every line is bin-exact
    const y = render({ ...FLAT, index, feedback: 0, ratio: 3 }, fc, n);
    for (let k = -3; k <= 3; k++) {
      const hz = Math.abs(fc + k * 3 * fc);
      expect(toneAmplitude(y, hz, FS)).toBeCloseTo(
        Math.abs(besselJ(k, index)),
        3,
      );
    }
    for (const hz of [300, 600, 900, 1200, 150, 250])
      expect(toneAmplitude(y, hz, FS)).toBeLessThan(1e-4);
  });

  it('fmSpectrum predicts the same lines (negative frequencies folded)', () => {
    const lines = fmSpectrum(100, 3, 2, 3);
    const at = (hz: number) => lines.find((l) => l.hz === hz)?.amplitude ?? 0;
    expect(at(100)).toBeCloseTo(Math.abs(besselJ(0, 2)), 12);
    expect(at(400)).toBeCloseTo(Math.abs(besselJ(1, 2)), 12);
    expect(at(200)).toBeCloseTo(Math.abs(besselJ(1, 2)), 12);
    expect(at(300)).toBe(0);
    // ratio 1: fc − fc lands on DC, fc − 2fc folds onto fc (the two lines add with their signs)
    const r1 = fmSpectrum(100, 1, 1, 4);
    expect(r1.find((l) => l.hz === 100)!.amplitude).toBeCloseTo(
      Math.abs(besselJ(0, 1) - besselJ(2, 1)),
      12,
    );
  });

  it("Carson's rule bandwidth 2·(index + 1)·fm", () => {
    expect(carsonBandwidthHz(55, 4)).toBe(550);
    expect(carsonBandwidthHz(100, 0)).toBe(200);
  });

  it('the index envelope adds amount·env to the static index, clamped to 0..MAX_FM_INDEX', () => {
    const env = {
      attack: 0.1,
      decay: 0.2,
      sustain: 0.5,
      release: 0.3,
      curve: 'linear' as const,
      amount: 4,
    };
    expect(instantaneousIndex(1, env, 0)).toBe(1);
    expect(instantaneousIndex(1, env, 1)).toBe(5);
    expect(instantaneousIndex(1, env, 0.5)).toBe(3);
    expect(instantaneousIndex(10, { ...env, amount: 10 }, 1)).toBe(
      MAX_FM_INDEX,
    );
    expect(instantaneousIndex(1, { ...env, amount: -4 }, 1)).toBe(0);
  });

  it('an index envelope sweeps the sidebands: bright at the attack, darker on the sustain', () => {
    const y = render(
      {
        ...FLAT,
        index: 0,
        ratio: 1,
        indexEnv: {
          attack: 0,
          decay: 0.2,
          sustain: 0,
          release: 0,
          curve: 'linear',
          amount: 6,
        },
      },
      100,
      FS,
    );
    const early = y.subarray(0, 2205); // first 50 ms, index ≈ 6..4.5
    const late = y.subarray(FS - 4410); // index 0: a sine
    expect(toneAmplitude(early, 300, FS)).toBeGreaterThan(0.1);
    expect(toneAmplitude(late, 300, FS)).toBeLessThan(1e-3);
    expect(toneAmplitude(late, 100, FS)).toBeCloseTo(1, 3);
  });

  it('feedback turns the modulator from a sine into a brighter (saw-like) wave', () => {
    const plain = render({ ...FLAT, index: 1, ratio: 1, feedback: 0 }, 100, FS);
    const fb = render({ ...FLAT, index: 1, ratio: 1, feedback: 1 }, 100, FS);
    const high = (x: Float32Array) => {
      let e = 0;
      for (let k = 5; k <= 20; k++) e += toneAmplitude(x, 100 * k, FS) ** 2;
      return e;
    };
    expect(high(fb)).toBeGreaterThan(10 * high(plain));
  });

  it('output peak never exceeds the level (|sin| ≤ 1), at max index and feedback', () => {
    const y = render(
      {
        ...FLAT,
        index: MAX_FM_INDEX,
        ratio: 7,
        feedback: MAX_FM_FEEDBACK,
        levelDb: -6,
      },
      55,
      8192,
    );
    const peak = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeLessThanOrEqual(10 ** (-6 / 20) + 1e-6);
  });

  it('4x oversampling keeps aliasing at max index + feedback more than 60 dB down for bass notes', () => {
    // 110 Hz with ratio 1: the spectrum is the harmonic series. 44100 is not a multiple of 110,
    // so any alias lands off the grid (10 Hz away from a harmonic).
    const params = {
      ...FLAT,
      index: MAX_FM_INDEX,
      ratio: 1,
      feedback: MAX_FM_FEEDBACK,
    };
    const N = 32768;
    const harmonics = Array.from({ length: 200 }, (_, k) => 110 * (k + 1));
    const os4 = render(params, 110, N + 4096, 4).subarray(4096);
    const os1 = render(params, 110, N + 4096, 1).subarray(4096);
    const stray4 = strayLevelDb(magnitudeSpectrum(os4, N), harmonics, FS, N);
    const stray1 = strayLevelDb(magnitudeSpectrum(os1, N), harmonics, FS, N);
    expect(stray4).toBeLessThan(-60);
    expect(stray1).toBeLessThan(-60); // a bass note hardly aliases even without oversampling
  });

  it('4x oversampling removes the aliasing of a high FM screech (440 Hz, ratio 3, index 12)', () => {
    // lines at 440·(1 + 3n) reach past Nyquist (n = 18 is 24.2 kHz, J_18(12) ≈ −54 dB) and fold
    // back 100 Hz off the 440 Hz grid
    const params = { ...FLAT, index: MAX_FM_INDEX, ratio: 3, feedback: 0 };
    const N = 32768;
    const grid = Array.from({ length: 50 }, (_, k) => 440 * (k + 1));
    const os4 = render(params, 440, N + 4096, 4).subarray(4096);
    const os1 = render(params, 440, N + 4096, 1).subarray(4096);
    const stray4 = strayLevelDb(magnitudeSpectrum(os4, N), grid, FS, N);
    const stray1 = strayLevelDb(magnitudeSpectrum(os1, N), grid, FS, N);
    expect(stray1).toBeGreaterThan(-70);
    expect(stray4).toBeLessThan(-80);
  });

  it('latency is the decimator delay only, (taps − 1)/(2·factor): 16 samples at 4x, 0 at 1x', () => {
    expect(
      new FmOperatorPair({ sampleRate: FS, oversample: 4 }).latencySamples,
    ).toBe(16);
    expect(
      new FmOperatorPair({ sampleRate: FS, oversample: 1 }).latencySamples,
    ).toBe(0);
  });

  it('note off releases to silence, and the amp envelope gates the output', () => {
    const fm = new FmOperatorPair({
      sampleRate: FS,
      oversample: 1,
      params: {
        ...FLAT,
        ampEnv: {
          attack: 0,
          decay: 0,
          sustain: 1,
          release: 0.01,
          curve: 'linear',
        },
      },
    });
    const silent = new Float32Array(128);
    fm.process([silent], 128);
    expect(silent.every((v) => v === 0)).toBe(true);
    expect(fm.active).toBe(false);
    fm.noteOn(100);
    expect(fm.active).toBe(true);
    fm.noteOff();
    const tail = new Float32Array(FS / 10);
    for (let o = 0; o < tail.length; o += 128)
      fm.process(
        [tail.subarray(o, Math.min(o + 128, tail.length))],
        Math.min(128, tail.length - o),
      );
    expect(tail.subarray(tail.length - 128).every((v) => v === 0)).toBe(true);
    expect(fm.active).toBe(false);
  });

  it('sanitize clamps ranges and repairs non-finite values', () => {
    const p = sanitizeFmParams({
      ...DEFAULT_FM_PARAMS,
      ratio: 1000,
      index: -3,
      feedback: Number.NaN,
      levelDb: 40,
    });
    expect(p.ratio).toBe(16);
    expect(p.index).toBe(0);
    expect(p.feedback).toBe(DEFAULT_FM_PARAMS.feedback);
    expect(p.levelDb).toBe(0);
  });

  it('fills every output channel with the same mono signal', () => {
    const fm = new FmOperatorPair({
      sampleRate: FS,
      oversample: 1,
      params: FLAT,
    });
    fm.noteOn(220);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    fm.process([l, r], 128);
    expect(Array.from(r)).toEqual(Array.from(l));
    expect(l[10]).not.toBe(0);
  });
});
