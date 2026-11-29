/**
 * Settings model of the glitch and granular ear-candy lesson (14.4): the two sources, the
 * placement stage (ear candy as a layer under the dry sound), and the lesson's presets. Pure: no
 * Web Audio. The DSP is the 14.3 glitch chain (src/audio/glitch-*), unchanged.
 *
 *   insert mode:  source -> glitch chain -> out                       (A = source, B = glitched)
 *   layer mode:   source -+-----------------------------------------> out   (A = source alone,
 *                         +-> glitch chain -> high-pass -> width -> level -^    B = source + layer)
 *
 * Sources: Song A's synths stem (140 bpm, 8 bars), or one bar of a talking growl bounced offline
 * from the 14.2 bass chain (growl-source.ts). Never Song B.
 */

import {
  DEFAULT_GLITCH_CHAIN,
  GLITCH_STAGE_ORDER,
  type GlitchBypass,
  type GlitchChainParams,
  type GlitchChainPatch,
  type GlitchStageId,
  mergeGlitchChain,
  sanitizeGlitchChain,
} from '../../audio/glitch-chain-core';
import { glitchPreset } from '../../audio/glitch-presets';
import {
  type GlitchFx,
  type GlitchStep,
  type NoteDivision,
  parsePattern,
} from '../../audio/glitch-sequencer-core';

// ------------------------------------------------------------------ sources

export type SourceId = 'synths' | 'growl';
export const SOURCE_IDS: readonly SourceId[] = ['synths', 'growl'];

export const SOURCE_LABELS: Readonly<Record<SourceId, string>> = {
  synths: 'Song A synths (140 bpm)',
  growl: 'Resampled growl (bounced in your browser)',
};

/** Song A's synths stem in public/audio/manifest.json. */
export const SYNTHS_STEM = 'synths_140_wet';
/** File name the growl bounce is served under (never fetched from the network). */
export const GROWL_FILE = 'resampled-growl-140.wav';
export const GROWL_STEM_ID = 'growl_140_resampled';

export function isSourceId(v: unknown): v is SourceId {
  return SOURCE_IDS.includes(v as SourceId);
}

// ------------------------------------------------------------------ placement

export interface Placement {
  /** Layer mode: the dry source plays too, and the glitch chain is a layer under it. */
  layer: boolean;
  /** Level of the layer, dB (layer mode only). */
  layerDb: number;
  /** High-pass on the layer, Hz (0 = off; layer mode only). */
  hpHz: number;
  /** Stereo width of the layer: 0 mono, 1 as is, 2 extra wide (layer mode only). */
  width: number;
}

export const MIN_LAYER_DB = -30;
export const MAX_LAYER_DB = 0;
export const MIN_HP_HZ = 40;
export const MAX_HP_HZ = 2000;
export const MAX_WIDTH = 2;

export const INSERT_PLACEMENT: Readonly<Placement> = Object.freeze({
  layer: false,
  layerDb: 0,
  hpHz: 0,
  width: 1,
});

const clampNum = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, v))
    : d;

export function sanitizePlacement(p: Partial<Placement>): Placement {
  const hp = clampNum(p.hpHz, 0, MAX_HP_HZ, 0);
  return {
    layer: p.layer === true,
    layerDb: clampNum(p.layerDb, MIN_LAYER_DB, MAX_LAYER_DB, 0),
    hpHz: hp === 0 ? 0 : Math.max(MIN_HP_HZ, hp),
    width: clampNum(p.width, 0, MAX_WIDTH, 1),
  };
}

/** Mid/side width as the four gains of a 2×2 matrix: L' = ll·L + rl·R, R' = lr·L + rr·R. */
export function widthGains(width: number): {
  same: number;
  cross: number;
} {
  const w = clampNum(width, 0, MAX_WIDTH, 1);
  // M = (L + R)/2, S = (L − R)/2, L' = M + w·S, R' = M − w·S
  return { same: (1 + w) / 2, cross: (1 - w) / 2 };
}

// ------------------------------------------------------------------ settings

export interface GlitchSettings {
  source: SourceId;
  chain: GlitchChainParams;
  placement: Placement;
  /** Loudness-matched A/B (the engine's static match). */
  matching: boolean;
}

export interface SettingsPatch {
  source?: SourceId;
  chain?: GlitchChainPatch;
  placement?: Partial<Placement>;
  matching?: boolean;
}

export function applySettings(
  s: GlitchSettings,
  patch: SettingsPatch,
): GlitchSettings {
  return {
    source: isSourceId(patch.source) ? patch.source : s.source,
    chain: patch.chain ? mergeGlitchChain(s.chain, patch.chain) : s.chain,
    placement: patch.placement
      ? sanitizePlacement({ ...s.placement, ...patch.placement })
      : s.placement,
    matching: patch.matching ?? s.matching,
  };
}

export function stagesOn(c: GlitchChainParams): GlitchStageId[] {
  return GLITCH_STAGE_ORDER.filter((id) => !c.bypass[id]);
}

// ------------------------------------------------------------------ step grid

/** The effects a step can hold, with their one-letter grid labels. */
export const STEP_FX: readonly {
  fx: GlitchFx;
  label: string;
  letter: string;
}[] = [
  { fx: 'off', label: 'Off', letter: '·' },
  { fx: 'stutter', label: 'Stutter', letter: 'S' },
  { fx: 'reverse', label: 'Reverse', letter: 'R' },
  { fx: 'tapestop', label: 'Tape stop', letter: 'T' },
  { fx: 'tapestart', label: 'Tape start', letter: 'U' },
  { fx: 'shuffle', label: 'Shuffle', letter: 'X' },
  { fx: 'freeze', label: 'Grain freeze', letter: 'F' },
];

export function fxLabel(fx: GlitchFx): string {
  return STEP_FX.find((x) => x.fx === fx)?.label ?? fx;
}
export function fxLetter(fx: GlitchFx): string {
  return STEP_FX.find((x) => x.fx === fx)?.letter ?? '?';
}

/** The stage that plays a step effect (off: none). */
export function stageForFx(fx: GlitchFx): GlitchStageId | null {
  switch (fx) {
    case 'stutter':
      return 'stutter';
    case 'reverse':
      return 'reverse';
    case 'tapestop':
    case 'tapestart':
      return 'tape';
    case 'shuffle':
      return 'shuffle';
    case 'freeze':
      return 'granular';
    default:
      return null;
  }
}

/** Accessible name of a step button: "Step 5, beat 2: stutter, 1/32". */
export function stepName(i: number, step: GlitchStep): string {
  const beat = Math.floor(i / 4) + 1;
  const pos = i % 4 === 0 ? `, beat ${beat}` : '';
  const div = step.division ? `, ${step.division}` : '';
  return `Step ${i + 1}${pos}: ${fxLabel(step.fx).toLowerCase()}${div}`;
}

/**
 * Paints `fx` (and the brush division) on step i. Painting the same effect and division again
 * clears the step, so a click toggles. Turning a step on also switches its stage on, so a new
 * effect is always audible.
 */
export function paintStep(
  c: GlitchChainParams,
  i: number,
  fx: GlitchFx,
  division: NoteDivision | null,
): GlitchChainPatch {
  const pattern = c.pattern.map((s) => ({ ...s }));
  const cur = pattern[i];
  if (!cur) return {};
  const div = fx === 'stutter' || fx === 'reverse' ? division : null;
  const same =
    cur.fx === fx && (cur.division ?? null) === (div ?? null) && fx !== 'off';
  pattern[i] =
    same || fx === 'off' ? { fx: 'off' } : div ? { fx, division: div } : { fx };
  const patch: GlitchChainPatch = { pattern };
  const stage = stageForFx(pattern[i].fx);
  if (stage && c.bypass[stage]) patch.bypass = { [stage]: false };
  if (pattern[i].fx === 'freeze' && c.granular.mode !== 'steps')
    patch.granular = { mode: 'steps' };
  return patch;
}

/** Number of steps that hold an effect. */
export function activeSteps(c: GlitchChainParams): number {
  return c.pattern.filter((s) => s.fx !== 'off').length;
}

// ------------------------------------------------------------------ presets

export interface LessonPreset {
  id: string;
  label: string;
  /** What to listen for (one sentence, shown under the presets). */
  listenFor: string;
  /** The source the preset starts on (switching source keeps the preset). */
  source?: SourceId;
  chain: GlitchChainParams;
  placement: Placement;
}

const d = DEFAULT_GLITCH_CHAIN;

function only(...on: GlitchStageId[]): GlitchBypass {
  const b = {} as GlitchBypass;
  for (const id of GLITCH_STAGE_ORDER) b[id] = !on.includes(id);
  return b;
}

function preset(
  id: string,
  label: string,
  listenFor: string,
  chain: Partial<GlitchChainParams>,
  placement: Partial<Placement> = {},
  source?: SourceId,
): LessonPreset {
  return Object.freeze({
    id,
    label,
    listenFor,
    source,
    chain: sanitizeGlitchChain({ ...d, ...chain }),
    placement: sanitizePlacement({ ...INSERT_PLACEMENT, ...placement }),
  });
}

const fromLib = (id: Parameters<typeof glitchPreset>[0]) =>
  glitchPreset(id).chain;

/** Ear candy as a layer under the dry sound (sections 1 and 9). */
const LAYER: Partial<Placement> = {
  layer: true,
  layerDb: -14,
  hpHz: 400,
  width: 1.6,
};

const CLOUD = {
  ...d.granular,
  mode: 'cloud' as const,
  sizeMs: 90,
  density: 50,
  position: 0.1,
  scan: 0.5,
  sprayMs: 120,
  pitchSt: 0,
  pitchSpreadSt: 0.15,
  window: 'hann' as const,
  stereoSpread: 0.8,
  jitter: 0.5,
  mix: 1,
  outputDb: 6,
};

const FILL = parsePattern(
  '. . . . . . . . . . . . s:1/32 s:1/32 s:1/64 s:1/64',
);

export const PRESETS = {
  // 1. What ear candy is
  candyBackground: preset(
    'candy-background',
    'Ear candy in the background',
    'A wide, high-passed cloud of grains sits 14 dB under the synths: you feel it more than hear it, and the synths stay in front.',
    {
      granular: { ...CLOUD, pitchSt: 12, outputDb: 9 },
      bypass: only('granular'),
    },
    LAYER,
  ),
  candyTooLoud: preset(
    'candy-too-loud',
    'Too loud, full range',
    'The same cloud at full level with no high-pass: it is now a second lead that fights the synths for the same space.',
    {
      granular: { ...CLOUD, pitchSt: 12, outputDb: 0 },
      bypass: only('granular'),
    },
    { layer: true, layerDb: 0, hpHz: 0, width: 1 },
  ),
  candyTooBusy: preset(
    'candy-too-busy',
    'Too busy: glitches on every step',
    'Stutters, reverses and shuffles on every step: interesting for a bar, then tiring, because nothing is left to answer.',
    {
      pattern: parsePattern('s r x s r x s r x s r x s:1/32 s:1/32 r r'),
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      reverse: { division: '1/16' },
      shuffle: { slices: 16, order: 'random', seed: 5, reseedEachBar: true },
      bypass: only('stutter', 'reverse', 'shuffle'),
    },
    { ...LAYER, layerDb: -6 },
  ),
  // 2. Stutter and retrigger
  stutterRoll: preset(
    'stutter-roll',
    'Stutter roll',
    fromLibDescription('stutter-roll'),
    fromLib('stutter-roll'),
  ),
  stutterBeat4: preset(
    'stutter-beat4',
    '1/8 repeat on beat 4',
    'Beat 4 replays the first 1/8 of itself twice: the simplest stutter, a rhythmic hiccup at the end of each bar.',
    {
      pattern: parsePattern('. . . . . . . . . . . . s s s s'),
      stutter: { division: '1/8', repeats: 0, pitchStepSt: 0, decayDb: 0 },
      bypass: only('stutter'),
    },
  ),
  stutterPitched: preset(
    'stutter-pitched',
    'Pitched 1/32 roll',
    'Half a bar of 1/32 repeats, each one a semitone higher: the classic rising build-up roll.',
    {
      pattern: parsePattern(
        '. . . . . . . . s:1/32 s:1/32 s:1/32 s:1/32 s:1/32 s:1/32 s:1/32 s:1/32',
      ),
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0 },
      bypass: only('stutter'),
    },
  ),
  stutterEcho: preset(
    'stutter-echo',
    'Decaying 1/16 echo',
    'Each repeat drops 3 dB, so the stutter fades like an echo instead of chopping.',
    {
      pattern: parsePattern('. . . . s s s s . . . . s s s s'),
      stutter: { division: '1/16', repeats: 0, pitchStepSt: 0, decayDb: 3 },
      bypass: only('stutter'),
    },
  ),
  // 3. Reverse and tape stop
  reverseBeats: preset(
    'reverse-beats',
    'Reverse on beats 2 and 4',
    'Beats 2 and 4 play the 1/8 just heard backwards: the swell-into-cut sound of reversed audio.',
    {
      pattern: parsePattern('. . . . r r r r . . . . r r r r'),
      reverse: { division: '1/8' },
      bypass: only('reverse'),
    },
  ),
  tapeStop: preset(
    'tape-stop',
    'Tape stop',
    fromLibDescription('tape-stop'),
    fromLib('tape-stop'),
  ),
  tapeStopSlow: preset(
    'tape-stop-slow',
    'Slow, curved tape stop',
    'The stop takes half a bar, and a curve of 0.5 holds the speed up and then drops it fast at the end, like a turntable losing power.',
    {
      pattern: parsePattern('. . . . . . . . t t t t t t t t'),
      tape: { curve: 0.5 },
      bypass: only('tape'),
    },
  ),
  tapeStart: preset(
    'tape-start',
    'Tape start',
    'The bar winds up from a standstill over one beat, then splices back to the music in time.',
    {
      pattern: parsePattern('u u u u . . . . . . . . . . . .'),
      tape: { curve: 1 },
      bypass: only('tape'),
    },
  ),
  // 4. Slice shuffle and micro-edits
  shuffle: preset(
    'shuffle',
    'Shuffle, 8 slices',
    fromLibDescription('shuffle'),
    fromLib('shuffle'),
  ),
  shuffleSwap: preset(
    'shuffle-swap',
    'Swap pairs',
    'Every pair of 1/8 slices swaps places: 2-1-4-3. Still in time, but the phrase stumbles.',
    {
      pattern: parsePattern('x x x x x x x x x x x x x x x x'),
      shuffle: { slices: 8, order: 'swapPairs', seed: 1, reseedEachBar: false },
      bypass: only('shuffle'),
    },
  ),
  shuffleMicro: preset(
    'shuffle-micro',
    'Micro-edits: 32 slices, new order every bar',
    'The bar is cut into 32 tiny slices, reordered differently every bar: a stream of small cuts that never repeats exactly.',
    {
      pattern: parsePattern('. . . . . . . . x x x x x x x x'),
      shuffle: { slices: 32, order: 'random', seed: 11, reseedEachBar: true },
      bypass: only('shuffle'),
    },
  ),
  // 5. Granular synthesis
  granularCloud: preset(
    'granular-cloud',
    'Granular cloud',
    fromLibDescription('granular-cloud'),
    fromLib('granular-cloud'),
  ),
  granularBuzz: preset(
    'granular-buzz',
    'Tiny grains: 10 ms, 200 per second',
    'Grains this short and this dense stop sounding like the source and turn into a buzzy, pitched texture.',
    {
      granular: {
        ...CLOUD,
        sizeMs: 10,
        density: 200,
        sprayMs: 40,
        scan: 1,
        position: 0.05,
        pitchSpreadSt: 0,
        window: 'trapezoid',
        stereoSpread: 0.5,
        jitter: 0,
        mix: 1,
        outputDb: 0,
      },
      bypass: only('granular'),
    },
  ),
  granularShimmer: preset(
    'granular-shimmer',
    'Octave-up shimmer',
    'Grains an octave up with a little random pitch, sprayed wide: a sparkling halo made from the same notes.',
    {
      granular: {
        ...CLOUD,
        sizeMs: 120,
        density: 40,
        pitchSt: 12,
        pitchSpreadSt: 0.3,
        sprayMs: 200,
        window: 'gaussian',
        stereoSpread: 1,
        mix: 0.7,
        outputDb: 6,
      },
      bypass: only('granular'),
    },
  ),
  granularSparse: preset(
    'granular-sparse',
    'Sparse long grains',
    'Only 10 long grains a second, sprayed a full second around: fragments of the source float out of order.',
    {
      granular: {
        ...CLOUD,
        sizeMs: 250,
        density: 10,
        sprayMs: 1000,
        position: 0.5,
        scan: 0,
        pitchSpreadSt: 0,
        window: 'hann',
        stereoSpread: 0.9,
        jitter: 1,
        mix: 0.7,
        outputDb: 3,
      },
      bypass: only('granular'),
    },
  ),
  granularFreeze: preset(
    'frozen-grain-pad',
    'Frozen grain pad',
    fromLibDescription('frozen-grain-pad'),
    fromLib('frozen-grain-pad'),
  ),
  // 6. Granular on resampled bass
  growlCloud: preset(
    'growl-cloud',
    'Growl into a cloud',
    'The bounced growl scattered into 60 ms grains: the vowel movement is still there, but smeared into a texture.',
    {
      granular: {
        ...CLOUD,
        sizeMs: 60,
        density: 60,
        sprayMs: 150,
        scan: 0.5,
        pitchSpreadSt: 0.2,
        mix: 1,
        outputDb: 0,
      },
      bypass: only('granular'),
    },
    {},
    'growl',
  ),
  growlSparkle: preset(
    'growl-sparkle',
    'Growl, two octaves up',
    'Grains of the growl pitched up 24 semitones: the bass becomes chirps and squeaks, the botanica-style sparkle.',
    {
      granular: {
        ...CLOUD,
        sizeMs: 40,
        density: 80,
        sprayMs: 300,
        pitchSt: 24,
        pitchSpreadSt: 0,
        window: 'gaussian',
        stereoSpread: 1,
        jitter: 1,
        mix: 1,
        outputDb: 0,
      },
      bypass: only('granular'),
    },
    {},
    'growl',
  ),
  growlFreeze: preset(
    'growl-freeze',
    'Frozen growl grains',
    'Each beat the growl plays one 1/16, then freezes into a buzzing pad of grains until the next beat.',
    {
      pattern: parsePattern('. f f f . f f f . f f f . f f f'),
      granular: {
        ...d.granular,
        mode: 'steps',
        sizeMs: 50,
        density: 80,
        sprayMs: 10,
        pitchSt: 0,
        window: 'trapezoid',
        stereoSpread: 0.7,
        jitter: 0.3,
        mix: 1,
        outputDb: 0,
      },
      bypass: only('granular'),
    },
    {},
    'growl',
  ),
  growlGlitch: preset(
    'growl-glitch',
    'Grains, then a stutter fill',
    'A pitched-up grain cloud of the growl with a 1/32 stutter roll at the end of the bar: two layers of mangling on one bounce.',
    {
      pattern: FILL,
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      granular: {
        ...CLOUD,
        sizeMs: 70,
        density: 50,
        pitchSt: 12,
        sprayMs: 100,
        mix: 0.8,
        outputDb: 3,
      },
      bypass: only('stutter', 'granular'),
    },
    {},
    'growl',
  ),
  // 7. Bit and sample-rate reduction
  crush8: preset(
    'crush-8bit',
    '8 bit, 11 kHz',
    'A gritty, early-sampler sound: fine hiss from the 8 bits, a metallic edge from the low sample rate.',
    { crush: { bits: 8, downsampleHz: 11025 }, bypass: only('crush') },
  ),
  crush4: preset(
    'crush-4bit',
    '4 bit, 4 kHz',
    'Broken-speaker crunch: few levels, and the sample rate is so low that aliasing sings over everything.',
    {
      crush: { bits: 4, downsampleHz: 4000 },
      bypass: only('crush'),
      levelDb: -3,
    },
  ),
  crushRate: preset(
    'crush-rate',
    'Sample rate only: 2 kHz, 16 bit',
    'No bit loss, just a very low sample rate: tones fold back as inharmonic whistles (aliasing), the robotic part of a crusher.',
    {
      crush: { bits: 16, downsampleHz: 2000 },
      bypass: only('crush'),
      levelDb: -2,
    },
  ),
  crushStutter: preset(
    'crush-stutter',
    'Crushed stutter',
    'A 1/32 stutter roll through a 6-bit crusher: the classic broken-digital fill.',
    {
      pattern: FILL,
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      crush: { bits: 6, downsampleHz: 8000 },
      bypass: only('stutter', 'crush'),
      levelDb: -2,
    },
  ),
  // 8. Sequencing
  seqBlank: preset(
    'seq-blank',
    'Blank pattern',
    'Every stage is on but every step is off: paint steps to hear each effect land exactly where you put it.',
    {
      granular: {
        ...d.granular,
        mode: 'steps',
        sizeMs: 80,
        density: 40,
        outputDb: 0,
      },
      bypass: only('stutter', 'reverse', 'tape', 'shuffle', 'granular'),
    },
  ),
  seqFill: preset(
    'seq-fill',
    'A fill every bar',
    'Three beats untouched, then a rising 1/32 roll: glitches work best as an answer at the end of a phrase.',
    {
      pattern: FILL,
      stutter: { division: '1/16', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      bypass: only('stutter', 'reverse', 'tape', 'shuffle', 'granular'),
    },
  ),
  seqEverything: preset(
    'everything-glitch',
    'Everything glitch',
    fromLibDescription('everything-glitch'),
    fromLib('everything-glitch'),
  ),
  // 9. Placement
  placeLoud: preset(
    'place-loud',
    'Loud, narrow, full range',
    'The glitch layer at the same level as the synths, mono and full range: it masks them and the mix turns to mush.',
    {
      pattern: FILL,
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      granular: { ...CLOUD, pitchSt: 12, outputDb: 6 },
      bypass: only('stutter', 'granular'),
    },
    { layer: true, layerDb: 0, hpHz: 0, width: 0 },
  ),
  placeTucked: preset(
    'place-tucked',
    'Tucked: −14 dB, wide, high-passed',
    'The same layer turned down, high-passed at 400 Hz and widened: it decorates the edges and leaves the middle and the low end to the synths.',
    {
      pattern: FILL,
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      granular: { ...CLOUD, pitchSt: 12, outputDb: 6 },
      bypass: only('stutter', 'granular'),
    },
    LAYER,
  ),
  placeAnswer: preset(
    'place-answer',
    'Call and response: fills only',
    'No cloud, just the stutter fill on beat 4: the synths call, the ear candy answers in the gap.',
    {
      pattern: FILL,
      stutter: { division: '1/32', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      bypass: only('stutter'),
    },
    { ...LAYER, layerDb: -8 },
  ),
} as const;

function fromLibDescription(id: Parameters<typeof glitchPreset>[0]): string {
  return glitchPreset(id).description;
}

export type PresetKey = keyof typeof PRESETS;
export const ALL_PRESETS: readonly LessonPreset[] = Object.values(PRESETS);

export function presetById(id: string): LessonPreset | undefined {
  return ALL_PRESETS.find((p) => p.id === id);
}

/** Settings of a preset, keeping the current source unless the preset names one. */
export function presetSettings(
  p: LessonPreset,
  current: Pick<GlitchSettings, 'source' | 'matching'>,
): GlitchSettings {
  return {
    source: p.source ?? current.source,
    chain: p.chain,
    placement: p.placement,
    matching: current.matching,
  };
}

/** Bypass all stages: what the chain plays with nothing switched on (a wire). */
export const ALL_BYPASSED = only();
