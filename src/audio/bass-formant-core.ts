/**
 * Formant (vowel) filter for "talking" basses. Pure maths, shared by bass.worklet.ts (processor
 * `fl-bass-formant`) and the offline safety render.
 *
 *   input -+-> BP(F1)·g1 -+
 *          +-> BP(F2)·g2 -+-> Σ · mix -+-> · output gain
 *          +-> BP(F3)·g3 -+            |
 *          +---------------- · (1 − mix) +
 *
 * Each band is the RBJ cookbook band-pass with constant 0 dB peak gain (the same formula as Web
 * Audio's "bandpass" BiquadFilterNode), Q = F / bandwidth. Two or three bands (`count`).
 *
 * Formant frequencies: Peterson, G. E. & Barney, H. L. (1952), "Control methods used in a study
 * of the vowels", J. Acoust. Soc. Am. 24(2), 175–184, Table II, average F1/F2/F3 of the 33 adult
 * men. a = /ɑ/ ("hod"), e = /ɛ/ ("head"), i = /i/ ("heed"), o = /ɔ/ ("hawed"), u = /u/
 * ("who'd"). The values match the table exactly as reprinted in Cook (ed.), "Music, Cognition,
 * and Computerized Sound" (MIT Press, 1999), checked against the copy at
 * https://www.cs.princeton.edu/courses/archive/spr99/cs325/formants.html
 * during the independent review of task 14.1. The bandwidths and band gains are
 * NOT from that paper (it gives no bandwidths); they are design choices for a clear vowel on a
 * bass: 80/90/120 Hz and 0/−6/−12 dB.
 *
 * Morph: position 0..4 walks a -> e -> i -> o -> u. Between two vowels the frequencies and
 * bandwidths are interpolated in log frequency (so halfway is the geometric mean, which is how
 * pitch is heard) and the gains linearly in dB. A second position `vowelB` and `morph` 0..1 blend
 * any two vowels directly (u -> a is "wow"). A raised-cosine LFO adds lfoDepth·(1 − cos 2πφ)/2
 * to the morph, so one LFO cycle goes A -> B -> A.
 */

import { Smoother, num } from './bass-util';
import { dbToGain } from './db';
import {
  type BiquadCoefficients,
  biquadResponse,
  rbjCoefficients,
} from './eq-core';

export type Vowel = 'a' | 'e' | 'i' | 'o' | 'u';
export const VOWELS: readonly Vowel[] = ['a', 'e', 'i', 'o', 'u'];

export interface Formant {
  hz: number;
  bandwidthHz: number;
  gainDb: number;
}

const BW = [80, 90, 120] as const;
const GAIN_DB = [0, -6, -12] as const;
const bank = (f1: number, f2: number, f3: number): readonly Formant[] =>
  Object.freeze(
    [f1, f2, f3].map((hz, k) =>
      Object.freeze({ hz, bandwidthHz: BW[k], gainDb: GAIN_DB[k] }),
    ),
  );

/** F1–F3 from Peterson & Barney (1952), adult male averages (see the header). */
export const VOWEL_FORMANTS: Readonly<Record<Vowel, readonly Formant[]>> =
  Object.freeze({
    a: bank(730, 1090, 2440),
    e: bank(530, 1840, 2480),
    i: bank(270, 2290, 3010),
    o: bank(570, 840, 2410),
    u: bank(300, 870, 2240),
  });

export const MAX_VOWEL_POSITION = VOWELS.length - 1;
export const MAX_FORMANT_LFO_HZ = 20;
/** Coefficients are recomputed every this many samples. */
export const FORMANT_CONTROL_BLOCK = 16;

export interface FormantParams {
  /** Position on a-e-i-o-u, 0..4 (continuous). */
  vowel: number;
  /** Second position, 0..4. */
  vowelB: number;
  /** Static blend from `vowel` (0) to `vowelB` (1). */
  morph: number;
  /** LFO rate on the morph, Hz (0..20). */
  lfoRateHz: number;
  /** LFO depth, 0..1 of the morph range. */
  lfoDepth: number;
  /** Number of band-pass resonators: 2 (F1, F2) or 3. */
  count: 2 | 3;
  /** Wet/dry, 0..1. */
  mix: number;
  /** Output gain, dB (−24..+24): the narrow bands remove energy, this puts the level back. */
  outputDb: number;
}

export const DEFAULT_FORMANT_PARAMS: Readonly<FormantParams> = Object.freeze({
  vowel: 0,
  vowelB: 4,
  morph: 0,
  lfoRateHz: 0,
  lfoDepth: 0,
  count: 3,
  mix: 1,
  outputDb: 0,
});

export function sanitizeFormantParams(
  p: Partial<FormantParams>,
): FormantParams {
  const d = DEFAULT_FORMANT_PARAMS;
  return {
    vowel: num(p.vowel, 0, MAX_VOWEL_POSITION, d.vowel),
    vowelB: num(p.vowelB, 0, MAX_VOWEL_POSITION, d.vowelB),
    morph: num(p.morph, 0, 1, d.morph),
    lfoRateHz: num(p.lfoRateHz, 0, MAX_FORMANT_LFO_HZ, d.lfoRateHz),
    lfoDepth: num(p.lfoDepth, 0, 1, d.lfoDepth),
    count: p.count === 2 || p.count === 3 ? p.count : d.count,
    mix: num(p.mix, 0, 1, d.mix),
    outputDb: num(p.outputDb, -24, 24, d.outputDb),
  };
}

export function vowelPosition(v: Vowel): number {
  return VOWELS.indexOf(v);
}

/** Interpolates two formant sets: log frequency and bandwidth, linear dB gain. */
export function interpolateFormants(
  a: readonly Formant[],
  b: readonly Formant[],
  t: number,
): Formant[] {
  const u = Math.min(1, Math.max(0, t));
  return a.map((fa, k) => {
    const fb = b[k];
    return {
      hz: logLerp(fa.hz, fb.hz, u),
      bandwidthHz: logLerp(fa.bandwidthHz, fb.bandwidthHz, u),
      gainDb: fa.gainDb + u * (fb.gainDb - fa.gainDb),
    };
  });
}

/** Formants at a position 0..4 on a-e-i-o-u. */
export function vowelAt(position: number): Formant[] {
  const p = Math.min(MAX_VOWEL_POSITION, Math.max(0, position));
  const i = Math.min(MAX_VOWEL_POSITION - 1, Math.floor(p));
  return interpolateFormants(
    VOWEL_FORMANTS[VOWELS[i]],
    VOWEL_FORMANTS[VOWELS[i + 1]],
    p - i,
  );
}

/** Morph 0..1 at LFO phase `cycles`: morph + depth·(1 − cos 2πφ)/2, clamped. */
export function morphAtPhase(p: FormantParams, cycles: number): number {
  return morphValue(p.morph, p.lfoDepth, cycles);
}

/** morph + depth·(1 − cos 2πφ)/2, clamped to 0..1 (scalar form, no allocation). */
export function morphValue(
  morph: number,
  depth: number,
  cycles: number,
): number {
  const lfo = (1 - Math.cos(2 * Math.PI * cycles)) / 2;
  return Math.min(1, Math.max(0, morph + depth * lfo));
}

/** Morph 0..1 at time t (s), the LFO starting at phase 0 at t = 0. */
export function morphAt(p: FormantParams, t: number): number {
  return morphAtPhase(p, p.lfoRateHz * t);
}

/** The active formants at time t. */
export function formantsAt(p: FormantParams, t: number): Formant[] {
  return interpolateFormants(
    vowelAt(p.vowel),
    vowelAt(p.vowelB),
    morphAt(p, t),
  ).slice(0, p.count);
}

export function formantCoefficients(
  f: Formant,
  sampleRate: number,
): BiquadCoefficients {
  return rbjCoefficients(
    { type: 'bandpass', frequency: f.hz, q: f.hz / f.bandwidthHz, gainDb: 0 },
    sampleRate,
  );
}

/**
 * Band k of the vowel at `position` (same values as vowelAt(position)[k]), written into `out`.
 * No allocation: the worklet calls it every FORMANT_CONTROL_BLOCK samples.
 */
export function formantBandAt(
  position: number,
  k: number,
  out: Formant,
): Formant {
  const p = Math.min(MAX_VOWEL_POSITION, Math.max(0, position));
  const i = Math.min(MAX_VOWEL_POSITION - 1, Math.floor(p));
  const u = p - i;
  const a = VOWEL_FORMANTS[VOWELS[i]][k];
  const b = VOWEL_FORMANTS[VOWELS[i + 1]][k];
  out.hz = logLerp(a.hz, b.hz, u);
  out.bandwidthHz = logLerp(a.bandwidthHz, b.bandwidthHz, u);
  out.gainDb = a.gainDb + u * (b.gainDb - a.gainDb);
  return out;
}

function logLerp(x: number, y: number, u: number): number {
  return u === 0
    ? x
    : u === 1
      ? y
      : Math.exp(Math.log(x) + u * (Math.log(y) - Math.log(x)));
}

/**
 * The cookbook band-pass (constant 0 dB peak gain) written into `out`, no allocation. Identical
 * to eq-core's rbjCoefficients for type 'bandpass' (bass-formant-core.test.ts checks this).
 */
export function bandpassInto(
  out: BiquadCoefficients,
  hz: number,
  q: number,
  sampleRate: number,
): BiquadCoefficients {
  const w0 = (2 * Math.PI * hz) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  out.b0 = alpha / a0;
  out.b1 = 0;
  out.b2 = -alpha / a0;
  out.a1 = (-2 * cos) / a0;
  out.a2 = (1 - alpha) / a0;
  return out;
}

/** Complex response of the parallel bank (bands only, no dry mix, no output gain). */
export function formantBankResponse(
  formants: readonly Formant[],
  frequency: number,
  sampleRate: number,
): { magnitude: number; phase: number } {
  let re = 0;
  let im = 0;
  for (const f of formants) {
    const r = biquadResponse(
      formantCoefficients(f, sampleRate),
      frequency,
      sampleRate,
    );
    const g = dbToGain(f.gainDb);
    re += g * r.magnitude * Math.cos(r.phase);
    im += g * r.magnitude * Math.sin(r.phase);
  }
  return { magnitude: Math.hypot(re, im), phase: Math.atan2(im, re) };
}

interface Band {
  c: BiquadCoefficients;
  g: number;
}

export interface FormantFilterOptions {
  sampleRate: number;
  params?: Partial<FormantParams>;
}

export class FormantFilter {
  readonly sampleRate: number;
  readonly latencySamples = 0;
  private p: FormantParams;
  /** Preallocated bands (updated in place). */
  private readonly bands: Band[] = [0, 1, 2].map(() => ({
    c: { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 },
    g: 0,
  }));
  private nBands = 0;
  private readonly fa: Formant = { hz: 0, bandwidthHz: 0, gainDb: 0 };
  private readonly fb: Formant = { hz: 0, bandwidthHz: 0, gainDb: 0 };
  /** Per channel, per band: [s1, s2] (transposed direct form II). */
  private state: Float64Array[] = [];
  private phase = 0;
  private sinceUpdate = FORMANT_CONTROL_BLOCK;
  private readonly sVowel: Smoother;
  private readonly sVowelB: Smoother;
  private readonly sMorph: Smoother;
  private readonly sMix: Smoother;
  private readonly sOut: Smoother;

  constructor(o: FormantFilterOptions) {
    this.sampleRate = o.sampleRate;
    this.p = sanitizeFormantParams({ ...DEFAULT_FORMANT_PARAMS, ...o.params });
    const fs = o.sampleRate;
    this.sVowel = new Smoother(this.p.vowel, fs);
    this.sVowelB = new Smoother(this.p.vowelB, fs);
    this.sMorph = new Smoother(this.p.morph, fs);
    this.sMix = new Smoother(this.p.mix, fs);
    this.sOut = new Smoother(dbToGain(this.p.outputDb), fs);
  }

  get params(): Readonly<FormantParams> {
    return this.p;
  }

  setParams(patch: Partial<FormantParams>): void {
    this.p = sanitizeFormantParams({ ...this.p, ...patch });
    this.sVowel.set(this.p.vowel);
    this.sVowelB.set(this.p.vowelB);
    this.sMorph.set(this.p.morph);
    this.sMix.set(this.p.mix);
    this.sOut.set(dbToGain(this.p.outputDb));
  }

  private updateBands(): void {
    const p = this.p;
    const m = morphValue(this.sMorph.current, p.lfoDepth, this.phase);
    this.nBands = p.count;
    for (let k = 0; k < p.count; k++) {
      const a = formantBandAt(this.sVowel.current, k, this.fa);
      const b = formantBandAt(this.sVowelB.current, k, this.fb);
      const hz = logLerp(a.hz, b.hz, m);
      const bw = logLerp(a.bandwidthHz, b.bandwidthHz, m);
      const band = this.bands[k];
      bandpassInto(band.c, hz, hz / bw, this.sampleRate);
      band.g = dbToGain(a.gainDb + m * (b.gainDb - a.gainDb));
    }
  }

  private channelState(c: number): Float64Array {
    while (this.state.length <= c) this.state.push(new Float64Array(6));
    return this.state[c];
  }

  /** Processes `n` samples. Missing input channels count as silence. */
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
  ): void {
    const channels = output.length;
    for (let c = 0; c < channels; c++) this.channelState(c);
    const dPhase = this.p.lfoRateHz / this.sampleRate;
    for (let i = 0; i < n; i++) {
      this.sVowel.next();
      this.sVowelB.next();
      this.sMorph.next();
      const mix = this.sMix.next();
      const og = this.sOut.next();
      if (this.sinceUpdate >= FORMANT_CONTROL_BLOCK) {
        this.updateBands();
        this.sinceUpdate = 0;
      }
      this.sinceUpdate++;
      this.phase += dPhase;
      if (this.phase >= 1) this.phase -= Math.floor(this.phase);
      for (let c = 0; c < channels; c++) {
        const inp = input[c] ?? input[0];
        const raw = inp ? inp[i] : 0;
        const x = Number.isFinite(raw) ? raw : 0;
        const s = this.state[c];
        let wet = 0;
        for (let k = 0; k < this.nBands; k++) {
          const { c: q, g } = this.bands[k];
          const j = 2 * k;
          const y = q.b0 * x + s[j];
          s[j] = q.b1 * x - q.a1 * y + s[j + 1];
          s[j + 1] = q.b2 * x - q.a2 * y;
          wet += g * y;
        }
        output[c][i] = og * (mix * wet + (1 - mix) * x);
      }
    }
  }
}
