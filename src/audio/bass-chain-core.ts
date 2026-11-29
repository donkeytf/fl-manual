/**
 * The bass sound-design chain as data: stage order, worklet processor names, the parameter set
 * of the whole chain and its sanitiser, the final low-pass's coefficients and the chain latency.
 * Pure: shared by bass-graph.ts (nodes), bass.worklet.ts (processor names) and bass-render.ts
 * (offline safety render).
 *
 *   FM operator pair -> distortion -> formant -> comb -> low-pass -> level -> (engine processor slot)
 *
 * Every stage has a bypass. For the FM source, bypass means index 0 and no feedback: the bare
 * carrier sine. For the others it is a wet/dry crossfade in the graph.
 */

import {
  type CombParams,
  DEFAULT_COMB_PARAMS,
  sanitizeCombParams,
} from './bass-comb-core';
import {
  DEFAULT_DISTORTION_PARAMS,
  type DistortionParams,
  sanitizeDistortionParams,
} from './bass-distortion-core';
import {
  DEFAULT_FM_PARAMS,
  type FmParams,
  mergeFmParams,
  sanitizeFmParams,
} from './bass-fm-core';
import {
  DEFAULT_FORMANT_PARAMS,
  type FormantParams,
  sanitizeFormantParams,
} from './bass-formant-core';
import {
  type OversampleFactor,
  decimationLatency,
  oversamplingLatency,
} from './bass-oversample';
import { num } from './bass-util';
import { type BiquadCoefficients, rbjCoefficients } from './eq-core';
import { clampCutoff, resonanceToQ } from './synth-core';

export type BassStageId = 'fm' | 'distortion' | 'formant' | 'comb' | 'filter';
export const BASS_STAGE_ORDER: readonly BassStageId[] = [
  'fm',
  'distortion',
  'formant',
  'comb',
  'filter',
];

/** AudioWorklet processor names (all registered by bass.worklet.ts). */
export const BASS_PROCESSOR_NAMES = Object.freeze({
  fm: 'fl-bass-fm',
  distortion: 'fl-bass-distortion',
  formant: 'fl-bass-formant',
  comb: 'fl-bass-comb',
} as const);
export type BassWorkletStageId = keyof typeof BASS_PROCESSOR_NAMES;

/** Port messages to the bass worklets. */
export type BassWorkletMessage =
  | { type: 'params'; params: Record<string, unknown> }
  | { type: 'noteOn'; hz: number }
  | { type: 'noteOff' }
  | { type: 'dispose' };

export interface BassFilterParams {
  /** Low-pass cutoff, Hz (20..20000). */
  cutoffHz: number;
  /** 0..1, mapped by synth-core's resonanceToQ (Butterworth to Q 12). */
  resonance: number;
}

export const DEFAULT_BASS_FILTER: Readonly<BassFilterParams> = Object.freeze({
  cutoffHz: 2000,
  resonance: 0.2,
});

export function sanitizeBassFilter(
  p: Partial<BassFilterParams>,
): BassFilterParams {
  const d = DEFAULT_BASS_FILTER;
  return {
    cutoffHz: num(p.cutoffHz, 20, 20000, d.cutoffHz),
    resonance: num(p.resonance, 0, 1, d.resonance),
  };
}

/**
 * Coefficients of the native lowpass BiquadFilterNode for these settings (the node gets the Q in
 * dB, which is the same filter as the cookbook low-pass with this linear Q).
 */
export function bassFilterCoefficients(
  p: BassFilterParams,
  sampleRate: number,
): BiquadCoefficients {
  return rbjCoefficients(
    {
      type: 'lowpass',
      frequency: clampCutoff(p.cutoffHz, sampleRate),
      q: resonanceToQ(p.resonance),
      gainDb: 0,
    },
    sampleRate,
  );
}

export type BassBypass = Record<BassStageId, boolean>;

export interface BassChainParams {
  fm: FmParams;
  distortion: DistortionParams;
  formant: FormantParams;
  comb: CombParams;
  filter: BassFilterParams;
  bypass: BassBypass;
  /** Chain output level, dB (−40..0). */
  levelDb: number;
  /** Oversampling of the FM pair and the distortion (fixed per chain: it sets the latency). */
  oversample: OversampleFactor;
}

export interface BassChainPatch {
  fm?: Partial<FmParams>;
  distortion?: Partial<DistortionParams>;
  formant?: Partial<FormantParams>;
  comb?: Partial<CombParams>;
  filter?: Partial<BassFilterParams>;
  bypass?: Partial<BassBypass>;
  levelDb?: number;
}

export const MIN_BASS_LEVEL_DB = -40;

const ALL_BYPASSED: BassBypass = Object.freeze({
  fm: true,
  distortion: true,
  formant: true,
  comb: true,
  filter: true,
});

export const DEFAULT_BASS_CHAIN: Readonly<BassChainParams> = Object.freeze({
  fm: { ...DEFAULT_FM_PARAMS, bypass: true },
  distortion: { ...DEFAULT_DISTORTION_PARAMS },
  formant: { ...DEFAULT_FORMANT_PARAMS },
  comb: { ...DEFAULT_COMB_PARAMS },
  filter: { ...DEFAULT_BASS_FILTER },
  bypass: { ...ALL_BYPASSED },
  levelDb: 0,
  oversample: 4,
});

function sanitizeBypass(b: Partial<BassBypass> | undefined): BassBypass {
  const out = { ...ALL_BYPASSED };
  for (const id of BASS_STAGE_ORDER)
    if (typeof b?.[id] === 'boolean') out[id] = b[id] as boolean;
  return out;
}

/** Full, valid chain settings. `bypass.fm` is the source of truth for `fm.bypass`. */
export function sanitizeBassChain(
  p: Partial<BassChainParams>,
): BassChainParams {
  const d = DEFAULT_BASS_CHAIN;
  const bypass = sanitizeBypass(p.bypass ?? d.bypass);
  return {
    fm: sanitizeFmParams({ ...d.fm, ...p.fm, bypass: bypass.fm }),
    distortion: sanitizeDistortionParams({ ...d.distortion, ...p.distortion }),
    formant: sanitizeFormantParams({ ...d.formant, ...p.formant }),
    comb: sanitizeCombParams({ ...d.comb, ...p.comb }),
    filter: sanitizeBassFilter({ ...d.filter, ...p.filter }),
    bypass,
    levelDb: num(p.levelDb, MIN_BASS_LEVEL_DB, 0, d.levelDb),
    oversample:
      p.oversample === 1 || p.oversample === 2 || p.oversample === 4
        ? p.oversample
        : d.oversample,
  };
}

/** Applies a patch (each block merged field by field) and sanitises. */
export function mergeBassChain(
  base: BassChainParams,
  patch: BassChainPatch,
): BassChainParams {
  const bypass = { ...base.bypass, ...patch.bypass };
  return sanitizeBassChain({
    ...base,
    fm: mergeFmParams(base.fm, { ...patch.fm, bypass: bypass.fm }),
    distortion: { ...base.distortion, ...patch.distortion },
    formant: { ...base.formant, ...patch.formant },
    comb: { ...base.comb, ...patch.comb },
    filter: { ...base.filter, ...patch.filter },
    bypass,
    levelDb: patch.levelDb ?? base.levelDb,
  });
}

/**
 * Chain latency, base-rate samples: the FM decimator plus the distortion's oversampling round
 * trip. It does not depend on the bypass state (the distortion's dry path is delayed to match).
 */
export function bassChainLatencySamples(oversample: OversampleFactor): number {
  return decimationLatency(oversample) + oversamplingLatency(oversample);
}
