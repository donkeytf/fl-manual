/**
 * Maths for the vocal chain's parallel sends (reverb and tempo-synced delay, each
 * ducked by the dry vocal). Pure: no Web Audio. `vocal-sends.ts` builds the graph.
 *
 * - **Tempo sync:** a beat (quarter note) is 60/bpm seconds. A note value of 1/n is
 *   4/n beats; dotted is ×1.5, triplet ×2/3. Song B (the vocals) is 150 bpm, so a beat is
 *   0.4 s and a dotted eighth is 0.4 · 0.5 · 1.5 = 0.3 s.
 * - **Feedback** is clamped below 1, so the repeats always die away.
 * - **Reverb IR:** convolution-core's `rt60TailIr` (exponentially decaying Gaussian noise),
 *   one seed per channel so left and right are decorrelated (a wide tail), each channel
 *   normalised to energy 1 (noise-like input keeps its level).
 * - **Ducking:** the teaching compressor on each return, keyed from the dry vocal through
 *   its sidechain input. While the singer sings, the reverb/delay dip; in the gaps, the
 *   tails come back up. Turning ducking off sets ratio 1 (exact unity in compressor-core)
 *   and keeps the key connected, so the compressor never falls back to detecting the wet
 *   signal itself.
 */

import type { CompressorParams } from './compressor-core';
import { normalizeEnergy, rt60TailIr } from './convolution-core';

export type NoteDivision = '1/1' | '1/2' | '1/4' | '1/8' | '1/16' | '1/32';
export type NoteModifier = 'straight' | 'dotted' | 'triplet';

export interface NoteValue {
  division: NoteDivision;
  modifier: NoteModifier;
}

export const NOTE_DIVISIONS: readonly NoteDivision[] = [
  '1/1',
  '1/2',
  '1/4',
  '1/8',
  '1/16',
  '1/32',
];
export const NOTE_MODIFIERS: readonly NoteModifier[] = [
  'straight',
  'dotted',
  'triplet',
];

/** Song B (all vocal stems) tempo. */
export const SONG_B_BPM = 150;
/** The DelayNode is created with this maximum delay time. */
export const MAX_DELAY_SECONDS = 4;
export const MAX_FEEDBACK = 0.9;

export const DEFAULT_DELAY_NOTE: Readonly<NoteValue> = {
  division: '1/8',
  modifier: 'dotted',
};

const MODIFIER_FACTOR: Record<NoteModifier, number> = {
  straight: 1,
  dotted: 1.5,
  triplet: 2 / 3,
};

/** One beat (a quarter note), seconds. */
export function beatSeconds(bpm: number): number {
  if (!(bpm > 0) || !Number.isFinite(bpm))
    throw new RangeError(`Tempo must be a positive number of bpm; got ${bpm}.`);
  return 60 / bpm;
}

/** Length of a note value at a tempo, seconds. */
export function noteSeconds(
  bpm: number,
  division: NoteDivision,
  modifier: NoteModifier = 'straight',
): number {
  const denominator = Number(division.split('/')[1]);
  return beatSeconds(bpm) * (4 / denominator) * MODIFIER_FACTOR[modifier];
}

/** Delay time for a note value, clamped to (0, MAX_DELAY_SECONDS]. */
export function delaySecondsFor(bpm: number, note: NoteValue): number {
  return Math.min(
    MAX_DELAY_SECONDS,
    noteSeconds(bpm, note.division, note.modifier),
  );
}

/** Feedback gain clamped to 0 … MAX_FEEDBACK (NaN gives 0). */
export function clampFeedback(fb: number): number {
  if (Number.isNaN(fb)) return 0;
  return Math.min(MAX_FEEDBACK, Math.max(0, fb));
}

export interface ReverbIrOptions {
  sampleRate: number;
  rt60Seconds: number;
  preDelaySeconds?: number;
  /** 0 … 0.99, a darker tail the higher it is. */
  damping?: number;
}

export const DEFAULT_REVERB_IR: Readonly<Omit<ReverbIrOptions, 'sampleRate'>> =
  {
    rt60Seconds: 1.6,
    preDelaySeconds: 0.03,
    damping: 0.35,
  };

/** Stereo synthetic reverb IR: [left, right], decorrelated, energy 1 per channel. */
export function vocalReverbIr(
  opts: ReverbIrOptions,
): [Float32Array, Float32Array] {
  return [
    normalizeEnergy(rt60TailIr({ ...opts, seed: 1 })),
    normalizeEnergy(rt60TailIr({ ...opts, seed: 2 })),
  ];
}

export interface DuckParams {
  enabled: boolean;
  /** Threshold for the dry vocal (the key), dBFS. Default −36. */
  thresholdDb: number;
  /** Ducking depth control. Default 4. */
  ratio: number;
  /** Default 5 ms. */
  attackMs: number;
  /** Default 250 ms, so tails swell back in the gaps rather than pumping. */
  releaseMs: number;
}

export const DEFAULT_DUCK: Readonly<DuckParams> = {
  enabled: true,
  thresholdDb: -36,
  ratio: 4,
  attackMs: 5,
  releaseMs: 250,
};

/** Compressor settings for a ducking return. Disabled = ratio 1 (exact unity). */
export function duckCompressorParams(d: DuckParams): Partial<CompressorParams> {
  return {
    thresholdDb: d.thresholdDb,
    ratio: d.enabled ? d.ratio : 1,
    kneeDb: 6,
    attackMs: d.attackMs,
    releaseMs: d.releaseMs,
    detection: 'rms',
    rmsMs: 10,
    makeupDb: 0,
    sidechain: true,
  };
}
