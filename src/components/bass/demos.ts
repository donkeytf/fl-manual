/**
 * One growl-builder configuration per lesson section: which blocks are open, which block the
 * A/B compares, the presets on offer and where it starts. The resampling section has its own
 * demo (resample.ts / ResampleDemo.tsx).
 */

import {
  ALL_PRESETS,
  type BlockId,
  type GrowlPreset,
  type GrowlSettings,
  PRESETS,
} from './model';

export interface PresetGroup {
  label: string | null;
  presets: readonly GrowlPreset[];
}

export interface DemoConfig {
  title: string;
  /** Blocks whose controls are open in this demo (the strip always shows every block). */
  focus: readonly BlockId[];
  /** The block the A/B button compares (A = bypassed, B = on). */
  compare: BlockId;
  groups: readonly PresetGroup[];
  /** Preset loaded when the demo first renders. */
  initial: string;
  /** Show the growl level control and the loudness-matching switch. */
  advanced: boolean;
}

const P = PRESETS;
const group = (
  label: string | null,
  ...presets: GrowlPreset[]
): PresetGroup => ({
  label,
  presets,
});

export const DEMO_CONFIGS = {
  subtractive: {
    title: 'Subtractive only: a filter can just take away',
    focus: ['filter'],
    compare: 'filter',
    groups: [
      group(null, P.sawOpen, P.sawClosed, P.sawReso),
      group('Where this lesson goes', P.walkTalk),
    ],
    initial: P.sawOpen.id,
    advanced: false,
  },
  fm: {
    title: 'FM: harmonics from a pair of sines',
    focus: ['fm'],
    compare: 'fm',
    groups: [
      group(
        null,
        P.walkSine,
        P.fmLow,
        P.fmHigh,
        P.fmOdd,
        P.fmMetal,
        P.fmFeedback,
        P.fmBark,
      ),
    ],
    initial: P.fmLow.id,
    advanced: false,
  },
  distortion: {
    title: 'Distortion and folding as the tone source',
    focus: ['distortion'],
    compare: 'distortion',
    groups: [
      group('Clipping', P.distSoft, P.distHard),
      group('Folding', P.distSineFold, P.distTriFold, P.distBias),
      group('Crushing', P.distCrush),
    ],
    initial: P.distSoft.id,
    advanced: false,
  },
  formant: {
    title: 'The vowel filter: making the bass talk',
    focus: ['formant'],
    compare: 'formant',
    groups: [group(null, P.vowelU, P.vowelA, P.vowelI, P.vowelTalk)],
    initial: P.vowelU.id,
    advanced: false,
  },
  comb: {
    title: 'The comb filter: metallic tones',
    focus: ['comb'],
    compare: 'comb',
    groups: [group(null, P.combMetal, P.combFf, P.combNeg, P.combTalk)],
    initial: P.combMetal.id,
    advanced: false,
  },
  wobble: {
    title: 'Tempo-synced movement at 140 bpm',
    focus: ['formant'],
    compare: 'formant',
    groups: [
      group('Straight', P.wob4, P.wob8, P.wob16),
      group('Triplet', P.wob4t, P.wob8t, P.wob16t),
    ],
    initial: P.wob8.id,
    advanced: false,
  },
  sub: {
    title: 'Keeping the sub clean',
    focus: ['sub', 'distortion'],
    compare: 'sub',
    groups: [group(null, P.subFull, P.subSplit, P.subOnly, P.subLowSplit)],
    initial: P.subFull.id,
    advanced: false,
  },
  playground: {
    title: 'Growl builder: everything',
    focus: ['fm', 'distortion', 'formant', 'comb', 'filter', 'sub'],
    compare: 'formant',
    groups: [
      group(
        'From a sine to a talking growl',
        P.walkSine,
        P.walkFm,
        P.walkDrive,
        P.walkVowel,
        P.walkTalk,
      ),
      group(
        'More',
        P.fmBark,
        P.distSineFold,
        P.distCrush,
        P.combTalk,
        P.wob16t,
        P.subSplit,
      ),
    ],
    initial: P.walkSine.id,
    advanced: true,
  },
} as const satisfies Record<string, DemoConfig>;

export type DemoId = keyof typeof DEMO_CONFIGS;

export function isDemoId(v: string): v is DemoId {
  return Object.hasOwn(DEMO_CONFIGS, v);
}

export function demoPresets(id: DemoId): GrowlPreset[] {
  return DEMO_CONFIGS[id].groups.flatMap((g) => [...g.presets]);
}

export function initialSettings(id: DemoId): GrowlSettings {
  const p = ALL_PRESETS.find((x) => x.id === DEMO_CONFIGS[id].initial);
  if (!p) throw new Error(`demo ${id}: unknown initial preset`);
  return p.settings;
}
