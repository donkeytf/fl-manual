/**
 * The glitch and granular chain as data: stage order, worklet processor names, port messages,
 * the parameter set of the whole chain and its sanitiser. Pure: shared by glitch-graph.ts (nodes),
 * glitch.worklet.ts (processor names) and glitch-render.ts (offline safety render).
 *
 *   input -> stutter -> reverse -> tape -> shuffle -> granular -> crush -> level -> (out)
 *
 * The four time-warp stages and the granular stage follow one glitch-sequencer pattern (16 steps
 * per bar); each acts on its own effect's runs and is a wire elsewhere. The granular stage can
 * also run as an always-on cloud. Crush is the bass chain's distortion stage in `crush` mode with
 * no drive or bias (bass-distortion-core.ts, `quantize` plus sample-and-hold), at 1× so it adds no
 * latency: the bit and sample-rate reduction is reused, not duplicated. Every stage has a bypass.
 */

import { num } from './bass-util';
import {
  type DistortionParams,
  MAX_DOWNSAMPLE_HZ,
  MIN_DOWNSAMPLE_HZ,
  sanitizeDistortionParams,
} from './bass-distortion-core';
import {
  DEFAULT_GRANULAR_PARAMS,
  type GranularParams,
  sanitizeGranularParams,
} from './glitch-granular-core';
import {
  type GlitchStep,
  MAX_BPM,
  MIN_BPM,
  type Transport,
  sanitizePattern,
} from './glitch-sequencer-core';
import {
  DEFAULT_REVERSE_PARAMS,
  DEFAULT_SHUFFLE_PARAMS,
  DEFAULT_STUTTER_PARAMS,
  DEFAULT_TAPE_PARAMS,
  type ReverseParams,
  type ShuffleParams,
  type StutterParams,
  type TapeParams,
  type WarpKind,
  sanitizeReverseParams,
  sanitizeShuffleParams,
  sanitizeStutterParams,
  sanitizeTapeParams,
} from './glitch-warp-core';

export type GlitchStageId =
  'stutter' | 'reverse' | 'tape' | 'shuffle' | 'granular' | 'crush';

export const GLITCH_STAGE_ORDER: readonly GlitchStageId[] = [
  'stutter',
  'reverse',
  'tape',
  'shuffle',
  'granular',
  'crush',
];

export type GlitchWorkletStageId = WarpKind | 'granular';

/** AudioWorklet processor names (all registered by glitch.worklet.ts). Crush runs in bass.worklet.ts. */
export const GLITCH_PROCESSOR_NAMES = Object.freeze({
  stutter: 'fl-glitch-stutter',
  reverse: 'fl-glitch-reverse',
  tape: 'fl-glitch-tape',
  shuffle: 'fl-glitch-shuffle',
  granular: 'fl-glitch-granular',
} as const);

/** Port messages to the glitch worklets. */
export type GlitchWorkletMessage =
  | { type: 'params'; params: Record<string, unknown> }
  | { type: 'pattern'; pattern: GlitchStep[] }
  | { type: 'transport'; transport: Transport | null }
  | { type: 'dispose' };

/** The crush stage runs the bass Distorter at 1× (no oversampling, no latency). */
export const CRUSH_OVERSAMPLE = 1 as const;

export interface CrushParams {
  /** Bit depth (1..16). */
  bits: number;
  /** Sample-and-hold rate, Hz (0 = off, else 50..96000). */
  downsampleHz: number;
}

export const DEFAULT_CRUSH_PARAMS: Readonly<CrushParams> = Object.freeze({
  bits: 8,
  downsampleHz: 11025,
});

export function sanitizeCrushParams(p: Partial<CrushParams>): CrushParams {
  const d = DEFAULT_CRUSH_PARAMS;
  const ds = num(p.downsampleHz, 0, MAX_DOWNSAMPLE_HZ, d.downsampleHz);
  return {
    bits: Math.round(num(p.bits, 1, 16, d.bits)),
    downsampleHz: ds === 0 ? 0 : Math.max(MIN_DOWNSAMPLE_HZ, ds),
  };
}

/** The bass distortion settings that make it a plain bitcrusher: crush mode, no drive, no bias. */
export function crushDistortionParams(c: CrushParams): DistortionParams {
  return sanitizeDistortionParams({
    mode: 'crush',
    driveDb: 0,
    bias: 0,
    folds: 0,
    bits: c.bits,
    downsampleHz: c.downsampleHz,
    outputDb: 0,
  });
}

export type GlitchBypass = Record<GlitchStageId, boolean>;

export interface GlitchChainParams {
  /** Tempo of the material (Song A: 140). */
  bpm: number;
  /** 16 steps, one bar. */
  pattern: GlitchStep[];
  stutter: StutterParams;
  reverse: ReverseParams;
  tape: TapeParams;
  shuffle: ShuffleParams;
  granular: GranularParams;
  crush: CrushParams;
  bypass: GlitchBypass;
  /** Chain output level, dB (−40..+6). */
  levelDb: number;
}

export interface GlitchChainPatch {
  bpm?: number;
  pattern?: GlitchStep[];
  stutter?: Partial<StutterParams>;
  reverse?: Partial<ReverseParams>;
  tape?: Partial<TapeParams>;
  shuffle?: Partial<ShuffleParams>;
  granular?: Partial<GranularParams>;
  crush?: Partial<CrushParams>;
  bypass?: Partial<GlitchBypass>;
  levelDb?: number;
}

export const MIN_GLITCH_LEVEL_DB = -40;
export const MAX_GLITCH_LEVEL_DB = 6;

const ALL_BYPASSED: GlitchBypass = Object.freeze({
  stutter: true,
  reverse: true,
  tape: true,
  shuffle: true,
  granular: true,
  crush: true,
});

export const DEFAULT_GLITCH_CHAIN: Readonly<GlitchChainParams> = Object.freeze({
  bpm: 140,
  pattern: sanitizePattern([]),
  stutter: { ...DEFAULT_STUTTER_PARAMS },
  reverse: { ...DEFAULT_REVERSE_PARAMS },
  tape: { ...DEFAULT_TAPE_PARAMS },
  shuffle: { ...DEFAULT_SHUFFLE_PARAMS },
  granular: { ...DEFAULT_GRANULAR_PARAMS },
  crush: { ...DEFAULT_CRUSH_PARAMS },
  bypass: { ...ALL_BYPASSED },
  levelDb: 0,
});

function sanitizeBypass(b: Partial<GlitchBypass> | undefined): GlitchBypass {
  const out = { ...ALL_BYPASSED };
  for (const id of GLITCH_STAGE_ORDER)
    if (typeof b?.[id] === 'boolean') out[id] = b[id] as boolean;
  return out;
}

export function sanitizeGlitchChain(
  p: Partial<GlitchChainParams>,
): GlitchChainParams {
  const d = DEFAULT_GLITCH_CHAIN;
  return {
    bpm: num(p.bpm, MIN_BPM, MAX_BPM, d.bpm),
    pattern: sanitizePattern(p.pattern ?? d.pattern),
    stutter: sanitizeStutterParams({ ...d.stutter, ...p.stutter }),
    reverse: sanitizeReverseParams({ ...d.reverse, ...p.reverse }),
    tape: sanitizeTapeParams({ ...d.tape, ...p.tape }),
    shuffle: sanitizeShuffleParams({ ...d.shuffle, ...p.shuffle }),
    granular: sanitizeGranularParams({ ...d.granular, ...p.granular }),
    crush: sanitizeCrushParams({ ...d.crush, ...p.crush }),
    bypass: sanitizeBypass(p.bypass ?? d.bypass),
    levelDb: num(
      p.levelDb,
      MIN_GLITCH_LEVEL_DB,
      MAX_GLITCH_LEVEL_DB,
      d.levelDb,
    ),
  };
}

/** Applies a patch (each block merged field by field) and sanitises. */
export function mergeGlitchChain(
  base: GlitchChainParams,
  patch: GlitchChainPatch,
): GlitchChainParams {
  return sanitizeGlitchChain({
    bpm: patch.bpm ?? base.bpm,
    pattern: patch.pattern ?? base.pattern,
    stutter: { ...base.stutter, ...patch.stutter },
    reverse: { ...base.reverse, ...patch.reverse },
    tape: { ...base.tape, ...patch.tape },
    shuffle: { ...base.shuffle, ...patch.shuffle },
    granular: { ...base.granular, ...patch.granular },
    crush: { ...base.crush, ...patch.crush },
    bypass: { ...base.bypass, ...patch.bypass },
    levelDb: patch.levelDb ?? base.levelDb,
  });
}

/** Parameters of one worklet stage, as sent in its `params` message. */
export function stageParams(
  c: GlitchChainParams,
  id: GlitchWorkletStageId,
): Record<string, unknown> {
  return { ...c[id] } as Record<string, unknown>;
}
