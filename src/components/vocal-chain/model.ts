/**
 * Pure model for the vocal chain lesson: stems, stage metadata, settings, control specs,
 * the EQ band layouts and the settings diff the session applies. No Web Audio and no UI,
 * so all of it is unit-tested. The DSP lives in src/audio (vocal-*.ts, compressor-*.ts,
 * eq-core.ts); this file only chooses values for it.
 *
 * Calibration: the dry lead vocal (Song B) is quiet, peaking at about −14 dBFS with a
 * typical 50 ms RMS level of −30 dBFS, and it is not very sibilant (its 5–9 kHz band
 * peaks around −33 dBFS in 2 ms windows). The default thresholds below were picked by
 * running the real DSP cores offline over that loop, after the clean-up EQ: the
 * compressor at −33 dB gives about 6 dB of reduction on the loudest 10% and 2 dB at the
 * median; the de-esser at −44 dB (after the compressor's 6 dB of makeup) reduces only on
 * the loudest "s" sounds and does nothing 95% of the time.
 */

import { type EqBand, bandStages, toWebAudioParams } from '../../audio/eq-core';
import type { WebAudioBiquadParams } from '../../audio/eq-core';
import { type UnitKind, formatValue } from '../ui/mapping';
import {
  DEFAULT_ORDER,
  type InsertStageId,
  STAGE_IDS,
  type StageId,
  isValidOrder,
  sameOrder,
} from './chain-plan';

// ---------------------------------------------------------------------------
// Stems (spec.md section 6: Song B only; Song A never plays in this lesson)
// ---------------------------------------------------------------------------

/** The dry lead vocal: Song B, 150 bpm. */
export const VOCAL_STEM = 'vocals_lead_150_dry';
/** The optional backing: Song B's kick, 150 bpm (the only backing this lesson uses). */
export const BACKING_STEM = 'kick_150';
export const LESSON_SONG = 'B';

/** Stem ids to load for a demo, vocal first. Never contains a Song A stem. */
export function lessonStemIds(backing: boolean): string[] {
  return backing ? [VOCAL_STEM, BACKING_STEM] : [VOCAL_STEM];
}

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

export interface StageInfo {
  name: string;
  /** One line: what the stage does. */
  what: string;
  /** One line: what to listen for when toggling it. */
  listenFor: string;
}

export const STAGE_INFO: Readonly<Record<StageId, StageInfo>> = {
  cleanup: {
    name: 'Clean-up EQ',
    what: 'High-pass plus a cut in the boxy low mids.',
    listenFor:
      'Low rumble and boominess going away; the voice gets a little lighter, not thinner.',
  },
  compressor: {
    name: 'Compressor',
    what: 'Evens out loud and quiet words.',
    listenFor:
      'Loud words stop jumping out and quiet words come forward; watch the meter on the loud phrases.',
  },
  deesser: {
    name: 'De-esser',
    what: 'Turns down only the hissy "s" and "t" sounds.',
    listenFor:
      'The "s" and "t" sounds getting softer while the vowels stay the same.',
  },
  saturation: {
    name: 'Saturation',
    what: 'Soft clipping that adds harmonics.',
    listenFor:
      'A thicker, slightly gritty edge on the loudest words; at high drive, audible crunch.',
  },
  tone: {
    name: 'Tone EQ',
    what: 'Gentle broad boosts: warmth, presence and air.',
    listenFor:
      'The voice getting brighter and more forward (presence, air) or fuller (warmth).',
  },
  sends: {
    name: 'Sends',
    what: 'Reverb and delay in parallel, ducked by the vocal.',
    listenFor:
      'Space and echoes appearing in the gaps between phrases, staying out of the way while the voice sings.',
  },
};

export function stageName(id: StageId): string {
  return STAGE_INFO[id].name;
}

/** "Clean-up EQ → Compressor → …" */
export function describeOrder(order: readonly InsertStageId[]): string {
  return order.map(stageName).join(' → ');
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type SaturationCharacter = 'tanh' | 'asym';

export interface StageParams {
  cleanup: { highpassHz: number; mudHz: number; mudDb: number };
  compressor: { thresholdDb: number; ratio: number; makeupDb: number };
  deesser: { thresholdDb: number; frequencyHz: number; listen: boolean };
  saturation: { driveDb: number; curve: SaturationCharacter };
  tone: { warmthDb: number; presenceDb: number; airDb: number };
  sends: { reverbDb: number; delayDb: number; duck: boolean };
}

export interface ChainSettings {
  order: InsertStageId[];
  /** true = the stage is bypassed (you hear it as if it were not there). */
  bypass: Record<StageId, boolean>;
  params: StageParams;
  /** Loudness-matched A/B (on by default). */
  matching: boolean;
  /** Play Song B's kick under the vocal (it bypasses the chain). */
  backing: boolean;
}

export const DEFAULT_PARAMS: Readonly<StageParams> = {
  cleanup: { highpassHz: 100, mudHz: 300, mudDb: -3 },
  compressor: { thresholdDb: -33, ratio: 4, makeupDb: 6 },
  deesser: { thresholdDb: -44, frequencyHz: 5000, listen: false },
  saturation: { driveDb: 15, curve: 'tanh' },
  tone: { warmthDb: 0, presenceDb: 3, airDb: 3 },
  sends: { reverbDb: -18, delayDb: -22, duck: true },
};

export const NO_BYPASS: Readonly<Record<StageId, boolean>> = {
  cleanup: false,
  compressor: false,
  deesser: false,
  saturation: false,
  tone: false,
  sends: false,
};

export function defaultSettings(): ChainSettings {
  return {
    order: [...DEFAULT_ORDER],
    bypass: { ...NO_BYPASS },
    params: structuredClone(DEFAULT_PARAMS) as StageParams,
    matching: true,
    backing: false,
  };
}

/** Bypass map with every stage after `upTo` (in the default order) bypassed. */
export function bypassAfter(upTo: StageId): Record<StageId, boolean> {
  const i = STAGE_IDS.indexOf(upTo);
  return Object.fromEntries(STAGE_IDS.map((s, k) => [s, k > i])) as Record<
    StageId,
    boolean
  >;
}

/** Fixed settings that are not exposed as controls (shown in the deep dives). */
export const FIXED = {
  cleanupHighpassSlope: 24,
  cleanupMudQ: 1.4,
  compressor: {
    kneeDb: 6,
    attackMs: 5,
    releaseMs: 80,
    detection: 'rms' as const,
    rmsMs: 10,
    lookaheadMs: 0,
  },
  /** De-esser detection band: low edge = the frequency control, high edge = 1.8 × it. */
  deesserBandRatio: 1.8,
  toneWarmthHz: 250,
  tonePresenceHz: 3000,
  tonePresenceQ: 1,
  toneAirHz: 10000,
} as const;

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export type NumericControlKey =
  | 'cleanup.highpassHz'
  | 'cleanup.mudHz'
  | 'cleanup.mudDb'
  | 'compressor.thresholdDb'
  | 'compressor.ratio'
  | 'compressor.makeupDb'
  | 'deesser.thresholdDb'
  | 'deesser.frequencyHz'
  | 'saturation.driveDb'
  | 'tone.warmthDb'
  | 'tone.presenceDb'
  | 'tone.airDb'
  | 'sends.reverbDb'
  | 'sends.delayDb';

export interface NumericControl {
  stage: StageId;
  field: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: UnitKind;
  scale?: 'linear' | 'log';
  decimals?: number;
}

export const NUMERIC_CONTROLS: Readonly<
  Record<NumericControlKey, NumericControl>
> = {
  'cleanup.highpassHz': {
    stage: 'cleanup',
    field: 'highpassHz',
    label: 'High-pass',
    min: 20,
    max: 400,
    step: 1,
    unit: 'hz',
    scale: 'log',
    decimals: 0,
  },
  'cleanup.mudHz': {
    stage: 'cleanup',
    field: 'mudHz',
    label: 'Cut frequency',
    min: 150,
    max: 800,
    step: 1,
    unit: 'hz',
    scale: 'log',
    decimals: 0,
  },
  'cleanup.mudDb': {
    stage: 'cleanup',
    field: 'mudDb',
    label: 'Cut depth',
    min: -12,
    max: 0,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'compressor.thresholdDb': {
    stage: 'compressor',
    field: 'thresholdDb',
    label: 'Threshold',
    min: -50,
    max: 0,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'compressor.ratio': {
    stage: 'compressor',
    field: 'ratio',
    label: 'Ratio',
    min: 1,
    max: 20,
    step: 0.5,
    unit: 'ratio',
    decimals: 1,
  },
  'compressor.makeupDb': {
    stage: 'compressor',
    field: 'makeupDb',
    label: 'Makeup gain',
    min: 0,
    max: 18,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'deesser.thresholdDb': {
    stage: 'deesser',
    field: 'thresholdDb',
    label: 'Threshold',
    min: -64,
    max: -20,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'deesser.frequencyHz': {
    stage: 'deesser',
    field: 'frequencyHz',
    label: 'Frequency',
    min: 3000,
    max: 8000,
    step: 50,
    unit: 'hz',
    scale: 'log',
    decimals: 1,
  },
  'saturation.driveDb': {
    stage: 'saturation',
    field: 'driveDb',
    label: 'Drive',
    min: 0,
    max: 24,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'tone.warmthDb': {
    stage: 'tone',
    field: 'warmthDb',
    label: 'Warmth (250 Hz)',
    min: -6,
    max: 12,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'tone.presenceDb': {
    stage: 'tone',
    field: 'presenceDb',
    label: 'Presence (3 kHz)',
    min: -6,
    max: 12,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'tone.airDb': {
    stage: 'tone',
    field: 'airDb',
    label: 'Air (10 kHz)',
    min: -6,
    max: 12,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'sends.reverbDb': {
    stage: 'sends',
    field: 'reverbDb',
    label: 'Reverb send',
    min: -40,
    max: -6,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
  'sends.delayDb': {
    stage: 'sends',
    field: 'delayDb',
    label: 'Delay send',
    min: -40,
    max: -6,
    step: 0.5,
    unit: 'db',
    decimals: 1,
  },
};

/** The numeric controls of one stage, in display order. */
export function stageControls(stage: StageId): NumericControlKey[] {
  return (Object.keys(NUMERIC_CONTROLS) as NumericControlKey[]).filter(
    (k) => NUMERIC_CONTROLS[k].stage === stage,
  );
}

export function controlValue(s: ChainSettings, k: NumericControlKey): number {
  const c = NUMERIC_CONTROLS[k];
  return (s.params[c.stage] as unknown as Record<string, number>)[c.field];
}

export function formatControl(k: NumericControlKey, v: number): string {
  const c = NUMERIC_CONTROLS[k];
  return formatValue(c.unit, v, c.decimals);
}

/** Widest text a control's readout can show (sizes the fixed-width readout). */
export function widestReadout(k: NumericControlKey): string {
  const c = NUMERIC_CONTROLS[k];
  const candidates = [c.min, c.max, (c.min + c.max) / 2, -Math.abs(c.max)];
  return candidates
    .map((v) => formatControl(k, v))
    .reduce((a, b) => (b.length > a.length ? b : a), '');
}

// ---------------------------------------------------------------------------
// Applying patches
// ---------------------------------------------------------------------------

export interface SettingsPatch {
  order?: readonly InsertStageId[];
  bypass?: Partial<Record<StageId, boolean>>;
  params?: { [S in StageId]?: Partial<StageParams[S]> };
  matching?: boolean;
  backing?: boolean;
}

const num = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** Copy of `base` with the valid parts of `patch` applied, numbers clamped to their controls. */
export function applySettings(
  base: ChainSettings,
  patch: SettingsPatch,
): ChainSettings {
  const next: ChainSettings = {
    order: [...base.order],
    bypass: { ...base.bypass },
    params: {
      cleanup: { ...base.params.cleanup },
      compressor: { ...base.params.compressor },
      deesser: { ...base.params.deesser },
      saturation: { ...base.params.saturation },
      tone: { ...base.params.tone },
      sends: { ...base.params.sends },
    },
    matching: base.matching,
    backing: base.backing,
  };
  if (patch.order && isValidOrder(patch.order)) next.order = [...patch.order];
  if (patch.bypass)
    for (const id of STAGE_IDS) {
      const b = patch.bypass[id];
      if (typeof b === 'boolean') next.bypass[id] = b;
    }
  if (patch.params) {
    for (const k of Object.keys(NUMERIC_CONTROLS) as NumericControlKey[]) {
      const c = NUMERIC_CONTROLS[k];
      const v = (
        patch.params[c.stage] as Record<string, unknown> | undefined
      )?.[c.field];
      if (num(v))
        (next.params[c.stage] as unknown as Record<string, number>)[c.field] =
          Math.min(c.max, Math.max(c.min, v));
    }
    const p = patch.params;
    if (typeof p.deesser?.listen === 'boolean')
      next.params.deesser.listen = p.deesser.listen;
    if (p.saturation?.curve === 'tanh' || p.saturation?.curve === 'asym')
      next.params.saturation.curve = p.saturation.curve;
    if (typeof p.sends?.duck === 'boolean')
      next.params.sends.duck = p.sends.duck;
  }
  if (typeof patch.matching === 'boolean') next.matching = patch.matching;
  if (typeof patch.backing === 'boolean') next.backing = patch.backing;
  return next;
}

// ---------------------------------------------------------------------------
// Diff (what the session must change on the live graph)
// ---------------------------------------------------------------------------

export interface SettingsDiff {
  /** Stages whose parameters changed (de-esser listen counts as a de-esser change). */
  params: StageId[];
  /** Stages whose bypass state changed. */
  bypass: StageId[];
  order: boolean;
  matching: boolean;
  backing: boolean;
}

function sameObject(a: object, b: object): boolean {
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every(
      (k) =>
        (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k],
    )
  );
}

export function diffSettings(
  prev: ChainSettings,
  next: ChainSettings,
): SettingsDiff {
  return {
    params: STAGE_IDS.filter(
      (id) => !sameObject(prev.params[id], next.params[id]),
    ),
    bypass: STAGE_IDS.filter((id) => prev.bypass[id] !== next.bypass[id]),
    order: !sameOrder(prev.order, next.order),
    matching: prev.matching !== next.matching,
    backing: prev.backing !== next.backing,
  };
}

/** Does this diff change what B sounds like (so the loudness match must be re-measured)? */
export function changesSound(d: SettingsDiff): boolean {
  return d.params.length > 0 || d.bypass.length > 0 || d.order;
}

// ---------------------------------------------------------------------------
// EQ stages (native biquads, built with eq-core)
// ---------------------------------------------------------------------------

export function cleanupBands(p: StageParams['cleanup']): EqBand[] {
  return [
    {
      type: 'highpass',
      frequency: p.highpassHz,
      q: Math.SQRT1_2,
      gainDb: 0,
      slope: FIXED.cleanupHighpassSlope,
    },
    {
      type: 'peaking',
      frequency: p.mudHz,
      q: FIXED.cleanupMudQ,
      gainDb: p.mudDb,
    },
  ];
}

export function toneBands(p: StageParams['tone']): EqBand[] {
  return [
    {
      type: 'lowshelf',
      frequency: FIXED.toneWarmthHz,
      q: Math.SQRT1_2,
      gainDb: p.warmthDb,
    },
    {
      type: 'peaking',
      frequency: FIXED.tonePresenceHz,
      q: FIXED.tonePresenceQ,
      gainDb: p.presenceDb,
    },
    {
      type: 'highshelf',
      frequency: FIXED.toneAirHz,
      q: Math.SQRT1_2,
      gainDb: p.airDb,
    },
  ];
}

/** Native BiquadFilterNode values, one per biquad, in signal order. */
export function biquadSettings(
  bands: readonly EqBand[],
): WebAudioBiquadParams[] {
  return bands.flatMap((b) => bandStages(b).map(toWebAudioParams));
}

/** De-esser band edges for the frequency control. */
export function deesserBand(frequencyHz: number): {
  bandLowHz: number;
  bandHighHz: number;
} {
  return {
    bandLowHz: frequencyHz,
    bandHighHz: frequencyHz * FIXED.deesserBandRatio,
  };
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export interface ChainPreset {
  id: string;
  label: string;
  /** Presets with the same group are shown together (order pairs). */
  group?: string;
  /** One sentence: what to listen for. */
  listenFor: string;
  settings: SettingsPatch;
  /** "break-it" exaggerates a mistake; "order" changes the chain order. */
  kind?: 'starting-point' | 'break-it' | 'order';
}

/** Applies a preset on top of a demo's initial settings (presets are absolute, not cumulative). */
export function presetSettings(
  initial: ChainSettings,
  preset: ChainPreset,
): ChainSettings {
  return applySettings(initial, preset.settings);
}
