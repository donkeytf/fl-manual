import { describe, expect, it } from 'vitest';
import {
  type BiquadCoefficients,
  type EqBand,
  type FilterParams,
  WEB_AUDIO_SHELF_Q,
  bandResponseDb,
  bandStages,
  bandwidthToQ,
  biquadResponse,
  butterworthQs,
  combinedResponseDb,
  filterResponseDb,
  fromWebAudioParams,
  logFrequencies,
  magnitudeDb,
  qToBandwidth,
  rbjCoefficients,
  shelfSlopeToQ,
  toWebAudioParams,
  webAudioCoefficients,
} from './eq-core';

const FS = 44100;
const MINUS_3DB = 20 * Math.log10(Math.SQRT1_2); // -3.0103 dB

function expectCoeffs(
  actual: BiquadCoefficients,
  expected: [number, number, number, number, number],
  tol = 1e-12,
) {
  const got = [actual.b0, actual.b1, actual.b2, actual.a1, actual.a2];
  got.forEach((v, i) => expect(Math.abs(v - expected[i])).toBeLessThan(tol));
}

/**
 * Literal values from an independent Python transcription of the RBJ Audio EQ Cookbook
 * (unnormalized formulas, divided by a0 at the end). See the PR notes for the script.
 */
const COOKBOOK_CASES: [
  FilterParams,
  number,
  [number, number, number, number, number],
][] = [
  [
    { type: 'lowpass', frequency: 1000, q: 0.7071, gainDb: 0 },
    48000,
    [
      0.00391612348715644, 0.00783224697431288, 0.00391612348715644,
      -1.81533961166253, 0.831004105611155,
    ],
  ],
  [
    { type: 'highpass', frequency: 1000, q: 0.7071, gainDb: 0 },
    48000,
    [
      0.911585929318421, -1.82317185863684, 0.911585929318421,
      -1.81533961166253, 0.831004105611155,
    ],
  ],
  [
    { type: 'bandpass', frequency: 2500, q: 2, gainDb: 0 },
    44100,
    [
      0.0801860639024144, 0, -0.0801860639024144, -1.72415869285021,
      0.839627872195171,
    ],
  ],
  [
    { type: 'notch', frequency: 60, q: 10, gainDb: 0 },
    44100,
    [
      0.999572760245797, -1.99907247442645, 0.999572760245797,
      -1.99907247442645, 0.999145520491594,
    ],
  ],
  [
    { type: 'peaking', frequency: 1000, q: 1, gainDb: 6 },
    48000,
    [
      1.04395308699034, -1.8953207239366, 0.867722284759857, -1.8953207239366,
      0.911675371750192,
    ],
  ],
  [
    { type: 'peaking', frequency: 250, q: 4, gainDb: -9 },
    44100,
    [
      0.995214235088169, -1.98390554436889, 0.989950475921112,
      -1.98390554436889, 0.98516471100928,
    ],
  ],
  [
    { type: 'lowshelf', frequency: 200, q: Math.SQRT1_2, gainDb: 6 },
    48000,
    [
      1.00644557785114, -1.96861235232003, 0.963120058272841, -1.96885010738573,
      0.969327881058289,
    ],
  ],
  [
    { type: 'highshelf', frequency: 8000, q: Math.SQRT1_2, gainDb: -4 },
    44100,
    [
      0.749209407682781, -0.285627917825207, 0.147881908599403,
      -0.631510132136324, 0.242973530593302,
    ],
  ],
];

describe('rbjCoefficients (Audio EQ Cookbook)', () => {
  it.each(COOKBOOK_CASES)(
    'matches the cookbook for %o at %i Hz',
    (p, fs, expected) => {
      expectCoeffs(rbjCoefficients(p, fs), expected);
    },
  );

  it('rejects non-positive Q and out-of-range frequencies', () => {
    const base: FilterParams = {
      type: 'peaking',
      frequency: 1000,
      q: 1,
      gainDb: 3,
    };
    expect(() => rbjCoefficients({ ...base, q: 0 }, FS)).toThrow(RangeError);
    expect(() => rbjCoefficients({ ...base, frequency: 0 }, FS)).toThrow(
      RangeError,
    );
    expect(() => rbjCoefficients({ ...base, frequency: FS / 2 }, FS)).toThrow(
      RangeError,
    );
  });
});

describe('magnitude response', () => {
  it('a unity biquad is flat with zero phase', () => {
    const unity = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    for (const f of [20, 1000, 20000]) {
      const r = biquadResponse(unity, f, FS);
      expect(r.magnitude).toBeCloseTo(1, 12);
      expect(r.phase).toBeCloseTo(0, 12);
    }
  });

  it('peaking gain at f0 equals the set gain within 0.01 dB', () => {
    for (const gainDb of [-18, -6, -0.5, 0.5, 3, 12, 18]) {
      for (const frequency of [40, 250, 1000, 6000, 16000]) {
        for (const q of [0.3, 0.7071, 2, 8]) {
          const db = filterResponseDb(
            { type: 'peaking', frequency, q, gainDb },
            frequency,
            FS,
          );
          expect(Math.abs(db - gainDb)).toBeLessThan(0.01);
        }
      }
    }
  });

  it('peaking with 0 dB gain is flat', () => {
    for (const f of [30, 500, 9000]) {
      expect(
        filterResponseDb(
          { type: 'peaking', frequency: 1000, q: 2, gainDb: 0 },
          f,
          FS,
        ),
      ).toBeCloseTo(0, 9);
    }
  });

  it('low shelf reaches the set gain at DC and 0 dB at Nyquist', () => {
    for (const gainDb of [-12, -3, 6, 15]) {
      const p: FilterParams = {
        type: 'lowshelf',
        frequency: 200,
        q: Math.SQRT1_2,
        gainDb,
      };
      const c = rbjCoefficients(p, FS);
      // exactly at DC (z = 1) and Nyquist (z = -1)
      expect(magnitudeDb(c, 0, FS)).toBeCloseTo(gainDb, 9);
      expect(magnitudeDb(c, FS / 2, FS)).toBeCloseTo(0, 9);
      // and approaching: 10 Hz is within 0.05 dB of the set gain
      expect(Math.abs(magnitudeDb(c, 10, FS) - gainDb)).toBeLessThan(0.05);
      // half the gain at the shelf frequency
      expect(magnitudeDb(c, 200, FS)).toBeCloseTo(gainDb / 2, 9);
    }
  });

  it('high shelf reaches the set gain at Nyquist and 0 dB at DC', () => {
    for (const gainDb of [-9, 4, 12]) {
      const c = rbjCoefficients(
        { type: 'highshelf', frequency: 4000, q: Math.SQRT1_2, gainDb },
        FS,
      );
      expect(magnitudeDb(c, FS / 2, FS)).toBeCloseTo(gainDb, 9);
      expect(magnitudeDb(c, 0, FS)).toBeCloseTo(0, 9);
      expect(magnitudeDb(c, 4000, FS)).toBeCloseTo(gainDb / 2, 9);
    }
  });

  it('HPF and LPF are -3.01 dB at f0 for Q = 0.7071 (Butterworth)', () => {
    for (const type of ['lowpass', 'highpass'] as const) {
      for (const frequency of [30, 100, 1000, 8000, 15000]) {
        const db = filterResponseDb(
          { type, frequency, q: Math.SQRT1_2, gainDb: 0 },
          frequency,
          FS,
        );
        expect(db).toBeCloseTo(MINUS_3DB, 6);
        expect(db.toFixed(2)).toBe('-3.01');
      }
    }
  });

  it('LPF/HPF magnitude at f0 equals Q (resonance peak grows with Q)', () => {
    for (const q of [0.5, 1, 2, 5]) {
      expect(
        filterResponseDb(
          { type: 'lowpass', frequency: 2000, q, gainDb: 0 },
          2000,
          FS,
        ),
      ).toBeCloseTo(20 * Math.log10(q), 6);
    }
  });

  it('LPF passes DC at 0 dB and blocks Nyquist; HPF the opposite', () => {
    const lp = rbjCoefficients(
      { type: 'lowpass', frequency: 1000, q: 0.7071, gainDb: 0 },
      FS,
    );
    const hp = rbjCoefficients(
      { type: 'highpass', frequency: 1000, q: 0.7071, gainDb: 0 },
      FS,
    );
    expect(magnitudeDb(lp, 0, FS)).toBeCloseTo(0, 9);
    expect(magnitudeDb(lp, FS / 2, FS)).toBeLessThan(-200);
    expect(magnitudeDb(hp, FS / 2, FS)).toBeCloseTo(0, 9);
    expect(magnitudeDb(hp, 0, FS)).toBeLessThan(-200);
  });

  it('12 dB/octave asymptotic slope for a single LPF stage', () => {
    const c = rbjCoefficients(
      { type: 'lowpass', frequency: 200, q: Math.SQRT1_2, gainDb: 0 },
      FS,
    );
    const drop = magnitudeDb(c, 1600, FS) - magnitudeDb(c, 3200, FS);
    expect(drop).toBeGreaterThan(11.5);
    expect(drop).toBeLessThan(12.5);
  });

  it('bandpass (constant 0 dB peak) is 0 dB at f0; notch is a deep null', () => {
    expect(
      filterResponseDb(
        { type: 'bandpass', frequency: 3000, q: 3, gainDb: 0 },
        3000,
        FS,
      ),
    ).toBeCloseTo(0, 9);
    expect(
      filterResponseDb(
        { type: 'notch', frequency: 3000, q: 3, gainDb: 0 },
        3000,
        FS,
      ),
    ).toBeLessThan(-200);
  });

  it('gain is ignored by the filter types that do not use it', () => {
    for (const type of ['lowpass', 'highpass', 'bandpass', 'notch'] as const) {
      const a = rbjCoefficients({ type, frequency: 900, q: 1, gainDb: 0 }, FS);
      const b = rbjCoefficients({ type, frequency: 900, q: 1, gainDb: 12 }, FS);
      expect(b).toEqual(a);
    }
  });

  it('every filter type is stable (poles inside the unit circle)', () => {
    for (const type of [
      'lowpass',
      'highpass',
      'bandpass',
      'notch',
      'peaking',
      'lowshelf',
      'highshelf',
    ] as const) {
      for (const frequency of [20, 1000, 20000]) {
        const c = rbjCoefficients(
          { type, frequency, q: 0.7071, gainDb: 12 },
          FS,
        );
        // |a2| < 1 and |a1| < 1 + a2 is the biquad stability triangle
        expect(Math.abs(c.a2)).toBeLessThan(1);
        expect(Math.abs(c.a1)).toBeLessThan(1 + c.a2);
      }
    }
  });
});

describe('Q and bandwidth', () => {
  it('round-trips Q <-> bandwidth in octaves', () => {
    for (const q of [0.3, 0.7071, 1, 1.4142, 4, 20]) {
      expect(bandwidthToQ(qToBandwidth(q))).toBeCloseTo(q, 9);
    }
  });

  it('matches the known pairs: 1 octave = Q 1.414, 2 octaves = Q 0.667', () => {
    expect(bandwidthToQ(1)).toBeCloseTo(1.4142, 3);
    expect(bandwidthToQ(2)).toBeCloseTo(0.6667, 3);
    expect(qToBandwidth(Math.SQRT1_2)).toBeCloseTo(1.9, 1);
  });

  it('higher Q means a narrower band (monotonic)', () => {
    let last = Infinity;
    for (const q of [0.3, 0.5, 1, 2, 4, 8, 16]) {
      const bw = qToBandwidth(q);
      expect(bw).toBeLessThan(last);
      last = bw;
    }
  });

  /** Find f > f0 (or < f0) where the response crosses `targetDb`, by bisection in log-frequency. */
  function edge(p: FilterParams, targetDb: number, dir: 1 | -1): number {
    let near = p.frequency;
    let far = dir > 0 ? p.frequency * 8 : p.frequency / 8;
    for (let i = 0; i < 100; i++) {
      const mid = Math.sqrt(near * far);
      // inside the band |dB| is below the target; outside it is above
      const outside =
        Math.abs(filterResponseDb(p, mid, FS)) > Math.abs(targetDb);
      if (outside) far = mid;
      else near = mid;
    }
    return Math.sqrt(near * far);
  }

  it('bandpass -3 dB edges are BW octaves apart (cookbook definition)', () => {
    for (const bw of [0.5, 1, 2]) {
      const p: FilterParams = {
        type: 'bandpass',
        frequency: 1000,
        q: bandwidthToQ(bw),
        gainDb: 0,
      };
      // magnitude falls away from f0, so search for |dB| crossing 3.0103
      const hi = edge(p, MINUS_3DB, 1);
      const lo = edge(p, MINUS_3DB, -1);
      // edges sit symmetrically (geometric mean ~ f0) and BW octaves apart, within 2%
      expect(Math.log2(hi / lo)).toBeGreaterThan(bw * 0.98);
      expect(Math.log2(hi / lo)).toBeLessThan(bw * 1.02);
      expect(Math.sqrt(hi * lo) / 1000).toBeCloseTo(1, 1);
    }
  });

  it('a wider Q touches more of the spectrum: half an octave away from f0', () => {
    const at = (q: number) =>
      filterResponseDb(
        { type: 'peaking', frequency: 1000, q, gainDb: 12 },
        1000 * Math.SQRT2,
        FS,
      );
    expect(at(0.5)).toBeGreaterThan(at(2));
    expect(at(2)).toBeGreaterThan(at(8));
    expect(at(8)).toBeLessThan(1.5);
  });

  it('shelf slope S = 1 is Q = 1/sqrt(2) at any gain', () => {
    for (const g of [-12, 0, 3, 18]) {
      expect(shelfSlopeToQ(1, g)).toBeCloseTo(Math.SQRT1_2, 12);
    }
    // steeper slope (S > 1) means higher Q, which overshoots
    expect(shelfSlopeToQ(1.5, 12)).toBeGreaterThan(Math.SQRT1_2);
  });
});

describe('cascades and combined response', () => {
  it('Butterworth Q values for orders 2, 4 and 8', () => {
    expect(butterworthQs(2)).toEqual([expect.closeTo(Math.SQRT1_2, 12)]);
    const q4 = butterworthQs(4);
    expect(q4[0]).toBeCloseTo(0.541196, 6);
    expect(q4[1]).toBeCloseTo(1.306563, 6);
    expect(butterworthQs(8).map((q) => Number(q.toFixed(4)))).toEqual([
      0.5098, 0.6013, 0.9, 2.5629,
    ]);
    expect(() => butterworthQs(3)).toThrow(RangeError);
  });

  it('24 and 48 dB/oct high-pass bands stay -3.01 dB at f0 and get steeper', () => {
    const at = (slope: 12 | 24 | 48, f: number) =>
      bandResponseDb(
        {
          type: 'highpass',
          frequency: 100,
          q: Math.SQRT1_2,
          gainDb: 0,
          slope,
        },
        f,
        FS,
      );
    for (const slope of [12, 24, 48] as const) {
      expect(at(slope, 100)).toBeCloseTo(MINUS_3DB, 6);
    }
    // one octave and two octaves below the cutoff
    const drop = (s: 12 | 24 | 48) => at(s, 25) - at(s, 12.5);
    expect(drop(24)).toBeGreaterThan(23);
    expect(drop(48)).toBeGreaterThan(46);
    expect(
      bandStages({
        type: 'highpass',
        frequency: 100,
        q: 1,
        gainDb: 0,
        slope: 48,
      }),
    ).toHaveLength(4);
  });

  it('only HP/LP bands cascade; other types are a single stage', () => {
    const peak: EqBand = {
      type: 'peaking',
      frequency: 500,
      q: 1,
      gainDb: 3,
      slope: 48,
    };
    expect(bandStages(peak)).toHaveLength(1);
  });

  it('combined response is the dB sum of the bands; disabled bands are skipped', () => {
    const bands: EqBand[] = [
      { type: 'highpass', frequency: 80, q: Math.SQRT1_2, gainDb: 0 },
      { type: 'peaking', frequency: 300, q: 2, gainDb: -6 },
      { type: 'highshelf', frequency: 8000, q: Math.SQRT1_2, gainDb: 4 },
      {
        type: 'peaking',
        frequency: 3000,
        q: 1,
        gainDb: 12,
        enabled: false,
      },
    ];
    const freqs = logFrequencies(64, 20, 20000);
    const sum = combinedResponseDb(bands, freqs, FS);
    freqs.forEach((f, i) => {
      const expected =
        bandResponseDb(bands[0], f, FS) +
        bandResponseDb(bands[1], f, FS) +
        bandResponseDb(bands[2], f, FS);
      expect(sum[i]).toBeCloseTo(expected, 9);
    });
    expect(combinedResponseDb([], freqs, FS).every((v) => v === 0)).toBe(true);
  });

  it('logFrequencies spans the range geometrically', () => {
    const f = logFrequencies(4, 20, 20000);
    expect(Array.from(f).map((v) => Math.round(v))).toEqual([
      20, 200, 2000, 20000,
    ]);
  });
});

describe('Web Audio BiquadFilterNode semantics', () => {
  it('peaking, bandpass and notch use a linear Q (same as the cookbook)', () => {
    for (const type of ['peaking', 'bandpass', 'notch'] as const) {
      const p: FilterParams = { type, frequency: 1200, q: 2.5, gainDb: -5 };
      const wa = toWebAudioParams(p);
      expect(wa.Q).toBe(2.5);
      expect(webAudioCoefficients(wa, FS)).toEqual(rbjCoefficients(p, FS));
    }
  });

  it('lowpass and highpass Q is in dB: Q = 0.7071 linear is -3.01 dB', () => {
    const wa = toWebAudioParams({
      type: 'lowpass',
      frequency: 1000,
      q: Math.SQRT1_2,
      gainDb: 0,
    });
    expect(wa.Q).toBeCloseTo(MINUS_3DB, 9);
    // spec formula with alpha_QdB = sin(w0) / (2 * 10^(Q/20)), literal values from Python
    expectCoeffs(
      webAudioCoefficients(
        { type: 'lowpass', frequency: 5000, Q: 3, gain: 0 },
        44100,
      ),
      [
        0.0987482486988644, 0.1974964973977288, 0.0987482486988644,
        -1.229214814204364, 0.6242078089998214,
      ],
    );
    expectCoeffs(
      webAudioCoefficients(
        { type: 'highpass', frequency: 120, Q: 0, gain: 0 },
        44100,
      ),
      [
        0.9914518597332386, -1.9829037194664771, 0.9914518597332386,
        -1.9827588063005923, 0.9830486326323621,
      ],
    );
  });

  it('shelves ignore Q and use slope S = 1 (equivalent Q = 1/sqrt(2))', () => {
    expect(WEB_AUDIO_SHELF_Q).toBeCloseTo(Math.SQRT1_2, 15);
    const a = webAudioCoefficients(
      { type: 'highshelf', frequency: 8000, Q: 1, gain: -4 },
      44100,
    );
    const b = webAudioCoefficients(
      { type: 'highshelf', frequency: 8000, Q: 12, gain: -4 },
      44100,
    );
    expect(b).toEqual(a);
    expectCoeffs(
      a,
      [
        0.749209407682781, -0.285627917825207, 0.147881908599403,
        -0.631510132136324, 0.242973530593302,
      ],
    );
  });

  it('round-trips through the Web Audio parameter mapping', () => {
    const cases: FilterParams[] = [
      { type: 'lowpass', frequency: 3000, q: 1.8, gainDb: 0 },
      { type: 'highpass', frequency: 40, q: 0.5, gainDb: 0 },
      { type: 'peaking', frequency: 700, q: 3, gainDb: 4 },
      { type: 'lowshelf', frequency: 150, q: WEB_AUDIO_SHELF_Q, gainDb: -3 },
    ];
    for (const p of cases) {
      const back = fromWebAudioParams(toWebAudioParams(p));
      expect(back.type).toBe(p.type);
      expect(back.q).toBeCloseTo(p.q, 12);
      expect(back.frequency).toBe(p.frequency);
    }
  });

  it('a shelf with a Q other than S = 1 is forced to S = 1 for Web Audio', () => {
    const wa = toWebAudioParams({
      type: 'lowshelf',
      frequency: 150,
      q: 3,
      gainDb: 6,
    });
    expect(fromWebAudioParams(wa).q).toBeCloseTo(WEB_AUDIO_SHELF_Q, 12);
  });
});
