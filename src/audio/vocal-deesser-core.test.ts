import { describe, expect, it } from 'vitest';
import { logFrequencies, magnitudeDb, summedResponse } from './bands-core';
import { gainComputerDb } from './compressor-core';
import {
  DEFAULT_DEESSER,
  type DeEsserParams,
  clampDeesserBand,
  deesserCompressorParams,
  deesserCrossovers,
  deesserDetectorStages,
  detectorResponse,
  predictedGainReductionDb,
  processDeEsser,
} from './vocal-deesser-core';

const FS = 44100;

/**
 * Selectivity requirement (the "X" of the task): at the default settings, a 7 kHz burst
 * must get at least this much more gain reduction than a 300 Hz tone of the same level.
 */
const SELECTIVITY_MIN_DB = 6;

function tone(
  freq: number,
  amplitude: number,
  seconds: number,
  fadeSeconds = 0.005,
  fs = FS,
): Float64Array {
  const n = Math.round(seconds * fs);
  const fade = Math.round(fadeSeconds * fs);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let env = 1;
    if (fade > 0 && i < fade) env = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    if (fade > 0 && i >= n - fade)
      env = 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / fade);
    out[i] = amplitude * env * Math.sin((2 * Math.PI * freq * i) / fs);
  }
  return out;
}

/** Silence, then a burst, then silence. */
function burst(freq: number, amplitude: number): Float64Array {
  const pad = Math.round(0.05 * FS);
  const b = tone(freq, amplitude, 0.2);
  const out = new Float64Array(pad + b.length + pad);
  out.set(b, pad);
  return out;
}

const maxGr = (gr: Float64Array) => gr.reduce((m, v) => Math.max(m, -v), 0);
const meanTail = (a: Float64Array, seconds: number) => {
  const n = Math.round(seconds * FS);
  let s = 0;
  for (let i = a.length - n; i < a.length; i++) s += a[i];
  return s / n;
};
const rms = (a: ArrayLike<number>, from = 0, to = a.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / (to - from));
};
/** |DFT| of a (decayed) impulse response at frequency f. */
function dftMag(h: ArrayLike<number>, f: number, fs = FS): number {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * f) / fs;
  for (let i = 0; i < h.length; i++) {
    re += h[i] * Math.cos(w * i);
    im -= h[i] * Math.sin(w * i);
  }
  return Math.hypot(re, im);
}

describe('de-esser band detection', () => {
  it('the detector is HP4 at the band’s low edge and LP4 at its high edge (Butterworth pairs)', () => {
    const st = deesserDetectorStages(DEFAULT_DEESSER);
    expect(st.map((s) => [s.type, s.frequency])).toEqual([
      ['highpass', DEFAULT_DEESSER.bandLowHz],
      ['highpass', DEFAULT_DEESSER.bandLowHz],
      ['lowpass', DEFAULT_DEESSER.bandHighHz],
      ['lowpass', DEFAULT_DEESSER.bandHighHz],
    ]);
    for (const s of st) expect(s.q).toBeCloseTo(Math.SQRT1_2, 15);
    expect(DEFAULT_DEESSER.bandLowHz).toBe(5000);
    expect(DEFAULT_DEESSER.bandHighHz).toBe(9000);
  });

  it('the detector passes 7 kHz and rejects 300 Hz by more than 80 dB', () => {
    const at7k = magnitudeDb(detectorResponse(DEFAULT_DEESSER, 7000, FS));
    const at300 = magnitudeDb(detectorResponse(DEFAULT_DEESSER, 300, FS));
    // in band, above the −6.02 dB that each LR4 edge sits at (measured: −3.9 dB at 44.1 kHz)
    expect(at7k).toBeGreaterThan(-6.02);
    for (const edge of [DEFAULT_DEESSER.bandLowHz, DEFAULT_DEESSER.bandHighHz])
      expect(
        magnitudeDb(detectorResponse(DEFAULT_DEESSER, edge, FS)),
      ).toBeLessThan(-6);
    expect(at7k - at300).toBeGreaterThan(80);
  });

  it(`predicted GR: a 7 kHz tone gets ≥ ${SELECTIVITY_MIN_DB} dB more than a 300 Hz tone of equal level`, () => {
    const gr7 = predictedGainReductionDb(DEFAULT_DEESSER, 7000, 0.25, FS);
    const gr300 = predictedGainReductionDb(DEFAULT_DEESSER, 300, 0.25, FS);
    expect(gr300).toBe(0);
    expect(gr7).toBeLessThan(0);
    expect(gr300 - gr7).toBeGreaterThanOrEqual(SELECTIVITY_MIN_DB);
  });

  it(`processed: a 7 kHz burst gets ≥ ${SELECTIVITY_MIN_DB} dB more GR than a 300 Hz burst of equal level (peak and RMS detection)`, () => {
    for (const detection of ['rms', 'peak'] as const) {
      const p: DeEsserParams = { ...DEFAULT_DEESSER, detection };
      const r7 = processDeEsser(burst(7000, 0.25), FS, p);
      const r300 = processDeEsser(burst(300, 0.25), FS, p);
      expect(maxGr(r300.grDb)).toBeLessThan(0.01);
      expect(maxGr(r7.grDb) - maxGr(r300.grDb)).toBeGreaterThanOrEqual(
        SELECTIVITY_MIN_DB,
      );
    }
  });

  it('the 300 Hz tone passes at its level; the 7 kHz tone comes out quieter', () => {
    const x300 = tone(300, 0.25, 0.4);
    const y300 = processDeEsser(x300, FS, DEFAULT_DEESSER).output;
    const mid = [Math.round(0.1 * FS), Math.round(0.35 * FS)] as const;
    expect(20 * Math.log10(rms(y300, ...mid) / rms(x300, ...mid))).toBeCloseTo(
      0,
      2,
    );
    const x7 = tone(7000, 0.25, 0.4);
    const y7 = processDeEsser(x7, FS, DEFAULT_DEESSER).output;
    expect(20 * Math.log10(rms(y7, ...mid) / rms(x7, ...mid))).toBeLessThan(-3);
  });

  it('only the band above the split is turned down: output = low + g·high, matching the crossover maths', () => {
    const p = DEFAULT_DEESSER;
    const x = tone(7000, 0.25, 0.4, 0);
    const r = processDeEsser(x, FS, p);
    const gr = meanTail(r.grDb, 0.1);
    const g = 10 ** (gr / 20);
    const lo = summedResponse(deesserCrossovers(p), 7000, FS, [1, 0]);
    const hi = summedResponse(deesserCrossovers(p), 7000, FS, [0, 1]);
    const expected = Math.hypot(lo.re + g * hi.re, lo.im + g * hi.im);
    const n = Math.round(0.1 * FS);
    const measured = rms(r.output, x.length - n) / rms(x, x.length - n);
    expect(20 * Math.log10(measured)).toBeCloseTo(20 * Math.log10(expected), 1);
  });
});

describe('de-esser threshold behaviour', () => {
  it('no gain reduction at all while the detector level stays below threshold − knee/2', () => {
    const p: DeEsserParams = {
      ...DEFAULT_DEESSER,
      thresholdDb: -10,
      kneeDb: 4,
    };
    // 7 kHz at −20 dBFS peak: detector level ≈ −20 − 3 − ~2 dB, well below −12 dB
    const r = processDeEsser(tone(7000, 0.1, 0.4), FS, p);
    expect(maxGr(r.grDb)).toBe(0);
    expect(predictedGainReductionDb(p, 7000, 0.1, FS)).toBe(0);
  });

  it('steady-state GR follows the static curve at the detector level (RMS, within 0.1 dB)', () => {
    let previous = 0;
    for (const thresholdDb of [-20, -26, -32, -38]) {
      const p: DeEsserParams = { ...DEFAULT_DEESSER, thresholdDb };
      const r = processDeEsser(tone(7000, 0.25, 0.5, 0), FS, p);
      const measured = meanTail(r.grDb, 0.1);
      const predicted = predictedGainReductionDb(p, 7000, 0.25, FS);
      expect(measured).toBeCloseTo(predicted, 1);
      expect(Math.abs(measured - predicted)).toBeLessThan(0.1);
      expect(measured).toBeLessThan(previous); // lower threshold, more reduction
      previous = measured;
    }
  });

  it('predicted GR is the gain computer at amplitude·|H_det(f)|, −3.01 dB for RMS', () => {
    const p = DEFAULT_DEESSER;
    const hDb = magnitudeDb(detectorResponse(p, 7000, FS));
    const xG = 20 * Math.log10(0.25) + hDb + 10 * Math.log10(0.5);
    expect(predictedGainReductionDb(p, 7000, 0.25, FS)).toBeCloseTo(
      gainComputerDb(xG, p.thresholdDb, p.ratio, p.kneeDb) - xG,
      12,
    );
    const pk = { ...p, detection: 'peak' as const };
    const xP = 20 * Math.log10(0.25) + hDb;
    expect(predictedGainReductionDb(pk, 7000, 0.25, FS)).toBeCloseTo(
      gainComputerDb(xP, p.thresholdDb, p.ratio, p.kneeDb) - xP,
      12,
    );
  });

  it('ratio 1 never reduces anything', () => {
    const r = processDeEsser(tone(7000, 0.9, 0.3), FS, {
      ...DEFAULT_DEESSER,
      ratio: 1,
    });
    expect(maxGr(r.grDb)).toBe(0);
  });
});

describe('de-esser transparency without gain reduction', () => {
  const freqs = logFrequencies(400, 20, 20000);

  for (const [label, p, amp] of [
    ['ratio 1, full-scale impulse', { ...DEFAULT_DEESSER, ratio: 1 }, 1],
    ['default settings, quiet impulse', DEFAULT_DEESSER, 1e-3],
    [
      'band 3–6 kHz, ratio 1',
      { ...DEFAULT_DEESSER, bandLowHz: 3000, bandHighHz: 6000, ratio: 1 },
      1,
    ],
  ] as const) {
    it(`recombined output is flat within ±0.1 dB (${label})`, () => {
      const n = 16384;
      const x = new Float64Array(n);
      x[0] = amp;
      const r = processDeEsser(x, FS, p);
      expect(maxGr(r.grDb)).toBe(0);
      let worst = 0;
      for (const f of freqs)
        worst = Math.max(
          worst,
          Math.abs(20 * Math.log10(dftMag(r.output, f) / amp)),
        );
      expect(worst).toBeLessThan(0.1);
    });
  }

  it('the split it inherits from the band splitter sums to |H| = 1 (analytic)', () => {
    for (const lowHz of [2000, 5000, 8000])
      for (const f of freqs)
        expect(
          Math.abs(
            magnitudeDb(
              summedResponse(
                deesserCrossovers({ ...DEFAULT_DEESSER, bandLowHz: lowHz }),
                f,
                FS,
              ),
            ),
          ),
        ).toBeLessThan(1e-9);
  });
});

describe('de-esser parameters', () => {
  it('the split crossover is the low edge of the detection band', () => {
    expect(deesserCrossovers({ ...DEFAULT_DEESSER, bandLowHz: 6000 })).toEqual([
      6000,
    ]);
  });

  it('clampDeesserBand keeps 2 kHz ≤ low, high ≥ low·2^(1/3), high ≤ min(16 kHz, 0.45·fs)', () => {
    expect(clampDeesserBand(100, 9000, FS)).toEqual({
      lowHz: 2000,
      highHz: 9000,
    });
    const b = clampDeesserBand(8000, 8100, FS);
    expect(b.lowHz).toBe(8000);
    expect(b.highHz).toBeCloseTo(8000 * 2 ** (1 / 3), 9);
    expect(clampDeesserBand(5000, 40000, FS).highHz).toBe(16000);
    expect(clampDeesserBand(5000, 40000, 22050).highHz).toBeCloseTo(
      0.45 * 22050,
      9,
    );
    // low edge leaves room for the high edge
    const top = clampDeesserBand(30000, 30000, FS);
    expect(top.highHz).toBe(16000);
    expect(top.lowHz).toBeCloseTo(16000 / 2 ** (1 / 3), 9);
    expect(clampDeesserBand(Number.NaN, Number.NaN, FS)).toEqual({
      lowHz: DEFAULT_DEESSER.bandLowHz,
      highHz: DEFAULT_DEESSER.bandHighHz,
    });
  });

  it('compressor parameters: sidechain on, no makeup, no lookahead fields', () => {
    const c = deesserCompressorParams(DEFAULT_DEESSER);
    expect(c.sidechain).toBe(true);
    expect(c.makeupDb).toBe(0);
    expect(c.thresholdDb).toBe(DEFAULT_DEESSER.thresholdDb);
    expect(c.ratio).toBe(DEFAULT_DEESSER.ratio);
    expect(c.detection).toBe(DEFAULT_DEESSER.detection);
    expect('lookaheadMs' in c).toBe(false);
  });
});
