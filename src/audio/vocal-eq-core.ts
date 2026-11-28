/**
 * Vocal EQ stage maths: a high-pass, a presence bell and an air shelf, played by three
 * native BiquadFilterNodes (`vocal-eq.ts`). Pure: no Web Audio.
 *
 * Web Audio semantics, which differ per filter type:
 * - `highpass`: `Q` is a resonance in **dB** (α = sin ω0 / (2·10^(Q/20))). A Butterworth
 *   section (linear Q = 1/√2) is `Q = 20·log10(1/√2) = −3.0103` on the node. The
 *   conversion is bands-core's `toWebAudioBiquad`, reused here.
 * - `peaking`: `Q` is linear (α = sin ω0 / (2Q)); `gain` is the boost/cut at f0, dB.
 * - `highshelf`: `Q` is not used; the slope is fixed at S = 1. The gain at f0 is half of
 *   `gain` (in dB).
 *
 * `nativeBiquadCoefficients` writes out the Web Audio spec formulas ("Filters
 * characteristics") so the tests can check the magnitude a browser will produce.
 *
 * TODO: unify with `eq-core.ts` (RBJ biquads, being written concurrently by the EQ
 * lesson task) once it is committed. This file only carries the three types it needs.
 */

import {
  type Biquad,
  cascadeResponse,
  magnitudeDb,
  maxCrossoverHz,
  toWebAudioBiquad,
} from './bands-core';

export type NativeBiquadType = 'lowpass' | 'highpass' | 'peaking' | 'highshelf';

/** Values for a native BiquadFilterNode (Web Audio units, see the header). */
export interface NativeBiquadSettings {
  type: NativeBiquadType;
  frequency: number;
  /** dB for lowpass/highpass, linear for peaking, unused for highshelf. */
  Q?: number;
  gain: number;
}

export interface VocalEqParams {
  /** High-pass corner, Hz (20 … 500). Default 100. */
  highpassHz: number;
  /** High-pass resonance as a LINEAR Q (0.5 … 2). Default 1/√2 (Butterworth). */
  highpassQ: number;
  /** Presence bell centre, Hz (1 k … 8 k). Default 3 kHz. */
  presenceHz: number;
  /** Presence bell gain, dB (−12 … 12). Default +3. */
  presenceGainDb: number;
  /** Presence bell Q, linear (0.3 … 5). Default 1. */
  presenceQ: number;
  /** Air shelf corner, Hz (6 k … min(16 k, 0.45·fs)). Default 10 kHz. */
  airHz: number;
  /** Air shelf gain, dB (−12 … 12). Default +3. */
  airGainDb: number;
}

export const DEFAULT_VOCAL_EQ: Readonly<VocalEqParams> = {
  highpassHz: 100,
  highpassQ: Math.SQRT1_2,
  presenceHz: 3000,
  presenceGainDb: 3,
  presenceQ: 1,
  airHz: 10000,
  airGainDb: 3,
};

function clampField(
  v: unknown,
  fallback: number,
  lo: number,
  hi: number,
): number {
  if (typeof v !== 'number' || Number.isNaN(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

/** Copy of `base` with the valid fields of `patch` applied and clamped. */
export function sanitizeVocalEq(
  base: VocalEqParams,
  patch: Partial<VocalEqParams>,
  sampleRate: number,
): VocalEqParams {
  const airMax = Math.min(16000, maxCrossoverHz(sampleRate));
  return {
    highpassHz: clampField(patch.highpassHz, base.highpassHz, 20, 500),
    highpassQ: clampField(patch.highpassQ, base.highpassQ, 0.5, 2),
    presenceHz: clampField(patch.presenceHz, base.presenceHz, 1000, 8000),
    presenceGainDb: clampField(
      patch.presenceGainDb,
      base.presenceGainDb,
      -12,
      12,
    ),
    presenceQ: clampField(patch.presenceQ, base.presenceQ, 0.3, 5),
    airHz: clampField(patch.airHz, Math.min(base.airHz, airMax), 6000, airMax),
    airGainDb: clampField(patch.airGainDb, base.airGainDb, -12, 12),
  };
}

/** The three node settings, in signal order: high-pass, presence bell, air shelf. */
export function vocalEqNodeSettings(
  p: VocalEqParams,
): [NativeBiquadSettings, NativeBiquadSettings, NativeBiquadSettings] {
  const hp = toWebAudioBiquad({
    type: 'highpass',
    frequency: p.highpassHz,
    q: p.highpassQ,
    crossover: 0,
  });
  return [
    { type: 'highpass', frequency: hp.frequency, Q: hp.Q, gain: 0 },
    {
      type: 'peaking',
      frequency: p.presenceHz,
      Q: p.presenceQ,
      gain: p.presenceGainDb,
    },
    { type: 'highshelf', frequency: p.airHz, gain: p.airGainDb },
  ];
}

/** Coefficients a spec-compliant BiquadFilterNode computes from these settings. */
export function nativeBiquadCoefficients(
  s: NativeBiquadSettings,
  sampleRate: number,
): Biquad {
  const w0 = (2 * Math.PI * s.frequency) / sampleRate;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const A = 10 ** (s.gain / 40);
  let b: [number, number, number];
  let a: [number, number, number];
  switch (s.type) {
    case 'lowpass':
    case 'highpass': {
      const alpha = sw / (2 * 10 ** ((s.Q ?? 0) / 20));
      b =
        s.type === 'lowpass'
          ? [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
          : [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2];
      a = [1 + alpha, -2 * cw, 1 - alpha];
      break;
    }
    case 'peaking': {
      const alpha = sw / (2 * (s.Q ?? 1));
      b = [1 + alpha * A, -2 * cw, 1 - alpha * A];
      a = [1 + alpha / A, -2 * cw, 1 - alpha / A];
      break;
    }
    case 'highshelf': {
      // S = 1: α_S = sin ω0 / 2 · √((A + 1/A)(1/S − 1) + 2) = sin ω0 / 2 · √2
      const t = 2 * Math.sqrt(A) * ((sw / 2) * Math.SQRT2);
      b = [
        A * (A + 1 + (A - 1) * cw + t),
        -2 * A * (A - 1 + (A + 1) * cw),
        A * (A + 1 + (A - 1) * cw - t),
      ];
      a = [
        A + 1 - (A - 1) * cw + t,
        2 * (A - 1 - (A + 1) * cw),
        A + 1 - (A - 1) * cw - t,
      ];
      break;
    }
  }
  return {
    b0: b[0] / a[0],
    b1: b[1] / a[0],
    b2: b[2] / a[0],
    a1: a[1] / a[0],
    a2: a[2] / a[0],
  };
}

/** Magnitude of the whole EQ stage at f, dB. */
export function vocalEqResponseDb(
  p: VocalEqParams,
  f: number,
  sampleRate: number,
): number {
  const sections = vocalEqNodeSettings(p).map((s) =>
    nativeBiquadCoefficients(s, sampleRate),
  );
  return magnitudeDb(cascadeResponse(sections, f, sampleRate));
}
