/**
 * Configuration of every demo in the compression lesson (src/content/docs/concepts/compression.mdx).
 *
 * Each section's demo exposes only its own control(s) (GMTK-style progressive reveal); the
 * rest of the settings are fixed here and listed under the demo. The island also accepts
 * `stem`, `keyStem`, `initial` and `presets` props that override these defaults.
 *
 * Why each default stem (all of them are the owner's stems, never synthesized audio):
 * drums for threshold, makeup, detection, parallel and limiting (high crest factor: hits
 * make the gain reduction obvious); kick for lookahead and the 0.1 ms attack failure (one
 * clean, repeating transient); bass for the sidechain demo and the fast-release distortion
 * (a sustained low note, steady enough that the gain wobble is the only thing that moves);
 * the dry lead vocal (Song B only) for ratio, knee and the compressor types (wide
 * dynamics, so soft versus hard behaviour is audible). The song rule (spec.md section 6)
 * holds: a demo's stems and key stem come from one song, and a vocal source never has a
 * key stem. "Break it" presets always carry a one-line `listenFor` caption (shown as
 * "What you'll hear"), and every preset is checked against the -1 dBFS ceiling by
 * compression-safety.test.ts.
 *
 * Levels for reference (public/audio/manifest.json, docs/audio-inventory.md): drums and
 * kick peak about −6 dBFS (RMS about −17), bass −5.4 (RMS about −20), the dry lead vocal
 * −14 (RMS about −28).
 */

import type {
  CompressionPreset,
  ControlKey,
  DemoSettings,
  StemId,
} from './model';

export type VisualKey =
  'curve' | 'gr' | 'meters' | 'scope' | 'history' | 'envelope' | 'detector';

export type DemoId =
  | 'dynamic-range'
  | 'threshold'
  | 'ratio'
  | 'transfer-curve'
  | 'attack-release'
  | 'knee'
  | 'makeup'
  | 'detection'
  | 'lookahead'
  | 'sidechain'
  | 'parallel'
  | 'limiting'
  | 'types'
  | 'playground';

export interface DemoConfig {
  title: string;
  /** Default main stem. */
  stem: StemId;
  /** Default sidechain key stem (heard too, not compressed). Same song as `stem`. */
  keyStem?: StemId;
  /** Source ids the reader may switch between (see sourceId() in model.ts). */
  sources?: string[];
  controls: ControlKey[];
  visuals: VisualKey[];
  initial: Partial<DemoSettings>;
  presets: CompressionPreset[];
}

/** Rough behaviour profiles of the four classic compressor families (section 13). */
export const TYPE_PROFILES: CompressionPreset[] = [
  {
    id: 'vca',
    label: 'VCA-style',
    listenFor:
      'Clean and precise: the level is held tightly and the sound keeps its tone.',
    settings: {
      thresholdDb: -32,
      ratio: 4,
      kneeDb: 2,
      attackMs: 3,
      releaseMs: 120,
      detection: 'peak',
    },
  },
  {
    id: 'fet',
    label: 'FET-style',
    listenFor:
      'Very fast and grabby: the front of every syllable or hit is clamped, which sounds aggressive and forward.',
    settings: {
      thresholdDb: -32,
      ratio: 8,
      kneeDb: 0,
      attackMs: 0.3,
      releaseMs: 60,
      detection: 'peak',
    },
  },
  {
    id: 'opto',
    label: 'Opto-style',
    listenFor:
      'Slow and smooth: it lets the start of each phrase through and settles gently, with a long, relaxed release.',
    settings: {
      thresholdDb: -32,
      ratio: 3,
      kneeDb: 10,
      attackMs: 12,
      releaseMs: 450,
      detection: 'rms',
      rmsMs: 30,
    },
  },
  {
    id: 'vari-mu',
    label: 'Vari-mu-style',
    listenFor:
      'The gentlest: a very wide knee, so the squeeze grows slowly with level, and slow timing that sounds like glue rather than control.',
    settings: {
      thresholdDb: -32,
      ratio: 2.5,
      kneeDb: 24,
      attackMs: 25,
      releaseMs: 800,
      detection: 'rms',
      rmsMs: 50,
    },
  },
];

const ALL_SINGLE: string[] = [
  'drums_140',
  'kick_140',
  'bass_140',
  'vocals_lead_150_dry',
];

export const DEMO_CONFIGS: Record<DemoId, DemoConfig> = {
  'dynamic-range': {
    title: 'Dynamic range: watch the gap shrink',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry'],
    controls: [],
    visuals: ['history', 'meters'],
    initial: {
      thresholdDb: -36,
      ratio: 8,
      kneeDb: 6,
      attackMs: 5,
      releaseMs: 120,
    },
    presets: [
      {
        id: 'gentle',
        label: 'Gentle squeeze',
        listenFor: 'The two lines stay far apart: a little control.',
        settings: { thresholdDb: -24, ratio: 2 },
        kind: 'starting-point',
      },
      {
        id: 'heavy',
        label: 'Heavy squeeze',
        listenFor: 'The orange line goes flat: loud and quiet end up close.',
        settings: { thresholdDb: -36, ratio: 8 },
      },
      {
        id: 'flatten',
        label: 'Break it: flatten everything',
        listenFor:
          'No dynamics left at all. Everything is the same level and the life goes out of it.',
        settings: { thresholdDb: -50, ratio: 30, attackMs: 0.5, releaseMs: 40 },
        kind: 'break-it',
      },
    ],
  },

  threshold: {
    title: 'Threshold',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry'],
    controls: ['thresholdDb'],
    visuals: ['curve', 'gr'],
    initial: {
      thresholdDb: -12,
      ratio: 4,
      kneeDb: 0,
      attackMs: 5,
      releaseMs: 100,
    },
    presets: [
      {
        id: 'above-all',
        label: 'Above everything (0 dB)',
        listenFor: 'Nothing crosses it, so nothing happens.',
        settings: { thresholdDb: 0 },
      },
      {
        id: 'just-hits',
        label: 'Just the hits (−18 dB)',
        listenFor: 'Only the loudest hits move the meter.',
        settings: { thresholdDb: -18 },
        kind: 'starting-point',
      },
      {
        id: 'everything',
        label: 'Break it: under everything (−50 dB)',
        listenFor:
          'Even the quiet bits are pushed down; the whole loop is squashed.',
        settings: { thresholdDb: -50 },
        kind: 'break-it',
      },
    ],
  },

  ratio: {
    title: 'Ratio',
    stem: 'vocals_lead_150_dry',
    sources: ['vocals_lead_150_dry', 'bass_140', 'drums_140'],
    controls: ['ratio'],
    visuals: ['curve', 'gr'],
    initial: {
      thresholdDb: -32,
      ratio: 2,
      kneeDb: 0,
      attackMs: 5,
      releaseMs: 120,
    },
    presets: [
      {
        id: 'gentle',
        label: '2:1 (gentle)',
        settings: { ratio: 2 },
        kind: 'starting-point',
      },
      { id: 'firm', label: '4:1 (firm)', settings: { ratio: 4 } },
      {
        id: 'brick',
        label: 'Break it: 30:1',
        listenFor: 'The loud words stop getting louder at all.',
        settings: { ratio: 30 },
        kind: 'break-it',
      },
    ],
  },

  'transfer-curve': {
    title: 'The transfer curve, live',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry'],
    controls: ['thresholdDb', 'ratio'],
    visuals: ['curve', 'gr', 'meters'],
    initial: {
      thresholdDb: -24,
      ratio: 4,
      kneeDb: 0,
      attackMs: 5,
      releaseMs: 100,
    },
    presets: [],
  },

  'attack-release': {
    title: 'Attack and release',
    stem: 'drums_140',
    sources: ['drums_140', 'kick_140', 'bass_140', 'vocals_lead_150_dry'],
    controls: ['attackMs', 'releaseMs'],
    visuals: ['envelope', 'gr', 'scope'],
    initial: {
      thresholdDb: -30,
      ratio: 6,
      kneeDb: 0,
      attackMs: 10,
      releaseMs: 120,
    },
    presets: [
      {
        id: 'snap',
        label: 'Slow attack keeps the snap',
        listenFor: 'The front of each hit pokes through, punchier than before.',
        settings: { attackMs: 30, releaseMs: 120 },
        stem: 'drums_140',
        kind: 'starting-point',
      },
      {
        id: 'kill-snap',
        label: 'Fast attack kills the snap',
        listenFor:
          'The hits lose their click and sound duller and further away.',
        settings: { attackMs: 0.2, releaseMs: 120 },
        stem: 'drums_140',
      },
      {
        id: 'flat-kick',
        label: 'Break it: 0.1 ms attack on the kick',
        listenFor:
          'The click of every kick is shaved off: it turns into a dull thud with no front edge.',
        settings: {
          thresholdDb: -30,
          ratio: 20,
          attackMs: 0.1,
          releaseMs: 120,
        },
        stem: 'kick_140',
        kind: 'break-it',
      },
      {
        id: 'pump',
        label: 'Break it: release too fast (bass)',
        listenFor:
          'The bass turns fuzzy and buzzy: the gain follows each cycle of the low note, which is distortion.',
        settings: {
          thresholdDb: -30,
          ratio: 10,
          attackMs: 0.1,
          releaseMs: 5,
        },
        stem: 'bass_140',
        kind: 'break-it',
      },
      {
        id: 'stuck',
        label: 'Break it: release too slow',
        listenFor:
          'The loop stays turned down between hits and never breathes back.',
        settings: { attackMs: 5, releaseMs: 3000 },
        stem: 'drums_140',
        kind: 'break-it',
      },
    ],
  },

  knee: {
    title: 'Knee',
    stem: 'vocals_lead_150_dry',
    sources: ['vocals_lead_150_dry', 'bass_140', 'drums_140'],
    controls: ['kneeDb'],
    visuals: ['curve', 'gr'],
    initial: {
      thresholdDb: -30,
      ratio: 6,
      kneeDb: 0,
      attackMs: 5,
      releaseMs: 150,
    },
    presets: [
      { id: 'hard', label: 'Hard knee (0 dB)', settings: { kneeDb: 0 } },
      {
        id: 'soft',
        label: 'Soft knee (12 dB)',
        settings: { kneeDb: 12 },
        kind: 'starting-point',
      },
      { id: 'wide', label: 'Very wide (24 dB)', settings: { kneeDb: 24 } },
    ],
  },

  makeup: {
    title: 'Makeup gain and the loudness trap',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry'],
    controls: ['makeupDb', 'matching'],
    visuals: ['meters', 'gr'],
    initial: {
      thresholdDb: -30,
      ratio: 4,
      kneeDb: 3,
      attackMs: 10,
      releaseMs: 120,
      makeupDb: 0,
    },
    presets: [
      {
        id: 'trap',
        label: 'Spring the trap: +8 dB, matching off',
        listenFor:
          'B now sounds "better". It is mostly just louder. Turn matching back on.',
        settings: { makeupDb: 8, matching: false },
        kind: 'break-it',
      },
      {
        id: 'crushed',
        label: 'Break it: over-compressed, +24 dB makeup',
        listenFor:
          'Enormously loud and flat, and the safety limiter is working hard (watch its note): louder, but squashed and crunchy, not better.',
        settings: {
          thresholdDb: -20,
          ratio: 3,
          kneeDb: 0,
          makeupDb: 24,
          matching: false,
        },
        kind: 'break-it',
      },
      {
        id: 'honest',
        label: 'Honest A/B: matching on',
        settings: { makeupDb: 0, matching: true },
        kind: 'starting-point',
      },
    ],
  },

  detection: {
    title: 'Detection: peak or RMS',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry', 'bass_140'],
    controls: ['detection', 'rmsMs'],
    visuals: ['detector', 'gr'],
    initial: {
      thresholdDb: -28,
      ratio: 4,
      kneeDb: 0,
      attackMs: 2,
      releaseMs: 100,
      detection: 'peak',
      rmsMs: 20,
    },
    presets: [
      { id: 'peak', label: 'Peak', settings: { detection: 'peak' } },
      {
        id: 'rms',
        label: 'RMS (20 ms)',
        settings: { detection: 'rms', rmsMs: 20 },
        kind: 'starting-point',
      },
      {
        id: 'slow-rms',
        label: 'Break it: RMS 300 ms',
        listenFor:
          'The RMS time constant is so long that the hits slip straight through.',
        settings: { detection: 'rms', rmsMs: 300 },
        kind: 'break-it',
      },
    ],
  },

  lookahead: {
    title: 'Lookahead',
    stem: 'kick_140',
    sources: ['kick_140', 'drums_140'],
    controls: ['lookaheadMs'],
    visuals: ['scope', 'gr'],
    initial: {
      thresholdDb: -30,
      ratio: 20,
      kneeDb: 0,
      attackMs: 1,
      releaseMs: 80,
      lookaheadMs: 0,
    },
    presets: [
      {
        id: 'none',
        label: 'No lookahead',
        settings: { lookaheadMs: 0 },
        stem: 'kick_140',
      },
      {
        id: 'five',
        label: '5 ms lookahead',
        settings: { lookaheadMs: 5 },
        stem: 'kick_140',
        kind: 'starting-point',
      },
      {
        id: 'pre-duck',
        label: 'Break it: 20 ms lookahead, slow release',
        listenFor:
          'The drums dip just before every hit: the gain starts falling 20 ms early, so the sound ahead of the hit is pulled down (pre-ducking).',
        settings: {
          thresholdDb: -40,
          ratio: 30,
          attackMs: 0.1,
          releaseMs: 300,
          lookaheadMs: 20,
        },
        stem: 'drums_140',
        kind: 'break-it',
      },
    ],
  },

  sidechain: {
    title: 'Sidechain ducking: kick pushes the bass down',
    stem: 'bass_140',
    keyStem: 'kick_140',
    controls: ['sidechain', 'thresholdDb', 'releaseMs'],
    visuals: ['gr', 'scope'],
    initial: {
      thresholdDb: -24,
      ratio: 4,
      kneeDb: 0,
      attackMs: 1,
      releaseMs: 150,
      sidechain: true,
    },
    presets: [
      {
        id: 'tight',
        label: 'Tight duck',
        listenFor: 'The bass gets out of the way and comes straight back.',
        settings: { releaseMs: 80, thresholdDb: -24 },
        kind: 'starting-point',
      },
      {
        id: 'pump',
        label: 'Break it: big pump',
        listenFor:
          'The bass swells up between kicks: the obvious "pumping" sound.',
        settings: { releaseMs: 350, thresholdDb: -40, ratio: 10 },
        kind: 'break-it',
      },
      {
        id: 'over-duck',
        label: 'Break it: over-ducking',
        listenFor:
          'The bass all but disappears on every kick and takes a long time to come back: the low end sounds hollow and the groove is lost.',
        settings: {
          releaseMs: 600,
          thresholdDb: -50,
          ratio: 30,
          attackMs: 0.1,
        },
        kind: 'break-it',
      },
    ],
  },

  parallel: {
    title: 'Parallel compression',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry'],
    controls: ['mix', 'makeupDb'],
    visuals: ['meters', 'gr', 'scope'],
    initial: {
      thresholdDb: -40,
      ratio: 10,
      kneeDb: 0,
      attackMs: 1,
      releaseMs: 80,
      makeupDb: 14,
      mix: 0.5,
    },
    presets: [
      {
        id: 'all-dry',
        label: '0% (dry only)',
        settings: { mix: 0 },
      },
      {
        id: 'half',
        label: '50%',
        settings: { mix: 0.5 },
        kind: 'starting-point',
      },
      {
        id: 'all-wet',
        label: 'Break it: 100% (squashed only)',
        listenFor: 'The flattened, lifeless version you were blending in.',
        settings: { mix: 1 },
        kind: 'break-it',
      },
    ],
  },

  limiting: {
    title: 'Limiting: compression taken to the extreme',
    stem: 'drums_140',
    sources: ['drums_140', 'vocals_lead_150_dry'],
    controls: ['ratio', 'thresholdDb'],
    visuals: ['curve', 'gr', 'history'],
    initial: {
      thresholdDb: -14,
      ratio: 4,
      kneeDb: 0,
      attackMs: 0.1,
      releaseMs: 60,
      lookaheadMs: 5,
    },
    presets: [
      {
        id: 'comp',
        label: 'Compressor (4:1)',
        settings: { ratio: 4 },
      },
      {
        id: 'limit',
        label: 'Limiter (∞:1)',
        settings: { ratio: Infinity },
        kind: 'starting-point',
      },
      {
        id: 'crush',
        label: 'Break it: limit 20 dB deep',
        listenFor:
          'Crunchy and flat: the limiter is now reshaping every hit, not just catching peaks.',
        settings: { ratio: Infinity, thresholdDb: -26, releaseMs: 20 },
        kind: 'break-it',
      },
    ],
  },

  types: {
    title: 'Compressor types as behaviour profiles',
    stem: 'vocals_lead_150_dry',
    sources: ['vocals_lead_150_dry', 'drums_140'],
    controls: [],
    visuals: ['curve', 'envelope', 'gr'],
    initial: TYPE_PROFILES[0].settings,
    presets: [
      ...TYPE_PROFILES,
      {
        id: 'fet-slammed',
        label: 'Break it: FET slammed',
        listenFor:
          'Harsh and lispy: the threshold is far too low, so the fast, hard clamp grabs every syllable and the vocal sounds crushed and breathy.',
        settings: {
          thresholdDb: -50,
          ratio: 20,
          kneeDb: 0,
          attackMs: 0.1,
          releaseMs: 30,
          detection: 'peak',
        },
        kind: 'break-it',
      },
    ],
  },

  playground: {
    title: 'Playground',
    stem: 'drums_140',
    sources: [...ALL_SINGLE, 'bass_140+kick_140'],
    controls: [
      'thresholdDb',
      'ratio',
      'kneeDb',
      'attackMs',
      'releaseMs',
      'makeupDb',
      'detection',
      'rmsMs',
      'lookaheadMs',
      'sidechain',
      'mix',
      'matching',
    ],
    visuals: ['curve', 'meters', 'gr', 'scope'],
    initial: {
      thresholdDb: -24,
      ratio: 4,
      kneeDb: 6,
      attackMs: 10,
      releaseMs: 100,
      makeupDb: 0,
    },
    presets: [
      {
        id: 'drum-punch',
        label: 'Drum punch',
        settings: {
          thresholdDb: -26,
          ratio: 4,
          kneeDb: 3,
          attackMs: 25,
          releaseMs: 90,
          detection: 'peak',
          mix: 1,
        },
        stem: 'drums_140',
        kind: 'starting-point',
      },
      {
        id: 'vocal-level',
        label: 'Vocal levelling',
        settings: {
          thresholdDb: -34,
          ratio: 3,
          kneeDb: 8,
          attackMs: 8,
          releaseMs: 180,
          detection: 'rms',
          rmsMs: 15,
          mix: 1,
        },
        stem: 'vocals_lead_150_dry',
        kind: 'starting-point',
      },
      {
        id: 'everything-wrong',
        label: 'Break it: everything wrong',
        listenFor:
          'Too low, too hard, too fast: distortion, pumping and no dynamics at once.',
        settings: {
          thresholdDb: -50,
          ratio: 40,
          kneeDb: 0,
          attackMs: 0.1,
          releaseMs: 6,
          detection: 'peak',
          mix: 1,
        },
        kind: 'break-it',
      },
      {
        id: 'bass-fuzz',
        label: 'Break it: fuzzy bass',
        listenFor:
          'The bass buzzes and distorts: a 0.1 ms attack and a 5 ms release make the gain follow the waveform of the low note.',
        settings: {
          thresholdDb: -40,
          ratio: 20,
          kneeDb: 0,
          attackMs: 0.1,
          releaseMs: 5,
          detection: 'peak',
          mix: 1,
        },
        stem: 'bass_140',
        kind: 'break-it',
      },
    ],
  },
};

export function isDemoId(v: unknown): v is DemoId {
  return typeof v === 'string' && Object.hasOwn(DEMO_CONFIGS, v);
}
