/**
 * One configuration per demo on the vocal chain lesson page. Every demo plays the whole
 * chain; a stage section opens that stage's panel and bypasses the stages after it (in the
 * default order), so you hear the chain being built up one stage at a time.
 *
 * Order presets were checked offline with the real DSP cores on the dry lead vocal (see
 * the deep dive in "Why order matters"): each pair differs only in the order.
 */

import { DEFAULT_ORDER, type InsertStageId, type StageId } from './chain-plan';
import {
  type ChainPreset,
  type ChainSettings,
  type SettingsPatch,
  applySettings,
  bypassAfter,
  defaultSettings,
} from './model';

export interface DemoConfig {
  title: string;
  /** Stage panels shown open (controls, meter, "listen for"). */
  focus: StageId[];
  initial: SettingsPatch;
  presets: ChainPreset[];
  /** Show the up/down buttons that change the order. */
  reorder: boolean;
  /** Offer Song B's kick as a backing. */
  backingOption: boolean;
  /** Show the loudness matching switch. */
  matchingOption: boolean;
}

const ORDER = {
  deessFirst: [
    'cleanup',
    'deesser',
    'compressor',
    'saturation',
    'tone',
  ] as InsertStageId[],
  compFirst: [
    'cleanup',
    'compressor',
    'deesser',
    'saturation',
    'tone',
  ] as InsertStageId[],
  satBeforeComp: [
    'cleanup',
    'saturation',
    'compressor',
    'deesser',
    'tone',
  ] as InsertStageId[],
  satBeforeDeess: [
    'cleanup',
    'compressor',
    'saturation',
    'deesser',
    'tone',
  ] as InsertStageId[],
  toneBeforeComp: [
    'cleanup',
    'tone',
    'compressor',
    'deesser',
    'saturation',
  ] as InsertStageId[],
} as const;

const ORDER_BASE: SettingsPatch = {
  bypass: { ...bypassAfter('tone'), sends: true },
  params: { compressor: { makeupDb: 10 } },
};

const ORDER_PRESETS: ChainPreset[] = [
  {
    id: 'deess-then-comp',
    group: 'De-esser and compressor',
    label: 'De-esser → compressor',
    kind: 'order',
    settings: { order: ORDER.deessFirst },
    listenFor:
      'The de-esser meter barely moves: it sees the quiet, uncompressed vocal. Then the compressor adds 10 dB of makeup and the "s" sounds come up with everything else. Both orders are common in practice; when you move the de-esser, re-set its threshold for the level it now receives, rather than keeping the same number.',
  },
  {
    id: 'comp-then-deess',
    group: 'De-esser and compressor',
    label: 'Compressor → de-esser',
    kind: 'order',
    settings: { order: ORDER.compFirst },
    listenFor:
      'The same threshold, but the de-esser now hears the louder, compressed vocal, so its meter goes deeper and the "s" sounds come out softer. Both orders are common in practice; when you move the de-esser, re-set its threshold for the level it now receives, rather than keeping the same number.',
  },
  {
    id: 'sat-then-comp',
    group: 'Saturation and compressor',
    label: 'Saturation → compressor',
    kind: 'order',
    settings: {
      order: ORDER.satBeforeComp,
      params: { saturation: { driveDb: 22 } },
    },
    listenFor:
      'The grit comes and goes: loud words crunch, quiet words stay clean, because the saturator sees the raw level changes.',
  },
  {
    id: 'comp-then-sat',
    group: 'Saturation and compressor',
    label: 'Compressor → saturation',
    kind: 'order',
    settings: {
      order: ORDER.compFirst,
      params: { saturation: { driveDb: 22 } },
    },
    listenFor:
      'The grit is more even from word to word (and there is more of it), because the compressor has levelled and raised the vocal before it reaches the saturator.',
  },
  {
    id: 'boost-then-comp',
    group: 'EQ boost and compressor',
    label: 'Warmth boost → compressor',
    kind: 'order',
    settings: {
      order: ORDER.toneBeforeComp,
      bypass: { saturation: true },
      params: { tone: { warmthDb: 9 } },
    },
    listenFor:
      'Watch the compressor meter: it reduces more, because it reacts to the boosted low end. The boost partly gets squeezed back down.',
  },
  {
    id: 'comp-then-boost',
    group: 'EQ boost and compressor',
    label: 'Compressor → warmth boost',
    kind: 'order',
    settings: {
      order: ORDER.compFirst,
      bypass: { saturation: true },
      params: { tone: { warmthDb: 9 } },
    },
    listenFor:
      'The compressor works less (its meter is shallower) and the boost is applied after it, untouched. Same tone change, less compression.',
  },
  {
    id: 'deess-then-sat',
    group: 'Saturation and de-esser',
    label: 'De-esser → saturation',
    kind: 'order',
    settings: {
      order: ORDER.compFirst,
      params: { saturation: { driveDb: 24 }, tone: { airDb: 6 } },
    },
    listenFor:
      'The saturator adds bright harmonics after the de-esser, so nothing catches them. On this fairly dark vocal the difference is small: listen to the loudest "s" sounds.',
  },
  {
    id: 'sat-then-deess',
    group: 'Saturation and de-esser',
    label: 'Saturation → de-esser',
    kind: 'order',
    settings: {
      order: ORDER.satBeforeDeess,
      params: { saturation: { driveDb: 24 }, tone: { airDb: 6 } },
    },
    listenFor:
      'The de-esser now hears the saturated vocal, harmonics included, and trims them along with the "s" sounds. The loudest esses come out only about half a dB softer: listen closely.',
  },
];

export type DemoId =
  | 'overview'
  | 'cleanup'
  | 'compression'
  | 'deesser'
  | 'saturation'
  | 'tone'
  | 'sends'
  | 'order'
  | 'mistakes'
  | 'playground';

export const DEMO_CONFIGS: Record<DemoId, DemoConfig> = {
  overview: {
    title: 'The whole chain',
    focus: [],
    initial: {},
    reorder: false,
    backingOption: true,
    matchingOption: false,
    presets: [
      {
        id: 'full',
        label: 'Full chain',
        kind: 'starting-point',
        settings: {},
        listenFor:
          'Flip A/B: B is more even, a little brighter and thicker, and sits in a space. No single stage does all of that.',
      },
      {
        id: 'inserts-only',
        label: 'Inserts only (no sends)',
        kind: 'starting-point',
        settings: { bypass: { sends: true } },
        listenFor:
          'The same vocal without reverb and delay: closer and drier, but already more controlled than A.',
      },
      {
        id: 'eq-comp-only',
        label: 'Only EQ and compressor',
        kind: 'starting-point',
        settings: {
          bypass: {
            deesser: true,
            saturation: true,
            tone: true,
            sends: true,
          },
        },
        listenFor:
          'Just clean-up and levelling: the least you would usually do. Compare it with the full chain to hear what the other stages add.',
      },
    ],
  },
  cleanup: {
    title: 'Stage 1: clean-up EQ',
    focus: ['cleanup'],
    initial: { bypass: bypassAfter('cleanup') },
    reorder: false,
    backingOption: false,
    matchingOption: false,
    presets: [
      {
        id: 'start',
        label: 'Starting point',
        kind: 'starting-point',
        settings: {},
        listenFor:
          'A subtle change: a little less boom and box. Toggle the stage to hear it.',
      },
      {
        id: 'deeper',
        label: 'Deeper cut at 400 Hz',
        kind: 'starting-point',
        settings: { params: { cleanup: { mudHz: 400, mudDb: -6 } } },
        listenFor:
          'Less "cardboard box" in the voice. If it starts to sound hollow, the cut is too deep.',
      },
      {
        id: 'too-high',
        label: 'Break it: high-pass at 400 Hz',
        kind: 'break-it',
        settings: { params: { cleanup: { highpassHz: 400 } } },
        listenFor:
          'The voice turns thin and small, like a phone call: the high-pass is eating the body of the voice, not just rumble.',
      },
    ],
  },
  compression: {
    title: 'Stage 2: compressor',
    focus: ['compressor'],
    initial: { bypass: bypassAfter('compressor') },
    reorder: false,
    backingOption: false,
    matchingOption: false,
    presets: [
      {
        id: 'gentle',
        label: 'Gentle levelling',
        kind: 'starting-point',
        settings: {
          params: { compressor: { thresholdDb: -33, ratio: 3, makeupDb: 5 } },
        },
        listenFor:
          '2 to 6 dB on the meter: loud words come down a little, nothing sounds squeezed.',
      },
      {
        id: 'firm',
        label: 'Firm and upfront',
        kind: 'starting-point',
        settings: {
          params: { compressor: { thresholdDb: -38, ratio: 6, makeupDb: 10 } },
        },
        listenFor:
          'Every word at nearly the same level, breaths and mouth noises louder: a "radio" vocal.',
      },
      {
        id: 'squashed',
        label: 'Break it: squashed',
        kind: 'break-it',
        settings: {
          params: { compressor: { thresholdDb: -50, ratio: 20, makeupDb: 18 } },
        },
        listenFor:
          'Flat and lifeless, with the breaths and room noise pulled up between words.',
      },
    ],
  },
  deesser: {
    title: 'Stage 3: de-esser',
    focus: ['deesser'],
    initial: { bypass: bypassAfter('deesser') },
    reorder: false,
    backingOption: false,
    matchingOption: false,
    presets: [
      {
        id: 'start',
        label: 'Starting point',
        kind: 'starting-point',
        settings: {},
        listenFor:
          'The meter only moves on "s", "t" and "sh" sounds; the vowels are untouched.',
      },
      {
        id: 'listen',
        label: 'Listen to the detector',
        kind: 'starting-point',
        settings: { params: { deesser: { listen: true } } },
        listenFor:
          'Only the hiss the de-esser listens to. Move the frequency until the "s" sounds are loudest here.',
      },
      {
        id: 'lisp',
        label: 'Break it: lisp',
        kind: 'break-it',
        settings: {
          params: { deesser: { thresholdDb: -64, frequencyHz: 3000 } },
        },
        listenFor:
          'Dull, lispy "s" sounds and a duller voice overall: the band is too low and the threshold too deep.',
      },
    ],
  },
  saturation: {
    title: 'Stage 4: saturation',
    focus: ['saturation'],
    initial: { bypass: bypassAfter('saturation') },
    reorder: false,
    backingOption: false,
    matchingOption: false,
    presets: [
      {
        id: 'subtle',
        label: 'Subtle',
        kind: 'starting-point',
        settings: { params: { saturation: { driveDb: 12, curve: 'tanh' } } },
        listenFor:
          'Hard to hear on its own: toggle the stage several times and listen to the loudest words.',
      },
      {
        id: 'asym',
        label: 'Asymmetric, 18 dB',
        kind: 'starting-point',
        settings: { params: { saturation: { driveDb: 18, curve: 'asym' } } },
        listenFor:
          'A thicker, rounder edge: the asymmetric curve adds even harmonics as well as odd ones.',
      },
      {
        id: 'crunch',
        label: 'Break it: 24 dB',
        kind: 'break-it',
        settings: { params: { saturation: { driveDb: 24, curve: 'tanh' } } },
        listenFor:
          'Obvious distortion on every loud word: past this point it stops being colour and becomes an effect.',
      },
    ],
  },
  tone: {
    title: 'Stage 5: tone EQ',
    focus: ['tone'],
    initial: { bypass: bypassAfter('tone') },
    reorder: false,
    backingOption: false,
    matchingOption: false,
    presets: [
      {
        id: 'bright',
        label: 'Bright and forward',
        kind: 'starting-point',
        settings: {
          params: { tone: { warmthDb: 0, presenceDb: 4, airDb: 4 } },
        },
        listenFor:
          'The voice steps forward and opens up at the top, at matched loudness.',
      },
      {
        id: 'warm',
        label: 'Warm',
        kind: 'starting-point',
        settings: {
          params: { tone: { warmthDb: 4, presenceDb: 0, airDb: 0 } },
        },
        listenFor: 'A fuller, rounder voice that sits further back.',
      },
      {
        id: 'harsh',
        label: 'Break it: harsh',
        kind: 'break-it',
        settings: {
          params: { tone: { warmthDb: 0, presenceDb: 12, airDb: 12 } },
        },
        listenFor:
          'Piercing and hissy, and the "s" sounds jump out: the boosts undo the de-esser\'s work.',
      },
    ],
  },
  sends: {
    title: 'Stage 6: reverb and delay sends',
    focus: ['sends'],
    initial: {},
    reorder: false,
    backingOption: true,
    matchingOption: false,
    presets: [
      {
        id: 'ducked',
        label: 'Ducked space',
        kind: 'starting-point',
        settings: {
          params: { sends: { reverbDb: -18, delayDb: -22, duck: true } },
        },
        listenFor:
          'The echoes and the room bloom in the gaps between phrases and back off while the voice sings.',
      },
      {
        id: 'no-duck',
        label: 'Same, no ducking',
        kind: 'starting-point',
        settings: {
          params: { sends: { reverbDb: -18, delayDb: -22, duck: false } },
        },
        listenFor:
          'The same levels, but the reverb and the echoes now sit on top of the words and blur them.',
      },
      {
        id: 'washed',
        label: 'Break it: washed out',
        kind: 'break-it',
        settings: {
          params: { sends: { reverbDb: -6, delayDb: -8, duck: false } },
        },
        listenFor:
          'The voice drowns in its own echoes and moves far away: the words are hard to follow.',
      },
    ],
  },
  order: {
    title: 'Same stages, different order',
    focus: ['compressor', 'deesser', 'saturation', 'tone'],
    initial: ORDER_BASE,
    reorder: true,
    backingOption: false,
    matchingOption: false,
    presets: ORDER_PRESETS,
  },
  mistakes: {
    title: 'Common mistakes',
    focus: [],
    initial: {},
    reorder: false,
    backingOption: false,
    matchingOption: true,
    presets: [
      {
        id: 'louder-wins',
        label: 'Break it: louder wins',
        kind: 'break-it',
        settings: {
          matching: false,
          params: { compressor: { makeupDb: 14 }, tone: { presenceDb: 6 } },
        },
        listenFor:
          'Matching is off, so B is simply louder and sounds "better". Turn matching back on and judge again.',
      },
      {
        id: 'everything',
        label: 'Break it: too much of everything',
        kind: 'break-it',
        settings: {
          params: {
            compressor: { thresholdDb: -46, ratio: 12, makeupDb: 16 },
            saturation: { driveDb: 24, curve: 'tanh' },
            tone: { warmthDb: 6, presenceDb: 10, airDb: 10 },
          },
          bypass: { deesser: true },
        },
        listenFor:
          'Flat, gritty and harsh at once. Each move was "a bit more"; together they bury the performance.',
      },
      {
        id: 'thin',
        label: 'Break it: thin',
        kind: 'break-it',
        settings: { params: { cleanup: { highpassHz: 400, mudDb: -12 } } },
        listenFor:
          'Clean-up gone too far: no body left, and no later boost brings it back convincingly.',
      },
      {
        id: 'lisp',
        label: 'Break it: lisp',
        kind: 'break-it',
        settings: {
          params: { deesser: { thresholdDb: -64, frequencyHz: 3000 } },
        },
        listenFor: 'Over-de-essed: dull "s" sounds and a muffled top end.',
      },
      {
        id: 'washed',
        label: 'Break it: washed out',
        kind: 'break-it',
        settings: {
          params: { sends: { reverbDb: -6, delayDb: -8, duck: false } },
        },
        listenFor:
          'Sends too loud and not ducked: the space is louder than the voice.',
      },
    ],
  },
  playground: {
    title: 'Vocal chain playground',
    focus: ['cleanup', 'compressor', 'deesser', 'saturation', 'tone', 'sends'],
    initial: {},
    reorder: true,
    backingOption: true,
    matchingOption: true,
    presets: [
      {
        id: 'default',
        label: 'Default chain',
        kind: 'starting-point',
        settings: { order: [...DEFAULT_ORDER] },
        listenFor:
          'The starting chain: clean-up, compressor, de-esser, saturation, tone, then the sends.',
      },
      {
        id: 'all-off',
        label: 'Everything bypassed',
        kind: 'starting-point',
        settings: {
          bypass: {
            cleanup: true,
            compressor: true,
            deesser: true,
            saturation: true,
            tone: true,
            sends: true,
          },
        },
        listenFor:
          'B now equals A. Switch stages back on one at a time, in any order you like.',
      },
    ],
  },
};

export function isDemoId(v: unknown): v is DemoId {
  return typeof v === 'string' && Object.hasOwn(DEMO_CONFIGS, v);
}

/** The demo's starting settings: the defaults with its `initial` patch applied. */
export function initialSettings(id: DemoId): ChainSettings {
  return applySettings(defaultSettings(), DEMO_CONFIGS[id].initial);
}
