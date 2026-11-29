import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FORMANT_PARAMS,
  FormantFilter,
  type FormantParams,
  VOWELS,
  VOWEL_FORMANTS,
  bandpassInto,
  formantBandAt,
  formantBankResponse,
  formantCoefficients,
  formantsAt,
  interpolateFormants,
  morphAt,
  sanitizeFormantParams,
  vowelAt,
  vowelPosition,
} from './bass-formant-core';
import { toneAmplitude } from './test-support/spectrum';

const FS = 44100;

/** Local maxima of the bank's magnitude response between 100 Hz and 5 kHz (1 Hz grid). */
function peaks(params: FormantParams): number[] {
  const fs = formantsAt(params, 0);
  const mag = (f: number) => formantBankResponse(fs, f, FS).magnitude;
  const out: number[] = [];
  let a = mag(99);
  let b = mag(100);
  for (let f = 101; f <= 5000; f++) {
    const c = mag(f);
    if (b > a && b >= c) out.push(f - 1);
    a = b;
    b = c;
  }
  return out;
}

describe('vowel table (Peterson & Barney 1952, adult male averages)', () => {
  it('has the five vowels with F1 < F2 < F3', () => {
    expect(VOWELS).toEqual(['a', 'e', 'i', 'o', 'u']);
    for (const v of VOWELS) {
      const [f1, f2, f3] = VOWEL_FORMANTS[v].map((f) => f.hz);
      expect(f1).toBeLessThan(f2);
      expect(f2).toBeLessThan(f3);
    }
    expect(VOWEL_FORMANTS.a.map((f) => f.hz)).toEqual([730, 1090, 2440]);
    expect(VOWEL_FORMANTS.i.map((f) => f.hz)).toEqual([270, 2290, 3010]);
    expect(VOWEL_FORMANTS.u.map((f) => f.hz)).toEqual([300, 870, 2240]);
  });

  it.each(VOWELS)(
    'vowel %s: the bank response peaks at the table frequencies (within 5 %)',
    (v) => {
      const p = sanitizeFormantParams({
        ...DEFAULT_FORMANT_PARAMS,
        vowel: vowelPosition(v),
        morph: 0,
        lfoDepth: 0,
      });
      const found = peaks(p);
      for (const f of VOWEL_FORMANTS[v]) {
        const nearest = found.reduce((m, x) =>
          Math.abs(x - f.hz) < Math.abs(m - f.hz) ? x : m,
        );
        expect(Math.abs(nearest - f.hz) / f.hz).toBeLessThan(0.05);
      }
    },
  );

  it('count 2 keeps only F1 and F2', () => {
    const p = sanitizeFormantParams({
      ...DEFAULT_FORMANT_PARAMS,
      vowel: vowelPosition('a'),
      count: 2,
    });
    expect(formantsAt(p, 0)).toHaveLength(2);
    expect(peaks(p)).toHaveLength(2);
  });
});

describe('vowel morph', () => {
  it('position 0..4 walks a -> e -> i -> o -> u; integer positions are the table vowels', () => {
    expect(vowelPosition('a')).toBe(0);
    expect(vowelPosition('u')).toBe(4);
    const p = (vowel: number) =>
      formantsAt(
        sanitizeFormantParams({ ...DEFAULT_FORMANT_PARAMS, vowel, morph: 0 }),
        0,
      ).map((f) => f.hz);
    expect(p(2)).toEqual(VOWEL_FORMANTS.i.map((f) => f.hz));
    // halfway between a and e: geometric mean (interpolation in log frequency)
    const mid = p(0.5);
    VOWEL_FORMANTS.a.forEach((f, k) =>
      expect(mid[k]).toBeCloseTo(Math.sqrt(f.hz * VOWEL_FORMANTS.e[k].hz), 9),
    );
  });

  it('morphs directly from one vowel to another: frequencies move monotonically, the ends are exact', () => {
    const a = VOWEL_FORMANTS.u;
    const b = VOWEL_FORMANTS.a;
    expect(interpolateFormants(a, b, 0).map((f) => f.hz)).toEqual(
      a.map((f) => f.hz),
    );
    expect(interpolateFormants(a, b, 1).map((f) => f.hz)).toEqual(
      b.map((f) => f.hz),
    );
    let prev = interpolateFormants(a, b, 0);
    for (let t = 0.1; t <= 1.0001; t += 0.1) {
      const cur = interpolateFormants(a, b, t);
      cur.forEach((f, k) => {
        expect(Math.sign(f.hz - prev[k].hz)).toBe(Math.sign(b[k].hz - a[k].hz));
        expect(f.gainDb).toBeCloseTo(
          a[k].gainDb + t * (b[k].gainDb - a[k].gainDb),
          9,
        );
      });
      prev = cur;
    }
  });

  it('the bank peaks follow the morph (u -> a at 50 %: F1 near √(300·730))', () => {
    const p = sanitizeFormantParams({
      ...DEFAULT_FORMANT_PARAMS,
      vowel: vowelPosition('u'),
      vowelB: vowelPosition('a'),
      morph: 0.5,
      lfoDepth: 0,
    });
    const f1 = peaks(p)[0];
    expect(
      Math.abs(f1 - Math.sqrt(300 * 730)) / Math.sqrt(300 * 730),
    ).toBeLessThan(0.05);
  });

  it('the morph LFO sweeps 0 -> depth -> 0 once per cycle (raised cosine), clamped to 0..1', () => {
    const p = sanitizeFormantParams({
      ...DEFAULT_FORMANT_PARAMS,
      morph: 0,
      lfoRateHz: 2,
      lfoDepth: 1,
    });
    expect(morphAt(p, 0)).toBeCloseTo(0, 12);
    expect(morphAt(p, 0.25)).toBeCloseTo(1, 12);
    expect(morphAt(p, 0.125)).toBeCloseTo(0.5, 12);
    expect(morphAt({ ...p, morph: 0.8 }, 0.25)).toBe(1);
  });
});

describe('FormantFilter (the worklet DSP)', () => {
  function run(params: Partial<FormantParams>, x: Float32Array): Float32Array {
    const f = new FormantFilter({
      sampleRate: FS,
      params: sanitizeFormantParams({ ...DEFAULT_FORMANT_PARAMS, ...params }),
    });
    const out = new Float32Array(x.length);
    for (let o = 0; o < x.length; o += 128) {
      const len = Math.min(128, x.length - o);
      f.process([x.subarray(o, o + len)], [out.subarray(o, o + len)], len);
    }
    return out;
  }

  it('a steady sine at F1 of "a" comes out at the bank gain (≈ 1 at a 0 dB formant peak)', () => {
    const n = FS;
    const x = Float32Array.from({ length: n }, (_, i) =>
      Math.sin((2 * Math.PI * 730 * i) / FS),
    );
    const y = run({ vowel: 0, morph: 0, lfoDepth: 0, mix: 1, outputDb: 0 }, x);
    const expected = formantBankResponse(VOWEL_FORMANTS.a, 730, FS).magnitude;
    expect(toneAmplitude(y.subarray(n / 2), 730, FS)).toBeCloseTo(expected, 2);
    // and a tone between formants is cut
    const x2 = Float32Array.from({ length: n }, (_, i) =>
      Math.sin((2 * Math.PI * 4500 * i) / FS),
    );
    const y2 = run(
      { vowel: 0, morph: 0, lfoDepth: 0, mix: 1, outputDb: 0 },
      x2,
    );
    expect(toneAmplitude(y2.subarray(n / 2), 4500, FS)).toBeLessThan(0.1);
  });

  it('mix 0 is the dry signal', () => {
    const x = Float32Array.from({ length: 512 }, (_, i) => Math.sin(i * 0.1));
    const y = run({ mix: 0, outputDb: 0 }, x);
    for (let i = 0; i < x.length; i++) expect(y[i]).toBeCloseTo(x[i], 6);
  });

  it('stays bounded while the LFO sweeps fast (time-varying coefficients)', () => {
    const n = FS;
    let seed = 1;
    const noise = Float32Array.from({ length: n }, () => {
      seed = (seed * 16807) % 2147483647;
      return (seed / 2147483647) * 2 - 1;
    });
    const y = run(
      { vowel: 4, vowelB: 2, lfoRateHz: 20, lfoDepth: 1, mix: 1, outputDb: 0 },
      noise,
    );
    const peak = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(Number.isFinite(peak)).toBe(true);
    expect(peak).toBeLessThan(4);
  });

  it('sanitize clamps positions, rates and count', () => {
    const p = sanitizeFormantParams({
      ...DEFAULT_FORMANT_PARAMS,
      vowel: 9,
      vowelB: -2,
      morph: 3,
      lfoRateHz: 500,
      count: 7 as 2,
    });
    expect(p.vowel).toBe(4);
    expect(p.vowelB).toBe(0);
    expect(p.morph).toBe(1);
    expect(p.lfoRateHz).toBe(20);
    expect(p.count).toBe(3);
  });
});

describe('allocation-free helpers used by the worklet', () => {
  it('formantBandAt equals vowelAt(position)[k] and writes into the given object', () => {
    const out = { hz: 0, bandwidthHz: 0, gainDb: 0 };
    for (const pos of [0, 0.3, 1, 2.5, 3.99, 4])
      for (let k = 0; k < 3; k++) {
        const r = formantBandAt(pos, k, out);
        expect(r).toBe(out);
        const want = vowelAt(pos)[k];
        expect(r.hz).toBeCloseTo(want.hz, 9);
        expect(r.bandwidthHz).toBeCloseTo(want.bandwidthHz, 9);
        expect(r.gainDb).toBeCloseTo(want.gainDb, 9);
      }
  });

  it("bandpassInto equals eq-core's cookbook band-pass", () => {
    const out = { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };
    for (const f of VOWEL_FORMANTS.o) {
      const want = formantCoefficients(f, FS);
      const got = bandpassInto(out, f.hz, f.hz / f.bandwidthHz, FS);
      for (const key of ['b0', 'b1', 'b2', 'a1', 'a2'] as const)
        expect(got[key]).toBeCloseTo(want[key], 14);
    }
  });
});
