import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { biquadResponse } from './eq-core';
import { K_WEIGHT_FILTERS, kWeightCoefficients } from './k-weighting';

describe('rough K-weighting', () => {
  it("matches engine.ts's kWeightedTap values", () => {
    const src = readFileSync(join(__dirname, 'engine.ts'), 'utf8');
    const body = src.slice(src.indexOf('function kWeightedTap'));
    const [hp, shelf] = K_WEIGHT_FILTERS;
    expect(body).toMatch(
      new RegExp(`hp\\.frequency\\.value = ${hp.frequency};`),
    );
    expect(body).toMatch(new RegExp(`hp\\.Q\\.value = ${hp.Q};`));
    expect(body).toMatch(
      new RegExp(`shelf\\.frequency\\.value = ${shelf.frequency};`),
    );
    expect(body).toMatch(new RegExp(`shelf\\.gain\\.value = ${shelf.gain};`));
  });

  it('cuts the deep lows and lifts the highs by about 4 dB', () => {
    const fs = 44100;
    const c = kWeightCoefficients(fs);
    const db = (f: number) =>
      20 *
      Math.log10(c.reduce((m, k) => m * biquadResponse(k, f, fs).magnitude, 1));
    expect(db(15)).toBeLessThan(-10);
    expect(Math.abs(db(500))).toBeLessThan(0.5);
    expect(db(10000)).toBeGreaterThan(3.5);
    expect(db(10000)).toBeLessThan(4.5);
  });
});
