/**
 * One glitch-demo configuration per lesson section: the panels that are open, the presets on
 * offer, the preset and source it starts on. Every demo plays the same chain (model.ts).
 */

import {
  type GlitchSettings,
  type LessonPreset,
  PRESETS,
  type SourceId,
  presetSettings,
} from './model';

export type Panel =
  | 'steps'
  | 'stutter'
  | 'reverse'
  | 'tape'
  | 'shuffle'
  | 'granular'
  | 'crush'
  | 'placement';

export const PANEL_ORDER: readonly Panel[] = [
  'steps',
  'stutter',
  'reverse',
  'tape',
  'shuffle',
  'granular',
  'crush',
  'placement',
];

export interface DemoConfig {
  title: string;
  panels: readonly Panel[];
  presets: readonly LessonPreset[];
  initial: LessonPreset;
  /** Source when the demo first renders (a preset's own source wins). */
  source: SourceId;
  /** Show the loudness-matching switch and the chain level. */
  advanced: boolean;
}

const P = PRESETS;

export const DEMO_CONFIGS = {
  candy: {
    title: 'Ear candy: a layer in the background',
    panels: ['placement'],
    presets: [P.candyBackground, P.candyTooLoud, P.candyTooBusy],
    initial: P.candyBackground,
    source: 'synths',
    advanced: false,
  },
  stutter: {
    title: 'Stutter and retrigger',
    panels: ['steps', 'stutter'],
    presets: [P.stutterBeat4, P.stutterRoll, P.stutterPitched, P.stutterEcho],
    initial: P.stutterBeat4,
    source: 'synths',
    advanced: false,
  },
  'reverse-tape': {
    title: 'Reverse and tape stop',
    panels: ['steps', 'reverse', 'tape'],
    presets: [P.reverseBeats, P.tapeStop, P.tapeStopSlow, P.tapeStart],
    initial: P.reverseBeats,
    source: 'synths',
    advanced: false,
  },
  shuffle: {
    title: 'Slice shuffle and micro-edits',
    panels: ['steps', 'shuffle'],
    presets: [P.shuffle, P.shuffleSwap, P.shuffleMicro],
    initial: P.shuffle,
    source: 'synths',
    advanced: false,
  },
  granular: {
    title: 'Granular synthesis',
    panels: ['granular'],
    presets: [
      P.granularCloud,
      P.granularBuzz,
      P.granularShimmer,
      P.granularSparse,
      P.granularFreeze,
    ],
    initial: P.granularCloud,
    source: 'synths',
    advanced: false,
  },
  'granular-bass': {
    title: 'Granular on a resampled growl',
    panels: ['steps', 'granular'],
    presets: [P.growlCloud, P.growlSparkle, P.growlFreeze, P.growlGlitch],
    initial: P.growlCloud,
    source: 'growl',
    advanced: false,
  },
  crush: {
    title: 'Bit and sample-rate reduction',
    panels: ['crush'],
    presets: [P.crush8, P.crush4, P.crushRate, P.crushStutter],
    initial: P.crush8,
    source: 'synths',
    advanced: false,
  },
  sequencer: {
    title: 'Sequencing glitches: a 16-step pattern',
    panels: ['steps', 'stutter', 'reverse', 'tape', 'shuffle', 'granular'],
    presets: [P.seqBlank, P.seqFill, P.seqEverything],
    initial: P.seqFill,
    source: 'synths',
    advanced: false,
  },
  placement: {
    title: 'Placing ear candy in a mix',
    panels: ['steps', 'placement'],
    presets: [P.placeLoud, P.placeTucked, P.placeAnswer],
    initial: P.placeLoud,
    source: 'synths',
    advanced: false,
  },
  playground: {
    title: 'Playground',
    panels: PANEL_ORDER,
    presets: [
      P.candyBackground,
      P.stutterRoll,
      P.tapeStop,
      P.shuffleMicro,
      P.granularShimmer,
      P.growlSparkle,
      P.growlGlitch,
      P.crushStutter,
      P.seqEverything,
      P.placeTucked,
    ],
    initial: P.seqEverything,
    source: 'synths',
    advanced: true,
  },
} as const satisfies Record<string, DemoConfig>;

export type DemoId = keyof typeof DEMO_CONFIGS;
export const DEMO_IDS = Object.keys(DEMO_CONFIGS) as DemoId[];

export function isDemoId(v: unknown): v is DemoId {
  return typeof v === 'string' && v in DEMO_CONFIGS;
}

export function initialSettings(id: DemoId): GlitchSettings {
  const cfg: DemoConfig = DEMO_CONFIGS[id];
  return presetSettings(cfg.initial, { source: cfg.source, matching: true });
}

/** Every preset the lesson uses, once each. */
export function lessonPresets(): LessonPreset[] {
  const seen = new Map<string, LessonPreset>();
  for (const id of DEMO_IDS)
    for (const p of (DEMO_CONFIGS[id] as DemoConfig).presets) seen.set(p.id, p);
  return [...seen.values()];
}
