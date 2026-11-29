/**
 * Configuration of every demo in the multiband compression lesson
 * (src/content/docs/concepts/multiband-compression.mdx).
 *
 * Each section reveals only its own control(s); the rest is fixed here and listed under
 * the demo. Every demo plays Song A only (drums, bass and the wet synths, 140 bpm), on
 * its own or as the three-stem mix. Song B is never used (spec.md section 6).
 *
 * Presets are applied on top of the current settings, so each preset states every value
 * it depends on (solo flags included). "Break it" presets always carry a `listenFor`
 * caption, and multiband-safety.test.ts renders every preset through the real band
 * splitter maths, compressor core and safety limiter to prove the −1 dBFS ceiling holds.
 *
 * Levels for reference (public/audio/manifest.json): drums peak about −6 dBFS, bass
 * −5.4, synths −6.0. The three-stem mix peaks higher than any one stem.
 */

import type {
  BandSettings,
  MbControlKey,
  MbPatch,
  MbPreset,
  SourceId,
} from './model';

export type VisualKey = 'response' | 'history' | 'meters';

export type DemoId =
  | 'mb-why'
  | 'mb-crossovers'
  | 'mb-threshold-ratio'
  | 'mb-timing'
  | 'mb-break'
  | 'mb-when-not'
  | 'mb-playground';

export interface DemoConfig {
  title: string;
  source: SourceId;
  /** Sources the reader may switch between (always includes `source`). */
  sources: SourceId[];
  controls: MbControlKey[];
  visuals: VisualKey[];
  initial: MbPatch;
  presets: MbPreset[];
}

const ALL_SOURCES: SourceId[] = [
  'mix',
  'drums_140',
  'bass_140',
  'synths_140_wet',
];

/** Solo exactly one band (or none with -1), clearing every mute. */
export function soloOnly(band: number): MbPatch['bands'] {
  const b = (k: number): Partial<BandSettings> => ({
    solo: k === band,
    muted: false,
  });
  return [b(0), b(1), b(2)];
}

const NO_SOLO = soloOnly(-1);

/** The "why multiband" demo's settings, shared by its single and multi presets. */
const WHY_COMP = {
  thresholdDb: -16,
  ratio: 4,
  attackMs: 5,
  releaseMs: 200,
  makeupDb: 0,
};

/** Thresholds and ratio of the timing demo, restored by its normal presets. */
const TIMING_LEVELS: Partial<BandSettings>[] = [
  { thresholdDb: -20, ratio: 4 },
  { thresholdDb: -22, ratio: 4 },
  { thresholdDb: -26, ratio: 4 },
];

function timing(
  t: [number, number][],
): [Partial<BandSettings>, Partial<BandSettings>, Partial<BandSettings>] {
  const b = (k: number): Partial<BandSettings> => ({
    ...TIMING_LEVELS[k],
    attackMs: t[k][0],
    releaseMs: t[k][1],
  });
  return [b(0), b(1), b(2)];
}

const SAME_TIMING: [number, number][] = [
  [10, 120],
  [10, 120],
  [10, 120],
];

/** Gentle, band-appropriate settings: slow lows, fast highs, a few dB of reduction each. */
const SANE_BANDS: [
  Partial<BandSettings>,
  Partial<BandSettings>,
  Partial<BandSettings>,
] = [
  { thresholdDb: -20, ratio: 2.5, attackMs: 30, releaseMs: 250, makeupDb: 0 },
  { thresholdDb: -20, ratio: 2, attackMs: 10, releaseMs: 120, makeupDb: 0 },
  { thresholdDb: -24, ratio: 2.5, attackMs: 2, releaseMs: 50, makeupDb: 0 },
];

export const DEMO_CONFIGS: Record<DemoId, DemoConfig> = {
  'mb-why': {
    title: 'Why multiband: one compressor versus three',
    source: 'mix',
    sources: ['mix'],
    controls: ['mode'],
    visuals: ['history', 'meters'],
    initial: {
      mode: 'single',
      everywhere: WHY_COMP,
    },
    presets: [
      {
        id: 'single',
        label: 'One compressor on the mix',
        listenFor:
          'Every kick pulls the whole mix down, synths and hi-hats included: all the lines in the history move together.',
        patch: { mode: 'single', everywhere: WHY_COMP },
      },
      {
        id: 'multi',
        label: 'Three bands, same settings',
        listenFor:
          'The kick now only pushes the low band down. The synths and hi-hats keep their level, so the mix stops ducking on every beat.',
        patch: { mode: 'multi', bands: NO_SOLO, everywhere: WHY_COMP },
      },
      {
        id: 'pump',
        kind: 'break-it',
        label: 'Break it: one compressor, slammed',
        listenFor:
          'The whole mix breathes to the kick: every hit drags the synths and hi-hats down, and they swell back up before the next one.',
        patch: {
          mode: 'single',
          everywhere: {
            thresholdDb: -36,
            ratio: 10,
            attackMs: 2,
            releaseMs: 400,
          },
        },
      },
    ],
  },

  'mb-crossovers': {
    title: 'Crossovers: split the sound, then add it back up',
    source: 'mix',
    sources: ALL_SOURCES,
    controls: ['crossovers', 'soloMute'],
    visuals: ['response'],
    initial: {
      mode: 'multi',
      everywhere: { ratio: 1, makeupDb: 0 },
    },
    presets: [
      {
        id: 'low',
        label: 'Solo the low band',
        listenFor:
          'Only the kick and the bottom of the bass: everything above the first crossover is gone.',
        patch: { bands: soloOnly(0) },
      },
      {
        id: 'mid',
        label: 'Solo the mid band',
        listenFor:
          'The body of the synths and the snare, with neither the boom nor the sizzle.',
        patch: { bands: soloOnly(1) },
      },
      {
        id: 'high',
        label: 'Solo the high band',
        listenFor:
          'Hi-hats, the snare crack and the air of the synths and reverb.',
        patch: { bands: soloOnly(2) },
      },
      {
        id: 'all',
        label: 'All three bands (the sum)',
        listenFor:
          'Back to the full sound. Flip A/B: with all bands on and no compression, the sum sounds the same as the original.',
        patch: { bands: NO_SOLO },
      },
      {
        id: 'mute-mid',
        label: 'Mute the mid band',
        listenFor:
          'A hole in the middle: boom and sizzle with nothing connecting them.',
        patch: {
          bands: [
            { solo: false, muted: false },
            { solo: false, muted: true },
            { solo: false, muted: false },
          ],
        },
      },
    ],
  },

  'mb-threshold-ratio': {
    title: 'Per-band threshold and ratio',
    source: 'mix',
    sources: ALL_SOURCES,
    controls: ['thresholdDb', 'ratio'],
    visuals: ['meters', 'response'],
    initial: {
      mode: 'multi',
      everywhere: {
        thresholdDb: -24,
        ratio: 1,
        attackMs: 10,
        releaseMs: 120,
        makeupDb: 0,
      },
    },
    presets: [
      {
        id: 'tame-lows',
        label: 'Tame the lows only',
        listenFor:
          'The kick and bass sit at a steadier level; the synths and hi-hats are untouched (their meters stay at 0).',
        patch: {
          bands: [
            { thresholdDb: -20, ratio: 3 },
            { thresholdDb: -24, ratio: 1 },
            { thresholdDb: -24, ratio: 1 },
          ],
        },
      },
      {
        id: 'tame-highs',
        label: 'Tame the highs only',
        listenFor:
          'The top of the mix comes down a few dB, with its loudest moments held back the most, while the low end keeps its punch.',
        patch: {
          bands: [
            { thresholdDb: -24, ratio: 1 },
            { thresholdDb: -24, ratio: 1 },
            { thresholdDb: -26, ratio: 4 },
          ],
        },
      },
      {
        id: 'gentle',
        label: 'Gentle on every band (2:1)',
        listenFor:
          'A little control everywhere: each band only reacts to its own loud moments, so nothing ducks anything else.',
        patch: {
          bands: [
            { thresholdDb: -20, ratio: 2 },
            { thresholdDb: -22, ratio: 2 },
            { thresholdDb: -28, ratio: 2 },
          ],
        },
      },
      {
        id: 'crush-mids',
        kind: 'break-it',
        label: 'Break it: crush the mids',
        listenFor:
          'The middle of the mix goes flat and falls back: the synths lose their movement and the mix sounds hollow, as if the mids had been scooped out with an EQ.',
        patch: {
          bands: [
            { thresholdDb: -24, ratio: 1 },
            { thresholdDb: -50, ratio: 20 },
            { thresholdDb: -24, ratio: 1 },
          ],
        },
      },
    ],
  },

  'mb-timing': {
    title: 'Per-band timing: slow lows, fast highs',
    source: 'mix',
    sources: ALL_SOURCES,
    controls: ['attackMs', 'releaseMs'],
    visuals: ['history', 'meters'],
    initial: {
      mode: 'multi',
      bands: timing(SAME_TIMING),
    },
    presets: [
      {
        id: 'same',
        label: 'Same timing everywhere (10 ms / 120 ms)',
        listenFor:
          'A reasonable middle ground, but the low band lets go a bit quickly for the bass and the high band holds on longer than the hi-hats need.',
        patch: {
          bands: timing(SAME_TIMING),
        },
      },
      {
        id: 'sensible',
        label: 'Slow lows, fast highs',
        listenFor:
          'The low band moves smoothly with the groove, without wobble, and the high band catches each hi-hat and lets go before the next one.',
        patch: {
          bands: timing([
            [30, 250],
            [10, 120],
            [2, 40],
          ]),
        },
      },
      {
        id: 'fast-lows',
        kind: 'break-it',
        label: 'Break it: fast lows (bass)',
        source: 'bass_140',
        listenFor:
          "The bass turns fuzzy and grainy: the low band's gain is fast enough to follow each cycle of the note, which is distortion.",
        patch: {
          bands: [
            { thresholdDb: -34, ratio: 10, attackMs: 0.3, releaseMs: 8 },
            timing(SAME_TIMING)[1],
            timing(SAME_TIMING)[2],
          ],
        },
      },
      {
        id: 'slow-highs',
        kind: 'break-it',
        label: 'Break it: slow highs',
        listenFor:
          'The loudest hi-hats push the high band down and it never comes back up: the top of the mix sounds dull and stuck.',
        patch: {
          bands: [
            timing(SAME_TIMING)[0],
            timing(SAME_TIMING)[1],
            { thresholdDb: -30, ratio: 4, attackMs: 50, releaseMs: 3000 },
          ],
        },
      },
    ],
  },

  'mb-break': {
    title: 'Break it: over-compression and crossover artefacts',
    source: 'mix',
    sources: ALL_SOURCES,
    controls: [
      'crossovers',
      'thresholdDb',
      'ratio',
      'attackMs',
      'releaseMs',
      'makeupDb',
    ],
    visuals: ['meters', 'response', 'history'],
    initial: {
      mode: 'multi',
      crossovers: [150, 2500],
      bands: SANE_BANDS,
    },
    presets: [
      {
        id: 'sane',
        label: 'Back to a sane setting',
        listenFor:
          'Gentle, band-appropriate settings: a few dB of reduction per band and no obvious side effects.',
        patch: {
          crossovers: [150, 2500],
          bands: SANE_BANDS,
        },
      },
      {
        id: 'squash',
        kind: 'break-it',
        label: 'Break it: every band squashed',
        listenFor:
          'Flat and lifeless: the hi-hats and reverb tails come up to the level of the kick, and nothing has any punch left. Turn matching off in the playground to hear how loud this really is.',
        patch: {
          allBands: {
            thresholdDb: -48,
            ratio: 20,
            attackMs: 1,
            releaseMs: 60,
            makeupDb: 12,
          },
        },
      },
      {
        id: 'split-bass',
        kind: 'break-it',
        label: 'Break it: crossover through the bass',
        source: 'bass_140',
        listenFor:
          'The bass notes change tone as they play: the bottom of each note is squashed while its upper part is not, so the note wobbles between boomy and thin.',
        patch: {
          crossovers: [100, 2500],
          bands: [
            {
              thresholdDb: -40,
              ratio: 10,
              attackMs: 1,
              releaseMs: 40,
              makeupDb: 0,
            },
            { ratio: 1, makeupDb: 0 },
            { ratio: 1, makeupDb: 0 },
          ],
        },
      },
      {
        id: 'seesaw',
        kind: 'break-it',
        label: 'Break it: tonal seesaw',
        listenFor:
          'The tone moves with the beat: on each kick the whole low end is pulled down and the mix turns thin, then it swells back up and turns boomy before the next kick. Multiband compression is a moving EQ, and here it moves far too much.',
        patch: {
          crossovers: [150, 2500],
          bands: [
            {
              thresholdDb: -30,
              ratio: 10,
              attackMs: 2,
              releaseMs: 300,
              makeupDb: 8,
            },
            { ratio: 1, makeupDb: 0 },
            { ratio: 1, makeupDb: 0 },
          ],
        },
      },
    ],
  },

  'mb-when-not': {
    title: 'When not to use it',
    source: 'drums_140',
    sources: ['drums_140', 'mix', 'synths_140_wet'],
    controls: ['mode'],
    visuals: ['history', 'meters', 'response'],
    initial: {
      mode: 'single',
      everywhere: {
        thresholdDb: -24,
        ratio: 2,
        attackMs: 20,
        releaseMs: 150,
        makeupDb: 0,
      },
    },
    presets: [
      {
        id: 'single-glue',
        label: 'One compressor on the drums',
        source: 'drums_140',
        listenFor:
          'Gentle glue: the whole kit moves together, so the balance inside each hit stays as it was.',
        patch: {
          mode: 'single',
          everywhere: {
            thresholdDb: -24,
            ratio: 2,
            attackMs: 20,
            releaseMs: 150,
          },
        },
      },
      {
        id: 'multi-glue',
        label: 'Same settings, three bands',
        source: 'drums_140',
        listenFor:
          "The kit's internal balance shifts: the kick, the snare body and the cymbals are now compressed separately. Nothing was wrong before, so the split only adds side effects.",
        patch: {
          mode: 'multi',
          bands: NO_SOLO,
          everywhere: {
            thresholdDb: -24,
            ratio: 2,
            attackMs: 20,
            releaseMs: 150,
          },
        },
      },
      {
        id: 'static',
        kind: 'break-it',
        label: 'Break it: an EQ in disguise',
        source: 'mix',
        listenFor:
          'The low band sits about 4 to 5 dB down all the time and hardly moves (watch its line in the history). That is a static cut: a low shelf EQ does the same job with no pumping or timing to get wrong.',
        patch: {
          mode: 'multi',
          bands: [
            {
              thresholdDb: -24,
              ratio: 1.5,
              attackMs: 50,
              releaseMs: 1500,
              makeupDb: 0,
              solo: false,
              muted: false,
            },
            { ratio: 1, makeupDb: 0, solo: false, muted: false },
            { ratio: 1, makeupDb: 0, solo: false, muted: false },
          ],
        },
      },
    ],
  },

  'mb-playground': {
    title: 'Playground: a three-band compressor',
    source: 'mix',
    sources: ALL_SOURCES,
    controls: [
      'mode',
      'crossovers',
      'soloMute',
      'thresholdDb',
      'ratio',
      'attackMs',
      'releaseMs',
      'makeupDb',
      'matching',
    ],
    visuals: ['meters', 'response', 'history'],
    initial: {
      mode: 'multi',
      crossovers: [150, 2500],
      bands: SANE_BANDS,
      single: { thresholdDb: -24, ratio: 2, attackMs: 20, releaseMs: 150 },
    },
    presets: [
      {
        id: 'glue',
        label: 'Mix glue',
        listenFor:
          'A few dB of reduction at most in each band: the mix holds together without anything audibly ducking.',
        patch: {
          mode: 'multi',
          crossovers: [150, 2500],
          bands: [
            {
              thresholdDb: -20,
              ratio: 1.5,
              attackMs: 30,
              releaseMs: 250,
              makeupDb: 0,
              solo: false,
              muted: false,
            },
            {
              thresholdDb: -20,
              ratio: 1.5,
              attackMs: 15,
              releaseMs: 150,
              makeupDb: 0,
              solo: false,
              muted: false,
            },
            {
              thresholdDb: -24,
              ratio: 1.5,
              attackMs: 3,
              releaseMs: 60,
              makeupDb: 0,
              solo: false,
              muted: false,
            },
          ],
        },
      },
      {
        id: 'steady-lows',
        label: 'Steady low end',
        listenFor:
          'Kick and bass at a more even level, with the mid and high bands left alone.',
        patch: {
          mode: 'multi',
          crossovers: [120, 2500],
          bands: [
            {
              thresholdDb: -22,
              ratio: 4,
              attackMs: 30,
              releaseMs: 200,
              makeupDb: 0,
              solo: false,
              muted: false,
            },
            { ratio: 1, makeupDb: 0, solo: false, muted: false },
            { ratio: 1, makeupDb: 0, solo: false, muted: false },
          ],
        },
      },
      {
        id: 'soft-top',
        label: 'Softer top end',
        listenFor:
          'The hi-hats and bright synth peaks are held back a little, so the top is smoother without being darker.',
        patch: {
          mode: 'multi',
          crossovers: [150, 4000],
          bands: [
            { ratio: 1, makeupDb: 0, solo: false, muted: false },
            { ratio: 1, makeupDb: 0, solo: false, muted: false },
            {
              thresholdDb: -26,
              ratio: 3,
              attackMs: 1,
              releaseMs: 40,
              makeupDb: 0,
              solo: false,
              muted: false,
            },
          ],
        },
      },
      {
        id: 'all-wrong',
        kind: 'break-it',
        label: 'Break it: everything wrong',
        listenFor:
          'Crossovers in the wrong places, a distorting low band, crushed mids and highs that never recover. Fix it one control at a time.',
        patch: {
          mode: 'multi',
          crossovers: [60, 800],
          bands: [
            {
              thresholdDb: -40,
              ratio: 10,
              attackMs: 0.2,
              releaseMs: 8,
              makeupDb: 6,
              solo: false,
              muted: false,
            },
            {
              thresholdDb: -50,
              ratio: 20,
              attackMs: 1,
              releaseMs: 30,
              makeupDb: 10,
              solo: false,
              muted: false,
            },
            {
              thresholdDb: -45,
              ratio: 8,
              attackMs: 50,
              releaseMs: 3000,
              makeupDb: 6,
              solo: false,
              muted: false,
            },
          ],
        },
      },
    ],
  },
};

export function isDemoId(v: unknown): v is DemoId {
  return typeof v === 'string' && Object.hasOwn(DEMO_CONFIGS, v);
}
