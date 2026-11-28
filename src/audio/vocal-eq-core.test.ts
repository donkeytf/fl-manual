import { describe, expect, it } from 'vitest';
import {
  biquadResponse,
  logFrequencies,
  magnitudeDb,
  webAudioBiquadCoefficients,
} from './bands-core';
import {
  DEFAULT_VOCAL_EQ,
  type NativeBiquadSettings,
  nativeBiquadCoefficients,
  sanitizeVocalEq,
  vocalEqNodeSettings,
  vocalEqResponseDb,
} from './vocal-eq-core';

const FS = 44100;
const mag = (s: NativeBiquadSettings, f: number, fs = FS) =>
  magnitudeDb(biquadResponse(nativeBiquadCoefficients(s, fs), f, fs));

describe('vocal EQ node settings', () => {
  it('is a high-pass, a presence bell and an air shelf, in that order', () => {
    const s = vocalEqNodeSettings(DEFAULT_VOCAL_EQ);
    expect(s.map((x) => x.type)).toEqual(['highpass', 'peaking', 'highshelf']);
    expect(s[0].frequency).toBe(DEFAULT_VOCAL_EQ.highpassHz);
    expect(s[1].frequency).toBe(DEFAULT_VOCAL_EQ.presenceHz);
    expect(s[1].gain).toBe(DEFAULT_VOCAL_EQ.presenceGainDb);
    expect(s[2].frequency).toBe(DEFAULT_VOCAL_EQ.airHz);
    expect(s[2].gain).toBe(DEFAULT_VOCAL_EQ.airGainDb);
  });

  it('writes the high-pass Q in dB (Web Audio lowpass/highpass semantics)', () => {
    const s = vocalEqNodeSettings({
      ...DEFAULT_VOCAL_EQ,
      highpassQ: Math.SQRT1_2,
    });
    expect(s[0].Q).toBeCloseTo(20 * Math.log10(Math.SQRT1_2), 12); // −3.0103
    expect(s[0].Q).toBeCloseTo(-3.0103, 4);
    // the bell's Q is linear
    const b = vocalEqNodeSettings({ ...DEFAULT_VOCAL_EQ, presenceQ: 1.4 });
    expect(b[1].Q).toBe(1.4);
  });

  it('a Butterworth high-pass (linear Q 1/√2) is −3.01 dB at fc and −12.3 dB an octave below', () => {
    const p = { ...DEFAULT_VOCAL_EQ, highpassHz: 100, highpassQ: Math.SQRT1_2 };
    const [hp] = vocalEqNodeSettings(p);
    expect(mag(hp, 100)).toBeCloseTo(-3.0103, 3);
    expect(mag(hp, 50)).toBeCloseTo(10 * Math.log10(1 / 17), 1);
  });

  it('putting the linear Q straight on the node would resonate (the bug this guards against)', () => {
    const wrong: NativeBiquadSettings = {
      type: 'highpass',
      frequency: 100,
      Q: Math.SQRT1_2,
      gain: 0,
    };
    expect(mag(wrong, 100)).toBeGreaterThan(-2.5);
  });

  it('high-pass coefficients agree with bands-core’s independent Web Audio derivation', () => {
    for (const Q of [-3.0103, 0, 3]) {
      const a = nativeBiquadCoefficients(
        { type: 'highpass', frequency: 180, Q, gain: 0 },
        FS,
      );
      const b = webAudioBiquadCoefficients(
        { type: 'highpass', frequency: 180, Q },
        FS,
      );
      for (const k of ['b0', 'b1', 'b2', 'a1', 'a2'] as const)
        expect(a[k]).toBeCloseTo(b[k], 14);
    }
  });

  it('the presence bell reaches its gain exactly at its centre', () => {
    for (const g of [-6, 3, 9]) {
      const bell: NativeBiquadSettings = {
        type: 'peaking',
        frequency: 3000,
        Q: 1,
        gain: g,
      };
      expect(mag(bell, 3000)).toBeCloseTo(g, 9);
      expect(Math.abs(mag(bell, 100))).toBeLessThan(0.05);
    }
  });

  it('the air shelf is half its gain (dB) at fc and its full gain near Nyquist', () => {
    const shelf: NativeBiquadSettings = {
      type: 'highshelf',
      frequency: 10000,
      Q: 0,
      gain: 6,
    };
    expect(mag(shelf, 10000)).toBeCloseTo(3, 6);
    expect(mag(shelf, 20000)).toBeGreaterThan(5.5);
    expect(Math.abs(mag(shelf, 500))).toBeLessThan(0.1);
  });

  it('bell and shelf at 0 dB are exactly flat', () => {
    for (const f of logFrequencies(200, 20, 20000)) {
      expect(
        mag({ type: 'peaking', frequency: 3000, Q: 2, gain: 0 }, f),
      ).toBeCloseTo(0, 9);
      expect(
        mag({ type: 'highshelf', frequency: 10000, Q: 0, gain: 0 }, f),
      ).toBeCloseTo(0, 9);
    }
  });

  it('the full response is the sum of the three sections in dB', () => {
    const p = {
      ...DEFAULT_VOCAL_EQ,
      presenceGainDb: 4,
      airGainDb: 5,
    };
    const s = vocalEqNodeSettings(p);
    for (const f of [60, 400, 3000, 12000])
      expect(vocalEqResponseDb(p, f, FS)).toBeCloseTo(
        s.reduce((acc, x) => acc + mag(x, f), 0),
        9,
      );
  });
});

describe('sanitizeVocalEq', () => {
  it('clamps every field and keeps the air shelf below 0.45·fs', () => {
    const p = sanitizeVocalEq(
      DEFAULT_VOCAL_EQ,
      {
        highpassHz: 5,
        highpassQ: 99,
        presenceHz: 1e6,
        presenceGainDb: 40,
        presenceQ: 0,
        airHz: 30000,
        airGainDb: -40,
      },
      22050,
    );
    expect(p.highpassHz).toBe(20);
    expect(p.highpassQ).toBe(2);
    expect(p.presenceHz).toBe(8000);
    expect(p.presenceGainDb).toBe(12);
    expect(p.presenceQ).toBe(0.3);
    expect(p.airHz).toBeCloseTo(0.45 * 22050, 9);
    expect(p.airGainDb).toBe(-12);
    expect(sanitizeVocalEq(p, { presenceHz: Number.NaN }, FS).presenceHz).toBe(
      8000,
    );
  });
});
