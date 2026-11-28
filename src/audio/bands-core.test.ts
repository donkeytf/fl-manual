import { describe, expect, it } from 'vitest';
import {
  BUTTERWORTH_Q,
  type BandState,
  type Biquad,
  type Complex,
  MAX_BANDS,
  MIN_BANDS,
  MIN_CROSSOVER_RATIO,
  bandGains,
  bandPaths,
  bandResponse,
  bandResponses,
  biquadResponse,
  butterworthSection,
  cascadeResponse,
  clampCrossover,
  logFrequencies,
  magnitudeDb,
  maxCrossoverHz,
  processBands,
  processBiquad,
  stageCoefficients,
  summedResponse,
  toWebAudioBiquad,
  validateCrossovers,
  webAudioBiquadCoefficients,
} from './bands-core';

const RATES = [44100, 48000];
const LR4_AT_FC_DB = -20 * Math.log10(2); // amplitude 0.5 = −6.0206 dB

/** Crossover sets the DoD names: typical and extreme, for 2, 3 and 4 bands. */
const CROSSOVER_SETS: number[][] = [
  [120],
  [1000],
  [40],
  [15000],
  [120, 1000],
  [1000, 5000],
  [40, 15000],
  [120, 1000, 5000],
  [40, 1000, 15000],
  [40, 120, 15000],
  [40, 5000, 15000],
];

const add = (a: Complex, b: Complex): Complex => ({
  re: a.re + b.re,
  im: a.im + b.im,
});
const abs = (c: Complex) => Math.hypot(c.re, c.im);

/** Independent RBJ cookbook LPF/HPF/APF (a0-normalised), written out from the cookbook. */
function rbj(
  type: 'lowpass' | 'highpass' | 'allpass',
  f0: number,
  fs: number,
  q: number,
): Biquad {
  const w0 = (2 * Math.PI * f0) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  let b: [number, number, number];
  if (type === 'lowpass') b = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2];
  else if (type === 'highpass') b = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2];
  else b = [1 - alpha, -2 * cw, 1 + alpha];
  return {
    b0: b[0] / a0,
    b1: b[1] / a0,
    b2: b[2] / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Seeded uniform white noise in [−1, 1). */
function noise(n: number, seed = 12345): Float64Array {
  const out = new Float64Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s / 2 ** 31 - 1;
  }
  return out;
}

describe('Butterworth sections (RBJ cookbook, Q = 1/√2)', () => {
  it('matches an independent RBJ cookbook implementation', () => {
    for (const fs of RATES)
      for (const fc of [40, 120, 1000, 5000, 15000])
        for (const type of ['lowpass', 'highpass', 'allpass'] as const) {
          const got = butterworthSection(type, fc, fs);
          const ref = rbj(type, fc, fs, Math.SQRT1_2);
          for (const k of ['b0', 'b1', 'b2', 'a1', 'a2'] as const)
            expect(got[k]).toBeCloseTo(ref[k], 14);
        }
    expect(BUTTERWORTH_Q).toBe(Math.SQRT1_2);
  });

  it('is −3.0103 dB at fc (prewarped bilinear transform) with unity passband', () => {
    for (const fs of RATES) {
      const lp = butterworthSection('lowpass', 1000, fs);
      const hp = butterworthSection('highpass', 1000, fs);
      expect(magnitudeDb(biquadResponse(lp, 1000, fs))).toBeCloseTo(
        -10 * Math.log10(2),
        10,
      );
      expect(magnitudeDb(biquadResponse(hp, 1000, fs))).toBeCloseTo(
        -10 * Math.log10(2),
        10,
      );
      expect(abs(biquadResponse(lp, 0, fs))).toBeCloseTo(1, 12);
      expect(abs(biquadResponse(hp, fs / 2, fs))).toBeCloseTo(1, 12);
    }
  });

  it('evaluates H(e^jw) as a complex number (phase of LP2 at fc is −90°)', () => {
    const fs = 48000;
    const h = biquadResponse(butterworthSection('lowpass', 1000, fs), 1000, fs);
    expect(Math.atan2(h.im, h.re)).toBeCloseTo(-Math.PI / 2, 10);
    const ap = biquadResponse(
      butterworthSection('allpass', 1000, fs),
      1000,
      fs,
    );
    expect(abs(ap)).toBeCloseTo(1, 12);
    expect(Math.abs(Math.atan2(ap.im, ap.re))).toBeCloseTo(Math.PI, 10);
  });

  it('cascadeResponse is the product of the section responses', () => {
    const fs = 44100;
    const a = butterworthSection('lowpass', 500, fs);
    const b = butterworthSection('highpass', 200, fs);
    for (const f of [50, 300, 2000]) {
      const ha = biquadResponse(a, f, fs);
      const hb = biquadResponse(b, f, fs);
      const h = cascadeResponse([a, b], f, fs);
      expect(h.re).toBeCloseTo(ha.re * hb.re - ha.im * hb.im, 14);
      expect(h.im).toBeCloseTo(ha.re * hb.im + ha.im * hb.re, 14);
    }
    expect(cascadeResponse([], 100, fs)).toEqual({ re: 1, im: 0 });
  });
});

describe('LR4 crossover (two cascaded Butterworth sections)', () => {
  it('each LR4 output is −6.02 dB at the crossover', () => {
    for (const fs of RATES)
      for (const fc of [40, 120, 1000, 5000, 15000]) {
        const [low, high] = bandResponses([fc], fc, fs);
        expect(magnitudeDb(low)).toBeCloseTo(LR4_AT_FC_DB, 9);
        expect(magnitudeDb(high)).toBeCloseTo(LR4_AT_FC_DB, 9);
      }
  });

  it('LP and HP are in phase at fc (they add to 0 dB, unlike LR2)', () => {
    const fs = 48000;
    const [low, high] = bandResponses([1000], 1000, fs);
    expect(Math.atan2(low.im, low.re)).toBeCloseTo(
      Math.atan2(high.im, high.re),
      9,
    );
  });

  it('slopes reach about −24 dB/oct well past fc', () => {
    for (const fs of RATES) {
      // low-pass at 100 Hz: one octave from 8·fc to 16·fc
      const lp = (f: number) => magnitudeDb(bandResponses([100], f, fs)[0]);
      expect(lp(800) - lp(1600)).toBeGreaterThan(23.5);
      expect(lp(800) - lp(1600)).toBeLessThan(24.5);
      // high-pass at 5 kHz: one octave from fc/8 down to fc/16
      const hp = (f: number) => magnitudeDb(bandResponses([5000], f, fs)[1]);
      expect(hp(625) - hp(312.5)).toBeGreaterThan(23.5);
      expect(hp(625) - hp(312.5)).toBeLessThan(24.5);
      // and far past fc the stopband is deep
      expect(lp(3200)).toBeLessThan(-110);
    }
  });

  it('the LR4 allpass (LP4 + HP4 at fc) equals one 2nd-order allpass with Q = 1/√2', () => {
    for (const fs of RATES)
      for (const fc of [40, 1000, 15000]) {
        const lp = butterworthSection('lowpass', fc, fs);
        const hp = butterworthSection('highpass', fc, fs);
        const ap = butterworthSection('allpass', fc, fs);
        for (const f of logFrequencies(50, 10, fs / 2 - 1)) {
          const sum = add(
            cascadeResponse([lp, lp], f, fs),
            cascadeResponse([hp, hp], f, fs),
          );
          const h = biquadResponse(ap, f, fs);
          expect(sum.re).toBeCloseTo(h.re, 10);
          expect(sum.im).toBeCloseTo(h.im, 10);
        }
      }
  });
});

describe('band tree', () => {
  it('validates 2–4 bands with strictly increasing, positive crossovers', () => {
    expect(MIN_BANDS).toBe(2);
    expect(MAX_BANDS).toBe(4);
    expect(() => validateCrossovers([])).toThrow(RangeError);
    expect(() => validateCrossovers([100, 200, 300, 400])).toThrow(RangeError);
    expect(() => validateCrossovers([1000, 500])).toThrow(RangeError);
    expect(() => validateCrossovers([500, 500])).toThrow(RangeError);
    expect(() => validateCrossovers([0])).toThrow(RangeError);
    expect(() => validateCrossovers([Number.NaN])).toThrow(RangeError);
    expect(() => validateCrossovers([30000], 48000)).toThrow(RangeError);
    expect(() => validateCrossovers([120, 1000, 5000], 44100)).not.toThrow();
  });

  it('builds the paths: HP trunk, LP at the band edge, allpasses at higher crossovers', () => {
    const q = BUTTERWORTH_Q;
    const lp = (frequency: number, crossover: number) => ({
      type: 'lowpass',
      frequency,
      q,
      crossover,
    });
    const hp = (frequency: number, crossover: number) => ({
      type: 'highpass',
      frequency,
      q,
      crossover,
    });
    const ap = (frequency: number, crossover: number) => ({
      type: 'allpass',
      frequency,
      q,
      crossover,
    });
    expect(bandPaths([200])).toEqual([
      [lp(200, 0), lp(200, 0)],
      [hp(200, 0), hp(200, 0)],
    ]);
    expect(bandPaths([120, 1000, 5000])).toEqual([
      [lp(120, 0), lp(120, 0), ap(1000, 1), ap(5000, 2)],
      [hp(120, 0), hp(120, 0), lp(1000, 1), lp(1000, 1), ap(5000, 2)],
      [
        hp(120, 0),
        hp(120, 0),
        hp(1000, 1),
        hp(1000, 1),
        lp(5000, 2),
        lp(5000, 2),
      ],
      [
        hp(120, 0),
        hp(120, 0),
        hp(1000, 1),
        hp(1000, 1),
        hp(5000, 2),
        hp(5000, 2),
      ],
    ]);
  });

  it('bandResponse is the cascade of the stage coefficients', () => {
    const fs = 48000;
    const paths = bandPaths([120, 1000, 5000]);
    for (const [k, path] of paths.entries())
      for (const f of [30, 500, 3000, 12000]) {
        const ref = cascadeResponse(
          path.map((s) => stageCoefficients(s, fs)),
          f,
          fs,
        );
        const got = bandResponse(path, f, fs);
        expect(got.re).toBeCloseTo(ref.re, 14);
        expect(got.im).toBeCloseTo(ref.im, 14);
        expect(bandResponses([120, 1000, 5000], f, fs)[k]).toEqual(got);
      }
  });

  it('without allpass compensation a 3-band sum is NOT flat (the test can fail)', () => {
    const fs = 48000;
    let worst = 0;
    for (const f of logFrequencies(200, 20, 20000)) {
      const paths = bandPaths([120, 1000]);
      paths[0] = paths[0].filter((s) => s.type !== 'allpass');
      let sum: Complex = { re: 0, im: 0 };
      for (const p of paths) sum = add(sum, bandResponse(p, f, fs));
      worst = Math.max(worst, Math.abs(magnitudeDb(sum)));
    }
    expect(worst).toBeGreaterThan(0.1); // the DoD tolerance
  });

  it('DoD: the summed bands are flat within ±0.1 dB from 20 Hz to 20 kHz (2, 3, 4 bands; 44.1 and 48 kHz)', () => {
    const freqs = logFrequencies(400, 20, 20000);
    expect(freqs.length).toBeGreaterThanOrEqual(200);
    let maxDev = 0;
    for (const fs of RATES)
      for (const xo of CROSSOVER_SETS)
        for (const f of freqs) {
          const sum = summedResponse(xo, f, fs);
          maxDev = Math.max(maxDev, Math.abs(magnitudeDb(sum)));
          // and the sum equals the product of the allpasses (phase is not flat)
          expect(abs(sum)).toBeCloseTo(1, 9);
        }
    console.info(
      `band splitter: max |sum| deviation = ${maxDev.toExponential(3)} dB`,
    );
    expect(maxDev).toBeLessThan(0.1);
  });

  it('each band is about −6.02 dB at its own crossover(s)', () => {
    for (const fs of RATES) {
      for (const xo of [
        [120, 1000, 5000],
        [40, 1000, 15000],
      ]) {
        for (const [i, fc] of xo.entries()) {
          const r = bandResponses(xo, fc, fs);
          // the bands below and above crossover i meet at −6.02 dB; the neighbouring
          // crossover (≥ 5× away) adds its LR4 skirt: −20·log10(1 + (1/5)^4) = −0.014 dB
          expect(Math.abs(magnitudeDb(r[i]) - LR4_AT_FC_DB)).toBeLessThan(0.02);
          expect(Math.abs(magnitudeDb(r[i + 1]) - LR4_AT_FC_DB)).toBeLessThan(
            0.02,
          );
        }
      }
    }
  });

  it('summedResponse applies per-band gains', () => {
    const fs = 44100;
    const xo = [120, 1000, 5000];
    for (const f of [60, 400, 2500, 10000]) {
      const r = bandResponses(xo, f, fs);
      const s = summedResponse(xo, f, fs, [1, 0, 1, 0]);
      const ref = add(r[0], r[2]);
      expect(s.re).toBeCloseTo(ref.re, 14);
      expect(s.im).toBeCloseTo(ref.im, 14);
    }
    expect(() => summedResponse(xo, 100, fs, [1, 1])).toThrow(RangeError);
  });

  it('logFrequencies is log-spaced and inclusive', () => {
    const f = logFrequencies(201, 20, 20000);
    expect(f.length).toBe(201);
    expect(f[0]).toBeCloseTo(20, 9);
    expect(f[200]).toBeCloseTo(20000, 6);
    expect(f[100]).toBeCloseTo(Math.sqrt(20 * 20000), 6);
  });
});

describe('crossover clamping', () => {
  it('keeps the order with a minimum ratio and stays inside 20 Hz … min(20 kHz, 0.45·fs)', () => {
    const fs = 44100;
    expect(maxCrossoverHz(44100)).toBe(19845);
    expect(maxCrossoverHz(96000)).toBe(20000);
    const xo = [120, 1000, 5000];
    expect(clampCrossover(xo, 1, 2000, fs)).toEqual([120, 2000, 5000]);
    const below = clampCrossover(xo, 1, 50, fs);
    expect(below[1]).toBeCloseTo(120 * MIN_CROSSOVER_RATIO, 9);
    const above = clampCrossover(xo, 1, 9000, fs);
    expect(above[1]).toBeCloseTo(5000 / MIN_CROSSOVER_RATIO, 9);
    expect(clampCrossover(xo, 0, 1, fs)[0]).toBe(20);
    expect(clampCrossover(xo, 2, 1e6, fs)[2]).toBe(19845);
    expect(clampCrossover(xo, 1, Number.NaN, fs)).toEqual(xo); // ignored
    expect(xo).toEqual([120, 1000, 5000]); // input not mutated
    expect(() => clampCrossover(xo, 3, 100, fs)).toThrow(RangeError);
    for (const c of [below, above])
      expect(() => validateCrossovers(c, fs)).not.toThrow();
  });
});

describe('solo / mute mask (additive solo, mute wins)', () => {
  const st = (solo: boolean, muted: boolean): BandState => ({ solo, muted });
  it('no solo, no mute: all bands pass', () => {
    expect(
      bandGains([st(false, false), st(false, false), st(false, false)]),
    ).toEqual([1, 1, 1]);
  });
  it('mute removes only that band', () => {
    expect(
      bandGains([st(false, false), st(false, true), st(false, false)]),
    ).toEqual([1, 0, 1]);
  });
  it('solo is additive: every soloed band plays, the others are silent', () => {
    expect(
      bandGains([st(true, false), st(false, false), st(false, false)]),
    ).toEqual([1, 0, 0]);
    expect(
      bandGains([st(true, false), st(false, false), st(true, false)]),
    ).toEqual([1, 0, 1]);
  });
  it('mute wins over solo', () => {
    expect(
      bandGains([st(true, true), st(false, false), st(true, false)]),
    ).toEqual([0, 0, 1]);
    // all soloed bands muted: silence (solo still excludes the others)
    expect(bandGains([st(true, true), st(false, false)])).toEqual([0, 0]);
  });
  it('all bands soloed equals no solo', () => {
    expect(bandGains([st(true, false), st(true, false)])).toEqual([1, 1]);
  });
});

describe('Web Audio mapping (lowpass/highpass Q is in dB, allpass Q is linear)', () => {
  it('converts stages to BiquadFilterNode parameter values', () => {
    expect(
      toWebAudioBiquad({
        type: 'lowpass',
        frequency: 120,
        q: Math.SQRT1_2,
        crossover: 0,
      }),
    ).toEqual({
      type: 'lowpass',
      frequency: 120,
      Q: 20 * Math.log10(Math.SQRT1_2),
    });
    expect(
      toWebAudioBiquad({
        type: 'allpass',
        frequency: 5000,
        q: Math.SQRT1_2,
        crossover: 2,
      }),
    ).toEqual({
      type: 'allpass',
      frequency: 5000,
      Q: Math.SQRT1_2,
    });
    expect(
      toWebAudioBiquad({
        type: 'highpass',
        frequency: 1,
        q: Math.SQRT1_2,
        crossover: 0,
      }).Q,
    ).toBeCloseTo(-3.0103, 4);
  });

  it('the spec formulas applied to those values give the core coefficients', () => {
    for (const fs of RATES)
      for (const path of bandPaths([40, 1000, 15000]))
        for (const stage of path) {
          const native = webAudioBiquadCoefficients(
            toWebAudioBiquad(stage),
            fs,
          );
          const core = stageCoefficients(stage, fs);
          for (const k of ['b0', 'b1', 'b2', 'a1', 'a2'] as const)
            expect(native[k]).toBeCloseTo(core[k], 13);
        }
  });

  it('a lowpass node with Q = Math.SQRT1_2 (taken as dB) would NOT be Butterworth', () => {
    const fs = 48000;
    const wrong = webAudioBiquadCoefficients(
      { type: 'lowpass', frequency: 1000, Q: Math.SQRT1_2 },
      fs,
    );
    expect(magnitudeDb(biquadResponse(wrong, 1000, fs))).toBeGreaterThan(-2.5);
  });
});

describe('time domain (JS biquads)', () => {
  it('processBiquad reproduces the impulse response predicted by the coefficients', () => {
    const c = butterworthSection('lowpass', 1000, 48000);
    const x = new Float64Array(4);
    x[0] = 1;
    const y = processBiquad(c, x);
    expect(y[0]).toBeCloseTo(c.b0, 15);
    expect(y[1]).toBeCloseTo(c.b1 - c.a1 * c.b0, 15);
    expect(y[2]).toBeCloseTo(c.b2 - c.a1 * y[1] - c.a2 * y[0], 15);
  });

  it('impulse → summed bands → FFT magnitude is flat within ±0.1 dB from 20 Hz to 20 kHz', () => {
    const N = 1 << 16;
    let maxDev = 0;
    for (const fs of RATES)
      for (const xo of [
        [120],
        [120, 1000],
        [120, 1000, 5000],
        [40, 1000, 15000],
      ]) {
        const x = new Float64Array(N);
        x[0] = 1;
        const bands = processBands(xo, fs, x);
        expect(bands.length).toBe(xo.length + 1);
        const re = new Float64Array(N);
        const im = new Float64Array(N);
        for (const b of bands) for (let i = 0; i < N; i++) re[i] += b[i];
        fft(re, im);
        const lo = Math.ceil((20 * N) / fs);
        const hi = Math.floor((20000 * N) / fs);
        for (let k = lo; k <= hi; k++) {
          const db = 10 * Math.log10(re[k] * re[k] + im[k] * im[k]);
          maxDev = Math.max(maxDev, Math.abs(db));
        }
      }
    console.info(
      `band splitter (impulse/FFT): max deviation = ${maxDev.toExponential(3)} dB`,
    );
    expect(maxDev).toBeLessThan(0.1);
  });

  it("each band's impulse-response spectrum matches bandResponse", () => {
    const N = 1 << 15;
    const fs = 44100;
    const xo = [120, 1000, 5000];
    const x = new Float64Array(N);
    x[0] = 1;
    const bands = processBands(xo, fs, x);
    for (const [i, b] of bands.entries()) {
      const re = Float64Array.from(b);
      const im = new Float64Array(N);
      fft(re, im);
      for (const k of [50, 300, 1500, 6000, 12000]) {
        const f = (k * fs) / N;
        const want = bandResponse(bandPaths(xo)[i], f, fs);
        expect(re[k]).toBeCloseTo(want.re, 9);
        expect(im[k]).toBeCloseTo(want.im, 9);
      }
    }
  });

  it('white noise: the summed bands keep the input energy (allpass), and the bands split it', () => {
    const fs = 48000;
    const xo = [120, 1000, 5000];
    const n = 48000;
    const x = new Float64Array(n + 32768); // zero tail lets the filters ring out
    x.set(noise(n));
    const bands = processBands(xo, fs, x);
    const energy = (a: ArrayLike<number>) => {
      let e = 0;
      for (let i = 0; i < a.length; i++) e += a[i] * a[i];
      return e;
    };
    const sum = new Float64Array(x.length);
    for (const b of bands) for (let i = 0; i < x.length; i++) sum[i] += b[i];
    const ratioDb = 10 * Math.log10(energy(sum) / energy(x));
    expect(Math.abs(ratioDb)).toBeLessThan(0.01);
    // white noise: the top band (5 kHz … 24 kHz) holds most of the energy, the low band little
    const share = bands.map((b) => energy(b) / energy(x));
    expect(share[3]).toBeGreaterThan(0.7);
    expect(share[0]).toBeLessThan(0.02);
    // Float32Array input works too (what a worklet would pass)
    const f32 = processBands(xo, fs, Float32Array.from(x.subarray(0, 256)));
    expect(f32[0]).toBeInstanceOf(Float64Array);
  });
});
