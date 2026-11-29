/**
 * The growl builder's settings, blocks, controls and presets (pure data and functions).
 *
 * A setting is the bass chain's own parameter set (src/audio/bass-chain-core.ts) plus what the
 * lesson adds around it:
 *   - `sub`: the "keep the sub clean" split. When it is on, the growl is high-passed at the
 *     crossover (24 dB/oct) and a clean sine sub at the note's pitch fills in below it.
 *   - `lfo`: the vowel LFO's tempo-synced rate at 140 bpm (the chain's formant.lfoRateHz is
 *     always derived from it, see resolveChain).
 *   - `matching`: loudness matching of every block toggle (match.ts).
 *
 *   FM source -> [distortion] -> [formant] -> [comb] -> [low-pass] -> level -+-> [sub split] -> match -> engine
 *                                                                sine sub -+
 */

import {
  BASS_STAGE_ORDER,
  type BassChainParams,
  type BassChainPatch,
  type BassStageId,
  mergeBassChain,
  sanitizeBassChain,
} from '../../audio/bass-chain-core';
import type { CombMode } from '../../audio/bass-comb-core';
import type { DistortionMode } from '../../audio/bass-distortion-core';
import { VOWELS } from '../../audio/bass-formant-core';
import { bassPreset } from '../../audio/bass-presets';
import { MINUS } from '../ui/mapping';
import type { ScaleKind, UnitKind } from '../ui/mapping';
import { type LfoDivision, isLfoDivision, lfoRateHz } from './riff';

export type BlockId = BassStageId | 'sub';
export const BLOCK_IDS: readonly BlockId[] = [...BASS_STAGE_ORDER, 'sub'];

export interface SubSplit {
  bypass: boolean;
  /** Crossover: the growl is high-passed here and the sine sub plays below, Hz. */
  crossoverHz: number;
  /** Level of the clean sine sub, dBFS at full envelope. */
  subLevelDb: number;
}

export interface GrowlSettings {
  chain: BassChainParams;
  sub: SubSplit;
  lfo: LfoDivision;
  matching: boolean;
}

export interface SettingsPatch {
  chain?: BassChainPatch;
  sub?: Partial<SubSplit>;
  lfo?: LfoDivision;
  matching?: boolean;
}

export const MIN_CROSSOVER_HZ = 50;
export const MAX_CROSSOVER_HZ = 300;
export const MIN_SUB_DB = -36;

export const DEFAULT_SUB: Readonly<SubSplit> = Object.freeze({
  bypass: true,
  crossoverHz: 120,
  subLevelDb: -9,
});

const clampNum = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, v))
    : d;

export function sanitizeSub(p: Partial<SubSplit> | undefined): SubSplit {
  return {
    bypass: typeof p?.bypass === 'boolean' ? p.bypass : DEFAULT_SUB.bypass,
    crossoverHz: clampNum(
      p?.crossoverHz,
      MIN_CROSSOVER_HZ,
      MAX_CROSSOVER_HZ,
      DEFAULT_SUB.crossoverHz,
    ),
    subLevelDb: clampNum(p?.subLevelDb, MIN_SUB_DB, 0, DEFAULT_SUB.subLevelDb),
  };
}

/** Full, valid settings. The chain's LFO rate follows `lfo`. */
export function makeSettings(p: {
  chain: Partial<BassChainParams>;
  sub?: Partial<SubSplit>;
  lfo?: LfoDivision;
  matching?: boolean;
}): GrowlSettings {
  const lfo = isLfoDivision(p.lfo) ? p.lfo : 'off';
  const chain = sanitizeBassChain(p.chain);
  return {
    chain: sanitizeBassChain({
      ...chain,
      formant: { ...chain.formant, lfoRateHz: lfoRateHz(lfo) },
    }),
    sub: sanitizeSub(p.sub),
    lfo,
    matching: p.matching ?? true,
  };
}

export function applySettings(
  s: GrowlSettings,
  patch: SettingsPatch,
): GrowlSettings {
  const lfo = patch.lfo ?? s.lfo;
  const chain = mergeBassChain(s.chain, {
    ...patch.chain,
    formant: { ...patch.chain?.formant, lfoRateHz: lfoRateHz(lfo) },
  });
  return {
    chain,
    sub: sanitizeSub({ ...s.sub, ...patch.sub }),
    lfo,
    matching: patch.matching ?? s.matching,
  };
}

export function isBypassed(s: GrowlSettings, id: BlockId): boolean {
  return id === 'sub' ? s.sub.bypass : s.chain.bypass[id];
}

export function bypassPatch(id: BlockId, bypass: boolean): SettingsPatch {
  return id === 'sub'
    ? { sub: { bypass } }
    : { chain: { bypass: { [id]: bypass } } };
}

// ------------------------------------------------------------------ blocks

export interface BlockInfo {
  name: string;
  /** One line on what the block does. */
  what: string;
  listenFor: string;
}

export const BLOCK_INFO: Readonly<Record<BlockId, BlockInfo>> = Object.freeze({
  fm: {
    name: 'FM source',
    what: 'A sine carrier whose phase is pushed around by a second sine (the modulator). Bypassed, it is a plain sine.',
    listenFor:
      'Raise the index: new harmonics appear around the note. Ratio 1 or 2 stays musical; 1.41 turns metallic.',
  },
  distortion: {
    name: 'Distortion',
    what: 'A curve that bends the wave: clipping flattens the peaks, a wavefolder folds them back, the crusher steps the level and the time.',
    listenFor:
      'More drive or more folds add upper harmonics. Bias makes the curve lopsided and adds even harmonics.',
  },
  formant: {
    name: 'Formant (vowel) filter',
    what: 'Three narrow peaks placed where a voice puts them for a vowel (a, e, i, o, u). The LFO moves between two vowels.',
    listenFor:
      'Move the vowel from u to a: "oo" opens into "ah". With the LFO on, the bass says "wow" in time.',
  },
  comb: {
    name: 'Comb filter',
    what: 'A very short delay mixed with the input. It makes peaks at every multiple of one pitch, which rings metallically.',
    listenFor:
      'The comb pitch stays put while the notes change. More feedback = a longer, more metallic ring.',
  },
  filter: {
    name: 'Low-pass filter',
    what: 'The classic subtractive filter: it only removes the harmonics above the cutoff.',
    listenFor:
      'Closing it makes the sound darker and softer, never more complex.',
  },
  sub: {
    name: 'Clean sub split',
    what: 'High-passes the growl at the crossover and adds a clean sine sub at the note pitch below it, in mono.',
    listenFor:
      'With the split on, the lowest octave stays steady and round while the growl moves above it.',
  },
});

export function blockName(id: BlockId): string {
  return BLOCK_INFO[id].name;
}

// ------------------------------------------------------------------ controls

export interface NumericControl {
  key: string;
  block: BlockId | 'output';
  label: string;
  min: number;
  max: number;
  step: number;
  scale: ScaleKind;
  unit: UnitKind;
  decimals: number;
  get(s: GrowlSettings): number;
  patch(v: number, s: GrowlSettings): SettingsPatch;
  /** Custom readout (fixed width in the UI). */
  format?: (v: number) => string;
}

const signed = (v: number, d: number) => {
  const t = Math.abs(v).toFixed(d);
  return v < 0 && Number(t) !== 0 ? `${MINUS}${t}` : t;
};

/** "a", "u", or "o→u 40%" for in-between vowel positions. */
export function formatVowel(pos: number): string {
  const i = Math.min(VOWELS.length - 1, Math.max(0, Math.floor(pos + 1e-9)));
  const f = pos - i;
  if (f < 0.005 || i >= VOWELS.length - 1) return VOWELS[i];
  if (f > 0.995) return VOWELS[i + 1];
  return `${VOWELS[i]}→${VOWELS[i + 1]} ${Math.round(f * 100)}%`;
}

const seconds = (v: number) =>
  v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;

const DOWNSAMPLE_OFF_HZ = 22050;

export const CONTROLS: readonly NumericControl[] = Object.freeze([
  {
    key: 'fm.ratio',
    block: 'fm',
    label: 'Ratio (modulator : carrier)',
    min: 0.25,
    max: 8,
    step: 0.01,
    scale: 'log',
    unit: 'none',
    decimals: 2,
    get: (s) => s.chain.fm.ratio,
    patch: (v) => ({ chain: { fm: { ratio: Math.round(v * 100) / 100 } } }),
    format: (v) => `${v.toFixed(2)} : 1`,
  },
  {
    key: 'fm.index',
    block: 'fm',
    label: 'Index (FM amount)',
    min: 0,
    max: 12,
    step: 0.1,
    scale: 'linear',
    unit: 'none',
    decimals: 1,
    get: (s) => s.chain.fm.index,
    patch: (v) => ({ chain: { fm: { index: v } } }),
  },
  {
    key: 'fm.feedback',
    block: 'fm',
    label: 'Modulator feedback',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.fm.feedback,
    patch: (v) => ({ chain: { fm: { feedback: v } } }),
  },
  {
    key: 'fm.envAmount',
    block: 'fm',
    label: 'Index envelope amount',
    min: 0,
    max: 12,
    step: 0.1,
    scale: 'linear',
    unit: 'none',
    decimals: 1,
    get: (s) => s.chain.fm.indexEnv.amount,
    patch: (v, s) => ({
      chain: { fm: { indexEnv: { ...s.chain.fm.indexEnv, amount: v } } },
    }),
  },
  {
    key: 'fm.envDecay',
    block: 'fm',
    label: 'Index envelope decay',
    min: 0.02,
    max: 2,
    step: 0.01,
    scale: 'log',
    unit: 'none',
    decimals: 2,
    get: (s) => s.chain.fm.indexEnv.decay,
    patch: (v, s) => ({
      chain: { fm: { indexEnv: { ...s.chain.fm.indexEnv, decay: v } } },
    }),
    format: seconds,
  },
  {
    key: 'distortion.drive',
    block: 'distortion',
    label: 'Drive',
    min: 0,
    max: 36,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
    decimals: 1,
    get: (s) => s.chain.distortion.driveDb,
    patch: (v) => ({ chain: { distortion: { driveDb: v } } }),
  },
  {
    key: 'distortion.folds',
    block: 'distortion',
    label: 'Folds (folder modes)',
    min: 0,
    max: 8,
    step: 0.1,
    scale: 'linear',
    unit: 'none',
    decimals: 1,
    get: (s) => s.chain.distortion.folds,
    patch: (v) => ({ chain: { distortion: { folds: v } } }),
  },
  {
    key: 'distortion.bias',
    block: 'distortion',
    label: 'Bias (asymmetry)',
    min: -0.9,
    max: 0.9,
    step: 0.01,
    scale: 'linear',
    unit: 'none',
    decimals: 2,
    get: (s) => s.chain.distortion.bias,
    patch: (v) => ({ chain: { distortion: { bias: v } } }),
    format: (v) => signed(v, 2),
  },
  {
    key: 'distortion.bits',
    block: 'distortion',
    label: 'Bits (crush mode)',
    min: 1,
    max: 16,
    step: 1,
    scale: 'linear',
    unit: 'none',
    decimals: 0,
    get: (s) => s.chain.distortion.bits,
    patch: (v) => ({ chain: { distortion: { bits: Math.round(v) } } }),
    format: (v) => `${Math.round(v)} bit`,
  },
  {
    key: 'distortion.downsample',
    block: 'distortion',
    label: 'Sample rate (crush mode)',
    min: 200,
    max: DOWNSAMPLE_OFF_HZ,
    step: 1,
    scale: 'log',
    unit: 'hz',
    decimals: 0,
    get: (s) => s.chain.distortion.downsampleHz || DOWNSAMPLE_OFF_HZ,
    patch: (v) => ({
      chain: {
        distortion: {
          downsampleHz: v >= DOWNSAMPLE_OFF_HZ - 1 ? 0 : Math.round(v),
        },
      },
    }),
    format: (v) =>
      v >= DOWNSAMPLE_OFF_HZ - 1
        ? 'Off'
        : v >= 1000
          ? `${(v / 1000).toFixed(1)} kHz`
          : `${Math.round(v)} Hz`,
  },
  {
    key: 'distortion.output',
    block: 'distortion',
    label: 'Output trim',
    min: -24,
    max: 6,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
    decimals: 1,
    get: (s) => s.chain.distortion.outputDb,
    patch: (v) => ({ chain: { distortion: { outputDb: v } } }),
  },
  {
    key: 'formant.vowel',
    block: 'formant',
    label: 'Vowel A',
    min: 0,
    max: 4,
    step: 0.01,
    scale: 'linear',
    unit: 'none',
    decimals: 2,
    get: (s) => s.chain.formant.vowel,
    patch: (v) => ({ chain: { formant: { vowel: v } } }),
    format: formatVowel,
  },
  {
    key: 'formant.vowelB',
    block: 'formant',
    label: 'Vowel B',
    min: 0,
    max: 4,
    step: 0.01,
    scale: 'linear',
    unit: 'none',
    decimals: 2,
    get: (s) => s.chain.formant.vowelB,
    patch: (v) => ({ chain: { formant: { vowelB: v } } }),
    format: formatVowel,
  },
  {
    key: 'formant.morph',
    block: 'formant',
    label: 'Morph A → B',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.formant.morph,
    patch: (v) => ({ chain: { formant: { morph: v } } }),
  },
  {
    key: 'formant.lfoDepth',
    block: 'formant',
    label: 'LFO depth (A → B → A)',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.formant.lfoDepth,
    patch: (v) => ({ chain: { formant: { lfoDepth: v } } }),
  },
  {
    key: 'formant.mix',
    block: 'formant',
    label: 'Mix (dry → wet)',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.formant.mix,
    patch: (v) => ({ chain: { formant: { mix: v } } }),
  },
  {
    key: 'comb.frequency',
    block: 'comb',
    label: 'Comb pitch',
    min: 40,
    max: 2000,
    step: 1,
    scale: 'log',
    unit: 'hz',
    decimals: 0,
    get: (s) => s.chain.comb.frequencyHz,
    patch: (v) => ({ chain: { comb: { frequencyHz: Math.round(v) } } }),
  },
  {
    key: 'comb.feedback',
    block: 'comb',
    label: 'Feedback',
    min: -0.95,
    max: 0.95,
    step: 0.01,
    scale: 'linear',
    unit: 'none',
    decimals: 2,
    get: (s) => s.chain.comb.feedback,
    patch: (v) => ({ chain: { comb: { feedback: v } } }),
    format: (v) => signed(v, 2),
  },
  {
    key: 'comb.damping',
    block: 'comb',
    label: 'Damping',
    min: 0,
    max: 0.95,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.comb.damping,
    patch: (v) => ({ chain: { comb: { damping: v } } }),
  },
  {
    key: 'comb.mix',
    block: 'comb',
    label: 'Mix (dry → wet)',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.comb.mix,
    patch: (v) => ({ chain: { comb: { mix: v } } }),
  },
  {
    key: 'filter.cutoff',
    block: 'filter',
    label: 'Cutoff',
    min: 40,
    max: 12000,
    step: 1,
    scale: 'log',
    unit: 'hz',
    decimals: 1,
    get: (s) => s.chain.filter.cutoffHz,
    patch: (v) => ({ chain: { filter: { cutoffHz: Math.round(v) } } }),
  },
  {
    key: 'filter.resonance',
    block: 'filter',
    label: 'Resonance',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
    decimals: 0,
    get: (s) => s.chain.filter.resonance,
    patch: (v) => ({ chain: { filter: { resonance: v } } }),
  },
  {
    key: 'sub.crossover',
    block: 'sub',
    label: 'Crossover',
    min: MIN_CROSSOVER_HZ,
    max: MAX_CROSSOVER_HZ,
    step: 1,
    scale: 'log',
    unit: 'hz',
    decimals: 0,
    get: (s) => s.sub.crossoverHz,
    patch: (v) => ({ sub: { crossoverHz: Math.round(v) } }),
  },
  {
    key: 'sub.level',
    block: 'sub',
    label: 'Sine sub level',
    min: MIN_SUB_DB,
    max: 0,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
    decimals: 1,
    get: (s) => s.sub.subLevelDb,
    patch: (v) => ({ sub: { subLevelDb: v } }),
  },
  {
    key: 'output.level',
    block: 'output',
    label: 'Growl level',
    min: -40,
    max: 0,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
    decimals: 1,
    get: (s) => s.chain.levelDb,
    patch: (v) => ({ chain: { levelDb: v } }),
  },
]);

export function controlsFor(block: BlockId | 'output'): NumericControl[] {
  return CONTROLS.filter((c) => c.block === block);
}

export function control(key: string): NumericControl {
  const c = CONTROLS.find((x) => x.key === key);
  if (!c) throw new RangeError(`unknown control ${key}`);
  return c;
}

export function formatControl(
  c: NumericControl,
  v: number,
): string | undefined {
  return c.format?.(v);
}

export const DISTORTION_MODE_LABELS: Readonly<Record<DistortionMode, string>> =
  Object.freeze({
    soft: 'Soft clip',
    hard: 'Hard clip',
    sineFold: 'Sine fold',
    triangleFold: 'Triangle fold',
    crush: 'Bitcrush',
  });

export const COMB_MODE_LABELS: Readonly<Record<CombMode, string>> =
  Object.freeze({
    feedforward: 'Feed-forward',
    feedback: 'Feedback',
  });

// ------------------------------------------------------------------ presets

export interface GrowlPreset {
  id: string;
  label: string;
  /** What to listen for when you pick it. */
  listenFor: string;
  settings: GrowlSettings;
}

const base = {
  sine: bassPreset('sine').chain,
  fmGrowl: bassPreset('fm-growl').chain,
  folded: bassPreset('folded-growl').chain,
  talking: bassPreset('talking-growl').chain,
  comb: bassPreset('comb-metallic').chain,
};

/**
 * Settings for a block a preset does not use (it starts bypassed). With the chain's matched
 * bypass a bypassed block plays at the trim that matches it to its own "on" level, so an unused
 * block with strong settings would move the whole preset's level (a vowel filter on a sine would
 * pull it down by 24 dB) and keep moving it whenever the source changes. So unused blocks are
 * gentle: no drive, an open low-pass, a quarter-wet vowel filter and a 30%-wet comb. Switched on,
 * they are a subtle start you can push from there.
 */
export const UNUSED = Object.freeze({
  distortion: { mode: 'soft', driveDb: 0, bias: 0, outputDb: 0 },
  formant: {
    vowel: 4,
    vowelB: 0,
    morph: 0,
    lfoDepth: 0,
    count: 3,
    mix: 0.25,
    outputDb: 0,
  },
  comb: {
    mode: 'feedforward',
    frequencyHz: 220,
    feedback: 0.5,
    damping: 0.2,
    mix: 0.3,
    outputDb: 0,
  },
  filter: { cutoffHz: 20000, resonance: 0 },
} as const);

type StagedKey = 'distortion' | 'formant' | 'comb' | 'subLevelDb';

/**
 * Gain staging of what a preset leaves bypassed, so its matched-bypass trim is near 0 dB and it
 * does not move the preset's level: the output trims (outputDb) of the bypassed stages and the
 * sine sub's level of a bypassed sub split. Measured the graph's way (measureStageTrimDb, A1 held
 * 3 s; the sub split with estimateSubTrim); growl-safety.test.ts checks every bypassed block's
 * trim stays within ±STAGING_TOLERANCE_DB.
 */
export const STAGING: Readonly<
  Record<string, Partial<Record<StagedKey, number>>>
> = {
  'walk-sine': { distortion: 1.3, formant: 2.5, comb: 0.9, subLevelDb: -2.9 },
  'walk-fm': { distortion: -7.8, formant: 4.1, comb: 0.9, subLevelDb: -15.5 },
  'walk-drive': { formant: 4.1, comb: 0.9, subLevelDb: -8.1 },
  'walk-vowel': { comb: 0.9, subLevelDb: -29.9 },
  'walk-talk': { comb: 0.9, subLevelDb: -23.5 },
  'saw-open': { distortion: 1, formant: 2.4, comb: 1, subLevelDb: -5.1 },
  'saw-closed': { distortion: 1, formant: 2.4, comb: 1, subLevelDb: -4.8 },
  'saw-reso': { distortion: 1, formant: 2.4, comb: 1, subLevelDb: -5 },
  'fm-low': { distortion: 1, formant: 2.5, comb: 1.1, subLevelDb: -6.1 },
  'fm-high': { distortion: 0.9, formant: 1.9, comb: 0.9, subLevelDb: -7.5 },
  'fm-odd': { distortion: 0.7, formant: 0.8, comb: 0.9, subLevelDb: -14.2 },
  'fm-metal': { distortion: 0.9, formant: 2, comb: 1, subLevelDb: -7.1 },
  'fm-feedback': { distortion: 0.7, formant: 2.1, comb: 1, subLevelDb: -12.3 },
  'fm-bark': { formant: 2.3, comb: 0.9, subLevelDb: -6 },
  'dist-soft': { formant: 2.4, comb: 0.9, subLevelDb: -2.4 },
  'dist-hard': { formant: 2.4, comb: 0.9, subLevelDb: -2.3 },
  'dist-sinefold': { formant: 1.7, comb: 0.9, subLevelDb: -7.6 },
  'dist-trifold': { formant: 1.8, comb: 0.9, subLevelDb: -16.6 },
  'dist-bias': { formant: 1.7, comb: 0.8, subLevelDb: -7.5 },
  'dist-crush': { formant: 2.5, comb: 0.9, subLevelDb: -7.8 },
  'vowel-a': { comb: 0.9, subLevelDb: -36 },
  'vowel-i': { comb: 0.9, subLevelDb: -15.6 },
  'vowel-u': { comb: 0.9, subLevelDb: -17.6 },
  'vowel-talk': { comb: 0.9, subLevelDb: -23.5 },
  'comb-metal': { formant: 2.4, subLevelDb: -12.4 },
  'comb-ff': { formant: 2.4, subLevelDb: -12.8 },
  'comb-neg': { formant: 2.4, subLevelDb: -10.8 },
  'comb-talk': { subLevelDb: -24.9 },
  'wob-4': { comb: 0.9, subLevelDb: -23.5 },
  'wob-8': { comb: 0.9, subLevelDb: -23.7 },
  'wob-16': { comb: 0.9, subLevelDb: -23.4 },
  'wob-4t': { comb: 0.9, subLevelDb: -23.4 },
  'wob-8t': { comb: 0.9, subLevelDb: -23.4 },
  'wob-16t': { comb: 0.9, subLevelDb: -23.4 },
  'sub-full': { comb: 0.9 },
  'sub-split': { comb: 0.9 },
  'sub-only': { comb: 0.9 },
  'sub-low-split': { comb: 0.9 },
};
export const STAGING_TOLERANCE_DB = 1.5;

const ALL_OFF = {
  fm: true,
  distortion: true,
  formant: true,
  comb: true,
  filter: true,
} as const;

function preset(
  id: string,
  label: string,
  listenFor: string,
  p: Parameters<typeof makeSettings>[0],
  /** Bypassed stages that keep their own settings (meant to be switched on next). */
  keep: readonly BassStageId[] = [],
): GrowlPreset {
  const raw = sanitizeBassChain(p.chain);
  const staged = STAGING[id] ?? {};
  const chain: BassChainParams = { ...raw };
  for (const st of ['distortion', 'formant', 'comb', 'filter'] as const)
    if (raw.bypass[st] && !keep.includes(st))
      chain[st] = { ...raw[st], ...UNUSED[st] } as never;
  for (const st of ['distortion', 'formant', 'comb'] as const)
    if (staged[st] !== undefined)
      chain[st] = { ...chain[st], outputDb: staged[st] } as never;
  const sub =
    staged.subLevelDb !== undefined
      ? { ...p.sub, subLevelDb: staged.subLevelDb }
      : p.sub;
  return Object.freeze({
    id,
    label,
    listenFor,
    settings: makeSettings({ ...p, chain, sub }),
  });
}

/** The talking growl's FM source alone (ratio 2, index 3, feedback 0.3). */
const talkFm = { ...base.talking, bypass: { ...ALL_OFF, fm: false } };
/** The talking growl's FM source, driven and low-passed, before the vowel filter. */
const talkDriven = {
  ...base.talking,
  bypass: { ...ALL_OFF, fm: false, distortion: false, filter: false },
};
/** Sine source into the distortion only. */
const sineInto = (distortion: Partial<BassChainParams['distortion']>) => ({
  ...base.sine,
  distortion: { ...base.sine.distortion, ...distortion },
  bypass: { ...ALL_OFF, distortion: false },
  levelDb: -1.5,
});
/** A bare FM source. */
const fmOnly = (fm: Partial<BassChainParams['fm']>) => ({
  ...base.sine,
  fm: {
    ...base.sine.fm,
    indexEnv: { ...base.sine.fm.indexEnv, amount: 0 },
    levelDb: -4,
    ...fm,
  },
  bypass: { ...ALL_OFF, fm: false },
});
/** The talking growl with heavier, harder drive (for the sub section). */
const heavy = {
  ...base.talking,
  distortion: {
    ...base.talking.distortion,
    mode: 'hard' as const,
    driveDb: 18,
    outputDb: -3,
  },
};

export const PRESETS = {
  // the walk from a sine to a talking growl
  walkSine: preset(
    'walk-sine',
    '1. Sine',
    'One partial, the fundamental. Smooth, round and static: nothing to grab onto.',
    { chain: base.sine },
  ),
  walkFm: preset(
    'walk-fm',
    '2. + FM',
    'FM adds a row of harmonics: it buzzes like a square, because ratio 2 makes only odd harmonics.',
    { chain: talkFm },
    ['distortion', 'formant', 'filter'],
  ),
  walkDrive: preset(
    'walk-drive',
    '3. + drive',
    'Driving the FM tone into a soft clipper fills in more upper harmonics: thick and aggressive, but still static.',
    { chain: talkDriven },
    ['formant'],
  ),
  walkVowel: preset(
    'walk-vowel',
    '4. + vowel',
    'A fixed vowel filter carves peaks into those harmonics: the tone turns throaty, between "oo" and "ah".',
    {
      chain: {
        ...base.talking,
        formant: { ...base.talking.formant, lfoDepth: 0, morph: 0.6 },
      },
    },
  ),
  walkTalk: preset(
    'walk-talk',
    '5. Talking growl',
    'Now the vowel moves from "oo" to "ah" and back once per beat: the bass says "wow".',
    { chain: base.talking, lfo: '1/4' },
  ),

  // section 1: subtractive
  sawOpen: preset(
    'saw-open',
    'Saw-like, filter open',
    'A buzzy saw-like tone (FM with full feedback): bright, but the brightness never changes.',
    {
      chain: {
        ...fmOnly({ ratio: 1, index: 1.2, feedback: 1 }),
        filter: { cutoffHz: 8000, resonance: 0.1 },
        bypass: { ...ALL_OFF, fm: false, filter: false },
      },
    },
  ),
  sawClosed: preset(
    'saw-closed',
    'Filter closed',
    'The low-pass removes the top: darker and softer. Subtraction can only take harmonics away.',
    {
      chain: {
        ...fmOnly({ ratio: 1, index: 1.2, feedback: 1 }),
        filter: { cutoffHz: 300, resonance: 0.3 },
        bypass: { ...ALL_OFF, fm: false, filter: false },
      },
    },
  ),
  sawReso: preset(
    'saw-reso',
    'Filter closed, resonant',
    'Resonance adds a whistle at the cutoff, but it is still one peak sliding over the same harmonics.',
    {
      chain: {
        ...fmOnly({ ratio: 1, index: 1.2, feedback: 1 }),
        filter: { cutoffHz: 600, resonance: 0.7 },
        bypass: { ...ALL_OFF, fm: false, filter: false },
      },
    },
  ),

  // section 2: FM
  fmLow: preset(
    'fm-low',
    'Ratio 1, index 1',
    'A little FM: the sine gains a few harmonics and starts to sound like a soft saw.',
    { chain: fmOnly({ ratio: 1, index: 1 }) },
  ),
  fmHigh: preset(
    'fm-high',
    'Ratio 1, index 6',
    'A lot of FM: many harmonics, harsh and nasal.',
    { chain: fmOnly({ ratio: 1, index: 6 }) },
  ),
  fmOdd: preset(
    'fm-odd',
    'Ratio 2, index 3',
    'Ratio 2 puts the harmonics at odd multiples only: hollow, like a square.',
    { chain: fmOnly({ ratio: 2, index: 3 }) },
  ),
  fmMetal: preset(
    'fm-metal',
    'Ratio 1.41, index 3',
    'A ratio that is not a whole number makes partials that are not harmonics: clangy and metallic.',
    { chain: fmOnly({ ratio: 1.41, index: 3 }) },
  ),
  fmFeedback: preset(
    'fm-feedback',
    'Feedback 100%',
    'Feedback bends the modulator towards a saw, so the result is buzzier for the same index.',
    { chain: fmOnly({ ratio: 1, index: 2, feedback: 1 }) },
  ),
  fmBark: preset(
    'fm-bark',
    'Index envelope (bark)',
    'The index jumps up at each note and settles: every note barks, then calms down.',
    { chain: base.fmGrowl },
  ),

  // section 3: distortion as a tone generator
  distSoft: preset(
    'dist-soft',
    'Soft clip, 18 dB',
    'The sine is rounded into a near-square: odd harmonics, warm but dense.',
    { chain: sineInto({ mode: 'soft', driveDb: 18, outputDb: -3 }) },
  ),
  distHard: preset(
    'dist-hard',
    'Hard clip, 18 dB',
    'The tops are cut flat: brighter and harsher than the soft clip.',
    { chain: sineInto({ mode: 'hard', driveDb: 18, outputDb: -3 }) },
  ),
  distSineFold: preset(
    'dist-sinefold',
    'Sine fold, 2 folds',
    'The wave folds back on itself: a vocal, hollow buzz with harmonics high up.',
    {
      chain: {
        ...base.folded,
        distortion: { ...base.folded.distortion, bias: 0 },
      },
    },
  ),
  distTriFold: preset(
    'dist-trifold',
    'Triangle fold, 4 folds',
    'Sharp folds: a brighter, more aggressive buzz.',
    {
      chain: sineInto({
        mode: 'triangleFold',
        driveDb: 0,
        folds: 4,
        outputDb: -3,
      }),
    },
  ),
  distBias: preset(
    'dist-bias',
    'Fold + bias',
    'A lopsided fold adds even harmonics: a rounder, more "talky" tone.',
    {
      chain: sineInto({
        mode: 'sineFold',
        driveDb: 0,
        folds: 2,
        bias: 0.4,
        outputDb: -3,
      }),
    },
  ),
  distCrush: preset(
    'dist-crush',
    'Bitcrush, 4 bit, 3 kHz',
    'Steps in level and time: a gritty, digital fizz on top of the bass.',
    {
      chain: sineInto({
        mode: 'crush',
        driveDb: 0,
        bits: 4,
        downsampleHz: 3000,
        outputDb: -3,
      }),
    },
  ),

  // section 4: formant
  vowelA: preset(
    'vowel-a',
    'Vowel "a"',
    'An open "ah": the peaks sit around 730 and 1090 Hz.',
    {
      chain: {
        ...base.talking,
        formant: { ...base.talking.formant, vowel: 0, lfoDepth: 0, morph: 0 },
      },
    },
  ),
  vowelI: preset(
    'vowel-i',
    'Vowel "i"',
    'A thin "ee": a low first peak and a high second one.',
    {
      chain: {
        ...base.talking,
        formant: { ...base.talking.formant, vowel: 2, lfoDepth: 0, morph: 0 },
      },
    },
  ),
  vowelU: preset('vowel-u', 'Vowel "u"', 'A dark "oo": both peaks low.', {
    chain: {
      ...base.talking,
      formant: { ...base.talking.formant, vowel: 4, lfoDepth: 0, morph: 0 },
    },
  }),
  vowelTalk: preset(
    'vowel-talk',
    'Talking (LFO 1/4)',
    'The LFO moves "oo" → "ah" → "oo" every beat.',
    { chain: base.talking, lfo: '1/4' },
  ),

  // section 5: comb
  combMetal: preset(
    'comb-metal',
    'Feedback comb, 330 Hz',
    'A ringing pitch at 330 Hz sits over every note: metallic and robotic.',
    { chain: base.comb },
  ),
  combFf: preset(
    'comb-ff',
    'Feed-forward, 220 Hz',
    'No feedback: gentle peaks and notches, a hollow, phasey colour without the ring.',
    {
      chain: {
        ...base.comb,
        comb: {
          ...base.comb.comb,
          mode: 'feedforward',
          frequencyHz: 220,
          feedback: 0.9,
          mix: 1,
          outputDb: 3,
        },
      },
    },
  ),
  combNeg: preset(
    'comb-neg',
    'Negative feedback',
    'Negative feedback moves the peaks half a step: the ring sounds an octave lower and hollower.',
    {
      chain: { ...base.comb, comb: { ...base.comb.comb, feedback: -0.85 } },
    },
  ),
  combTalk: preset(
    'comb-talk',
    'Comb on the talking growl',
    'The comb adds a metallic edge on top of the vowel movement.',
    {
      chain: {
        ...base.talking,
        comb: {
          ...base.comb.comb,
          frequencyHz: 440,
          feedback: 0.7,
          mix: 0.5,
          outputDb: 3,
        },
        bypass: { ...base.talking.bypass, comb: false },
      },
      lfo: '1/4',
    },
  ),

  // section 6: tempo-synced wobble
  wob4: preset('wob-4', '1/4', 'One "wow" per beat: slow and heavy.', {
    chain: base.talking,
    lfo: '1/4',
  }),
  wob8: preset('wob-8', '1/8', 'Two per beat: the classic wobble.', {
    chain: base.talking,
    lfo: '1/8',
  }),
  wob16: preset('wob-16', '1/16', 'Four per beat: a fast, chattering growl.', {
    chain: base.talking,
    lfo: '1/16',
  }),
  wob4t: preset(
    'wob-4t',
    '1/4 triplet',
    'Three in the space of two beats: it rolls against the riff.',
    { chain: base.talking, lfo: '1/4T' },
  ),
  wob8t: preset(
    'wob-8t',
    '1/8 triplet',
    'Three per beat: a swung, galloping wobble.',
    { chain: base.talking, lfo: '1/8T' },
  ),
  wob16t: preset('wob-16t', '1/16 triplet', 'Six per beat: a fast flutter.', {
    chain: base.talking,
    lfo: '1/16T',
  }),

  // section 8: the sub
  subFull: preset(
    'sub-full',
    'Distortion on the full range',
    'The hard-driven growl includes its own lowest octave: the sub is gritty and its level jumps with the vowel.',
    { chain: heavy, lfo: '1/8' },
  ),
  subSplit: preset(
    'sub-split',
    'Split: clean sub + growl',
    'The growl above 120 Hz, a clean sine below: the low end holds still under the movement.',
    {
      chain: heavy,
      lfo: '1/8',
      sub: { bypass: false, crossoverHz: 120, subLevelDb: -9 },
    },
  ),
  subOnly: preset(
    'sub-only',
    'Sub alone',
    'Just the sine sub: steady, mono, the same on every vowel. (Matching is off here: there is no growl to compare it with.)',
    {
      chain: { ...heavy, levelDb: -40 },
      lfo: '1/8',
      sub: { bypass: false, crossoverHz: 120, subLevelDb: -9 },
      matching: false,
    },
  ),
  subLowSplit: preset(
    'sub-low-split',
    'Split at 70 Hz',
    "A low crossover leaves more of the growl's body: fuller, but the lowest notes get less clean sub.",
    {
      chain: heavy,
      lfo: '1/8',
      sub: { bypass: false, crossoverHz: 70, subLevelDb: -9 },
    },
  ),
} as const satisfies Record<string, GrowlPreset>;

export type PresetKey = keyof typeof PRESETS;
export const ALL_PRESETS: readonly GrowlPreset[] = Object.values(PRESETS);

export function presetById(id: string): GrowlPreset | undefined {
  return ALL_PRESETS.find((p) => p.id === id);
}

/** Every block bypassed, the source a plain sine: a starting point for the playground. */
export const INIT_SETTINGS: GrowlSettings = makeSettings({ chain: base.sine });
