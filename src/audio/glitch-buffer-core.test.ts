import { describe, expect, it } from 'vitest';
import {
  CaptureRing,
  LoopSource,
  crossfadeWeight,
  fadeLength,
  hermite4,
  mulberry32,
} from './glitch-buffer-core';

describe('mulberry32 (seeded PRNG)', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const sa = Array.from({ length: 50 }, a);
    expect(Array.from({ length: 50 }, b)).toEqual(sa);
    expect(Array.from({ length: 50 }, c)).not.toEqual(sa);
  });

  it('stays in [0, 1) and is roughly uniform', () => {
    const r = mulberry32(7);
    const bins = new Array(10).fill(0);
    for (let i = 0; i < 100000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      bins[Math.floor(v * 10)]++;
    }
    for (const b of bins) expect(Math.abs(b - 10000)).toBeLessThan(500);
  });
});

describe('hermite4 (4-point cubic interpolation)', () => {
  it('passes through the samples and reproduces quadratics exactly', () => {
    expect(hermite4(1, 2, 3, 4, 0)).toBe(2);
    expect(hermite4(1, 2, 3, 4, 1)).toBe(3);
    const q = (x: number) => 0.3 * x * x - x + 2;
    for (const f of [0.1, 0.25, 0.5, 0.9])
      expect(hermite4(q(-1), q(0), q(1), q(2), f)).toBeCloseTo(q(f), 12);
  });

  it('beats linear interpolation on a sine at 1/8 of the sample rate', () => {
    const w = (2 * Math.PI) / 8;
    let errCubic = 0;
    let errLin = 0;
    for (let i = 1; i < 100; i++)
      for (const f of [0.25, 0.5, 0.75]) {
        const s = (k: number) => Math.sin(w * k);
        const exact = Math.sin(w * (i + f));
        errCubic = Math.max(
          errCubic,
          Math.abs(hermite4(s(i - 1), s(i), s(i + 1), s(i + 2), f) - exact),
        );
        errLin = Math.max(
          errLin,
          Math.abs(s(i) + f * (s(i + 1) - s(i)) - exact),
        );
      }
    expect(errCubic).toBeLessThan(errLin / 3);
  });
});

describe('CaptureRing', () => {
  it('reads back what was written, by absolute index, and 0 for overwritten samples', () => {
    const r = new CaptureRing(1, 8);
    for (let i = 0; i < 20; i++) r.writeFrame([i]);
    expect(r.written).toBe(20);
    expect(r.sample(0, 19)).toBe(19);
    expect(r.sample(0, 12)).toBe(12);
    expect(r.sample(0, 11)).toBe(0); // overwritten (capacity 8)
    expect(r.oldest).toBe(12);
    // the not-yet-written future clamps to the newest sample
    expect(r.sample(0, 25)).toBe(19);
  });

  it('interpolates fractional positions (cubic) and returns exact integers', () => {
    const r = new CaptureRing(2, 64);
    for (let i = 0; i < 32; i++) r.writeFrame([i * 2, -i]);
    expect(r.read(0, 10)).toBe(20);
    expect(r.read(0, 10.5)).toBeCloseTo(21, 12); // linear ramp
    expect(r.read(1, 10.25)).toBeCloseTo(-10.25, 12);
  });

  it('seek() moves the write head; a jump clears stale material', () => {
    const r = new CaptureRing(1, 16);
    for (let i = 0; i < 10; i++) r.writeFrame([1]);
    r.seek(10); // no-op
    expect(r.sample(0, 9)).toBe(1);
    r.seek(1000);
    expect(r.written).toBe(1000);
    expect(r.sample(0, 999)).toBe(0);
  });

  it('writeBlock writes n frames from channel arrays (mono input feeds every channel)', () => {
    const r = new CaptureRing(2, 16);
    r.writeBlock([Float32Array.from([1, 2, 3])], 0, 3);
    expect(r.sample(1, 2)).toBe(3);
  });
});

describe('LoopSource', () => {
  it('wraps positions modulo its length', () => {
    const s = new LoopSource([Float32Array.from([0, 1, 2, 3])]);
    expect(s.read(0, 5)).toBe(1);
    expect(s.read(0, -1)).toBe(3);
    expect(s.read(1, 2)).toBe(2); // missing channel reads channel 0
  });
});

describe('crossfades', () => {
  it('fade length is about 2 ms', () => {
    expect(fadeLength(44100)).toBe(88);
    expect(fadeLength(48000)).toBe(96);
  });

  it('weights rise monotonically from near 0 to near 1 and reach 1 after the fade', () => {
    const X = 88;
    let prev = 0;
    for (let k = 0; k < X; k++) {
      const w = crossfadeWeight(k, X);
      expect(w).toBeGreaterThan(prev);
      expect(w).toBeLessThan(1);
      prev = w;
    }
    expect(crossfadeWeight(0, X)).toBeLessThan(0.001);
    expect(crossfadeWeight(X, X)).toBe(1);
    // symmetric: w(k) + w(X − 1 − k) = 1
    for (let k = 0; k < X; k++)
      expect(crossfadeWeight(k, X) + crossfadeWeight(X - 1 - k, X)).toBeCloseTo(
        1,
        12,
      );
  });
});
