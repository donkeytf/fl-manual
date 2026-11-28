/**
 * Parameters of the teaching synth (synth-graph.ts), their defaults and ranges.
 * Out-of-range values are clamped and NaN is ignored (sanitizeSynthParams).
 */

import {
  BASIC_WAVEFORMS,
  LFO_SHAPES,
  NOTE_DIVISIONS,
  type AdsrParams,
  type BasicWaveform,
  type LfoShape,
} from './synth-core';

export type WaveSource = 'basic' | 'table';
export type WavetableId = 'basic-shapes' | 'pulse-width';
export type LfoTarget = 'off' | 'pitch' | 'filter' | 'amp';

export const WAVETABLE_IDS: readonly WavetableId[] = [
  'basic-shapes',
  'pulse-width',
];
export const LFO_TARGETS: readonly LfoTarget[] = [
  'off',
  'pitch',
  'filter',
  'amp',
];

export interface SynthParams {
  /** Plain waveform, or a position in a wavetable. */
  waveSource: WaveSource;
  waveform: BasicWaveform;
  /** How many harmonics of the plain waveform to keep (1 = only the fundamental). */
  harmonics: number;
  wavetable: WavetableId;
  /** 0..1, first to last frame. */
  wavetablePosition: number;
  octave: number;
  semitones: number;
  fineCents: number;
  unisonVoices: number;
  /** Total spread from the lowest to the highest unison copy, cents. */
  unisonDetuneCents: number;
  /** Stereo spread of the unison copies, 0..1. */
  unisonWidth: number;
  cutoffHz: number;
  /** 0..1, see resonanceToQ(). */
  resonance: number;
  /** 0..1 (0..100 %). */
  keytrack: number;
  /** Filter envelope amount, octaves at full envelope level. */
  filterEnvAmountOct: number;
  ampEnv: AdsrParams;
  filterEnv: AdsrParams;
  lfoShape: LfoShape;
  lfoSync: boolean;
  lfoRateHz: number;
  lfoDivision: string;
  bpm: number;
  /** 0..1, scaled per target by lfoDepthAmounts(). */
  lfoDepth: number;
  lfoTarget: LfoTarget;
  polyphony: number;
  /** Synth output level before the engine's limiter and master volume, dB. */
  levelDb: number;
}

export const MAX_HARMONICS_CONTROL = 256;
export const MAX_SYNTH_LEVEL_DB = -6;
/** LFO depth 1 on pitch = ±100 cents (one semitone each way). */
export const LFO_PITCH_MAX_CENTS = 100;
/** LFO depth 1 on the filter = ±4 octaves. */
export const LFO_FILTER_MAX_OCT = 4;

export const DEFAULT_SYNTH_PARAMS: Readonly<SynthParams> = Object.freeze({
  waveSource: 'basic',
  waveform: 'saw',
  harmonics: MAX_HARMONICS_CONTROL,
  wavetable: 'basic-shapes',
  wavetablePosition: 0,
  octave: 0,
  semitones: 0,
  fineCents: 0,
  unisonVoices: 1,
  unisonDetuneCents: 20,
  unisonWidth: 0.8,
  cutoffHz: 20000,
  resonance: 0,
  keytrack: 0,
  filterEnvAmountOct: 0,
  ampEnv: Object.freeze({
    attack: 0.005,
    decay: 0.3,
    sustain: 0.8,
    release: 0.3,
    curve: 'exponential',
  }) as AdsrParams,
  filterEnv: Object.freeze({
    attack: 0.005,
    decay: 0.4,
    sustain: 0,
    release: 0.3,
    curve: 'exponential',
  }) as AdsrParams,
  lfoShape: 'sine',
  lfoSync: false,
  lfoRateHz: 5,
  lfoDivision: '1/8',
  bpm: 140,
  lfoDepth: 0,
  lfoTarget: 'off',
  polyphony: 8,
  levelDb: -12,
});

const num = (
  v: unknown,
  fallback: number,
  lo: number,
  hi: number,
  int = false,
) => {
  if (typeof v !== 'number' || Number.isNaN(v)) return fallback;
  const c = Math.min(hi, Math.max(lo, v));
  return int ? Math.round(c) : c;
};

const oneOf = <T>(v: unknown, list: readonly T[], fallback: T): T =>
  list.includes(v as T) ? (v as T) : fallback;

function sanitizeEnv(
  v: Partial<AdsrParams> | undefined,
  base: AdsrParams,
): AdsrParams {
  const e = v ?? {};
  return {
    attack: num(e.attack, base.attack, 0, 10),
    decay: num(e.decay, base.decay, 0, 10),
    sustain: num(e.sustain, base.sustain, 0, 1),
    release: num(e.release, base.release, 0, 10),
    curve: oneOf(e.curve, ['linear', 'exponential'] as const, base.curve),
  };
}

/** Merges `patch` over `base` (default: the defaults), clamping every value into its range. */
export function sanitizeSynthParams(
  patch: Partial<SynthParams>,
  base: Readonly<SynthParams> = DEFAULT_SYNTH_PARAMS,
): SynthParams {
  const p = patch;
  return {
    waveSource: oneOf(
      p.waveSource,
      ['basic', 'table'] as const,
      base.waveSource,
    ),
    waveform: oneOf(p.waveform, BASIC_WAVEFORMS, base.waveform),
    harmonics: num(p.harmonics, base.harmonics, 1, MAX_HARMONICS_CONTROL, true),
    wavetable: oneOf(p.wavetable, WAVETABLE_IDS, base.wavetable),
    wavetablePosition: num(p.wavetablePosition, base.wavetablePosition, 0, 1),
    octave: num(p.octave, base.octave, -3, 3, true),
    semitones: num(p.semitones, base.semitones, -12, 12, true),
    fineCents: num(p.fineCents, base.fineCents, -100, 100),
    unisonVoices: num(p.unisonVoices, base.unisonVoices, 1, 7, true),
    unisonDetuneCents: num(p.unisonDetuneCents, base.unisonDetuneCents, 0, 100),
    unisonWidth: num(p.unisonWidth, base.unisonWidth, 0, 1),
    cutoffHz: num(p.cutoffHz, base.cutoffHz, 20, 20000),
    resonance: num(p.resonance, base.resonance, 0, 1),
    keytrack: num(p.keytrack, base.keytrack, 0, 1),
    filterEnvAmountOct: num(
      p.filterEnvAmountOct,
      base.filterEnvAmountOct,
      -4,
      6,
    ),
    ampEnv: sanitizeEnv(p.ampEnv, base.ampEnv),
    filterEnv: sanitizeEnv(p.filterEnv, base.filterEnv),
    lfoShape: oneOf(p.lfoShape, LFO_SHAPES, base.lfoShape),
    lfoSync: typeof p.lfoSync === 'boolean' ? p.lfoSync : base.lfoSync,
    lfoRateHz: num(p.lfoRateHz, base.lfoRateHz, 0.05, 20),
    lfoDivision: oneOf(
      p.lfoDivision,
      Object.keys(NOTE_DIVISIONS),
      base.lfoDivision,
    ),
    bpm: num(p.bpm, base.bpm, 40, 240),
    lfoDepth: num(p.lfoDepth, base.lfoDepth, 0, 1),
    lfoTarget: oneOf(p.lfoTarget, LFO_TARGETS, base.lfoTarget),
    polyphony: num(p.polyphony, base.polyphony, 1, 16, true),
    levelDb: num(p.levelDb, base.levelDb, -60, MAX_SYNTH_LEVEL_DB),
  };
}

export interface LfoAmounts {
  /** Peak deviation added to every oscillator's detune, cents. */
  pitchCents: number;
  /** Peak deviation added to every filter's detune, cents. */
  filterCents: number;
  /** Peak tremolo swing of the output gain (the base gain drops by the same amount). */
  amp: number;
}

export function lfoDepthAmounts(target: LfoTarget, depth: number): LfoAmounts {
  return {
    pitchCents: target === 'pitch' ? LFO_PITCH_MAX_CENTS * depth : 0,
    filterCents: target === 'filter' ? LFO_FILTER_MAX_OCT * 1200 * depth : 0,
    amp: target === 'amp' ? depth / 2 : 0,
  };
}
