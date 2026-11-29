import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OVERSAMPLE,
  Downsampler,
  Oversampler,
  Upsampler,
  besselI0,
  kaiserLowpass,
  oversampleTaps,
  oversamplingLatency,
} from './bass-oversample';
import { toneAmplitude } from './test-support/spectrum';

const FS = 44100;

function freqResponse(h: Float64Array, f: number): number {
  let re = 0;
  let im = 0;
  for (let k = 0; k < h.length; k++) {
    re += h[k] * Math.cos(2 * Math.PI * f * k);
    im -= h[k] * Math.sin(2 * Math.PI * f * k);
  }
  return Math.hypot(re, im);
}

describe('Kaiser windowed-sinc low-pass', () => {
  it('besselI0 matches known values', () => {
    expect(besselI0(0)).toBe(1);
    expect(besselI0(1)).toBeCloseTo(1.2660658777520082, 12);
    expect(besselI0(8)).toBeCloseTo(427.56411572180474, 8);
  });

  it('is symmetric (linear phase) with unity DC gain', () => {
    const h = kaiserLowpass(129, 0.115, 8);
    expect(h.length).toBe(129);
    for (let k = 0; k < 129; k++) expect(h[k]).toBeCloseTo(h[128 - k], 14);
    expect(h.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('4x filter: flat to 15 kHz, at least 75 dB down above 24.1 kHz (where aliases would fold back below 20 kHz)', () => {
    const os = 4;
    const h = kaiserLowpass(
      oversampleTaps(os),
      DEFAULT_OVERSAMPLE.cutoff / (2 * os),
      DEFAULT_OVERSAMPLE.beta,
    );
    for (let f = 0; f <= 15000; f += 500)
      expect(
        Math.abs(20 * Math.log10(freqResponse(h, f / (FS * os)))),
      ).toBeLessThan(0.1);
    for (let f = 24100; f <= (FS * os) / 2; f += 300)
      expect(20 * Math.log10(freqResponse(h, f / (FS * os)))).toBeLessThan(-75);
  });
});

describe('Oversampler', () => {
  it('latency is (taps − 1)/factor base samples: 32 for 2x and 4x, 0 for 1x', () => {
    expect(oversamplingLatency(1)).toBe(0);
    expect(oversamplingLatency(2)).toBe(32);
    expect(oversamplingLatency(4)).toBe(32);
    expect(new Oversampler(4).latencySamples).toBe(32);
  });

  it('factor 1 is an exact passthrough of the shaping function', () => {
    const o = new Oversampler(1);
    expect(o.run(0.25, (v) => v * 2)).toBe(0.5);
  });

  it.each([2, 4] as const)(
    '%ix up -> identity -> down returns a 1 kHz sine delayed by the latency (error < 1e-3)',
    (factor) => {
      const o = new Oversampler(factor);
      const n = 4096;
      const x = Array.from({ length: n }, (_, i) =>
        Math.sin((2 * Math.PI * 1000 * i) / FS),
      );
      const y = x.map((v) => o.run(v, (u) => u));
      const L = o.latencySamples;
      let err = 0;
      for (let i = 512; i < n; i++)
        err = Math.max(err, Math.abs(y[i] - x[i - L]));
      expect(err).toBeLessThan(1e-3);
    },
  );

  it('the upsampler images and the downsampler aliases are rejected', () => {
    // A 30 kHz tone at the 4x rate must not come back below Nyquist after decimation.
    const h = kaiserLowpass(
      oversampleTaps(4),
      DEFAULT_OVERSAMPLE.cutoff / 8,
      DEFAULT_OVERSAMPLE.beta,
    );
    const down = new Downsampler(4, h);
    const n = 8192;
    const y = new Float64Array(n);
    const frame = new Float64Array(4);
    for (let i = 0; i < n; i++) {
      for (let p = 0; p < 4; p++)
        frame[p] = Math.sin((2 * Math.PI * 30000 * (4 * i + p)) / (4 * FS));
      y[i] = down.process(frame);
    }
    // 30 kHz folds to 44.1 − 30 = 14.1 kHz at the base rate
    expect(
      20 * Math.log10(toneAmplitude(y.subarray(1024), 14100, FS)),
    ).toBeLessThan(-75);

    const up = new Upsampler(4, h);
    const out = new Float64Array(4);
    const z = new Float64Array(4 * n);
    for (let i = 0; i < n; i++) {
      up.process(Math.sin((2 * Math.PI * 1000 * i) / FS), out);
      z.set(out, 4 * i);
    }
    const tail = z.subarray(4096);
    expect(toneAmplitude(tail, 1000, 4 * FS)).toBeCloseTo(1, 2);
    // first image of 1 kHz at 44.1 − 1 = 43.1 kHz
    expect(20 * Math.log10(toneAmplitude(tail, 43100, 4 * FS))).toBeLessThan(
      -75,
    );
  });
});
