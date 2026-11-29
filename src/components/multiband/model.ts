/**
 * Pure model for the multiband compression lesson (src/content/docs/concepts/multiband-compression.mdx):
 * stems and sources (Song A only), settings, the settings diff the session applies, control
 * specs, formatting and the band-response maths drawn by the plot. No Web Audio and no UI,
 * so all of it is unit-tested. The DSP is not duplicated: the response curves come from
 * bands-core.ts and the per-band compressor is the teaching compressor (compressor-core.ts).
 */

import {
  MIN_CROSSOVER_RATIO,
  bandGains,
  bandResponses,
  clampCrossover,
  logFrequencies,
} from '../../audio/bands-core';
import {
  type CompressorParams,
  DEFAULT_COMPRESSOR_PARAMS,
  sanitizeParams,
} from '../../audio/compressor-core';
import type { MatchInfo } from '../../audio/engine';
import {
  MATCH_BADGE_SIZERS,
  type MatchBadge,
  matchBadge,
} from '../ui/match-badge';
import {
  RATIO_INFINITY_AT,
  formatDb,
  formatMs,
  formatRatio,
  normalizeRatio,
} from '../compression/model';

export { formatDb, formatMs, formatRatio };

// ---------------------------------------------------------------------------
// Stems and sources (spec.md section 6: this lesson uses Song A only)
// ---------------------------------------------------------------------------

/** The one song this lesson plays. Song B is never loaded here. */
export const LESSON_SONG = 'A';

/** Song A stems the lesson uses. Ids match public/audio/manifest.json. */
export const MB_STEMS = {
  drums_140: { song: 'A', label: 'Drums' },
  bass_140: { song: 'A', label: 'Bass' },
  synths_140_wet: { song: 'A', label: 'Synths' },
} as const;

export type MbStemId = keyof typeof MB_STEMS;

export type SourceId = 'mix' | MbStemId;

export const SOURCES: Record<SourceId, { label: string; stems: MbStemId[] }> = {
  mix: {
    label: 'Song A mix: drums, bass and synths (140 bpm)',
    stems: ['drums_140', 'bass_140', 'synths_140_wet'],
  },
  drums_140: { label: 'Drums (Song A, 140 bpm)', stems: ['drums_140'] },
  bass_140: { label: 'Bass (Song A, 140 bpm)', stems: ['bass_140'] },
  synths_140_wet: {
    label: 'Synths (Song A, 140 bpm, wet)',
    stems: ['synths_140_wet'],
  },
};

export const SOURCE_IDS = Object.keys(SOURCES) as SourceId[];

export function isSourceId(v: unknown): v is SourceId {
  return typeof v === 'string' && Object.hasOwn(SOURCES, v);
}

/**
 * Stems of a source, after checking that every one is a Song A stem of this lesson.
 * `songOf` (the manifest's song field) is checked too when given, so a manifest edit
 * cannot sneak a Song B file in under a Song A id.
 */
export function sourceStems(
  id: SourceId,
  songOf?: (stem: string) => string | undefined,
): MbStemId[] {
  if (!isSourceId(id)) throw new Error(`Unknown source "${String(id)}".`);
  const stems = SOURCES[id].stems;
  for (const s of stems) {
    const song = songOf ? songOf(s) : MB_STEMS[s].song;
    if (song !== LESSON_SONG)
      throw new Error(
        `${s} is from Song ${song ?? '?'}; the multiband lesson plays Song ${LESSON_SONG} only (Song A and Song B never play together).`,
      );
  }
  return [...stems];
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const BAND_COUNT = 3;
export const BAND_NAMES = ['Low', 'Mid', 'High'] as const;
export type BandIndex = 0 | 1 | 2;

/** Per-band (and single-band) compressor controls this lesson exposes. */
export interface CompSettings {
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
}

export interface BandSettings extends CompSettings {
  solo: boolean;
  muted: boolean;
}

/** `multi` = the 3-band split with a compressor per band; `single` = one compressor on everything. */
export type Mode = 'multi' | 'single';

export interface MbSettings {
  mode: Mode;
  /** Low/mid and mid/high crossover, Hz. */
  crossovers: [number, number];
  bands: [BandSettings, BandSettings, BandSettings];
  /** The one broadband compressor heard in `single` mode. */
  single: CompSettings;
  /** Loudness-matched A/B (on by default, spec.md section 5). */
  matching: boolean;
}

/** Fixed for every compressor in this lesson (not exposed as controls). */
export const FIXED_KNEE_DB = 6;
export const FIXED_DETECTION = 'peak' as const;
/** Sample rate used to clamp crossovers in the UI (the engine runs at 44.1 kHz). */
export const UI_SAMPLE_RATE = 44100;

export const DEFAULT_COMP: Readonly<CompSettings> = {
  thresholdDb: -24,
  ratio: 3,
  attackMs: 10,
  releaseMs: 120,
  makeupDb: 0,
};

/** Compression off: ratio 1:1 (the crossover demo uses it to hear only the split). */
export const NO_COMP: Partial<CompSettings> = { ratio: 1, makeupDb: 0 };

export function defaultSettings(): MbSettings {
  const band = (): BandSettings => ({
    ...DEFAULT_COMP,
    solo: false,
    muted: false,
  });
  return {
    mode: 'multi',
    crossovers: [150, 2500],
    bands: [band(), band(), band()],
    single: { ...DEFAULT_COMP },
    matching: true,
  };
}

/** A partial update: band patches are per band index; crossovers may be given singly. */
export interface MbPatch {
  mode?: Mode;
  crossovers?: [number | undefined, number | undefined];
  /** Applied to every band before `bands`. */
  allBands?: Partial<BandSettings>;
  bands?: [
    Partial<BandSettings>?,
    Partial<BandSettings>?,
    Partial<BandSettings>?,
  ];
  single?: Partial<CompSettings>;
  /** Applied to every band and to the single compressor (same settings everywhere). */
  everywhere?: Partial<CompSettings>;
  matching?: boolean;
}

function patchComp<T extends CompSettings>(base: T, p: Partial<T>): T {
  const params = sanitizeParams(toParams(base), {
    thresholdDb: p.thresholdDb,
    ratio: p.ratio === undefined ? undefined : normalizeRatio(p.ratio),
    attackMs: p.attackMs,
    releaseMs: p.releaseMs,
    makeupDb: p.makeupDb,
  });
  return {
    ...base,
    thresholdDb: params.thresholdDb,
    ratio: params.ratio,
    attackMs: params.attackMs,
    releaseMs: params.releaseMs,
    makeupDb: params.makeupDb,
  };
}

function patchBand(base: BandSettings, p: Partial<BandSettings>): BandSettings {
  const b = patchComp(base, p);
  return {
    ...b,
    solo: typeof p.solo === 'boolean' ? p.solo : base.solo,
    muted: typeof p.muted === 'boolean' ? p.muted : base.muted,
  };
}

/** Crossover slider ranges, Hz. clampCrossover also keeps them 1/6 octave apart. */
export const CROSSOVER_RANGES: readonly [
  { min: number; max: number },
  { min: number; max: number },
] = [
  { min: 40, max: 1000 },
  { min: 500, max: 12000 },
];

/** Moves one crossover, clamped to its slider range and to the order rule of bands-core. */
export function moveCrossover(
  crossovers: readonly [number, number],
  index: 0 | 1,
  hz: number,
): [number, number] {
  if (Number.isNaN(hz)) return [crossovers[0], crossovers[1]];
  const r = CROSSOVER_RANGES[index];
  const v = Math.min(r.max, Math.max(r.min, hz));
  const out = clampCrossover(crossovers, index, v, UI_SAMPLE_RATE);
  return [out[0], out[1]];
}

/** Merges a patch into settings, clamping every value to the engine's ranges. */
export function applyPatch(base: MbSettings, patch: MbPatch): MbSettings {
  let crossovers: [number, number] = [...base.crossovers];
  const xo = patch.crossovers;
  if (xo) {
    // apply the requested pair in the order that keeps them valid
    const order: (0 | 1)[] =
      xo[0] !== undefined && xo[0] >= crossovers[1] ? [1, 0] : [0, 1];
    for (const i of order) {
      const v = xo[i];
      if (v !== undefined) crossovers = moveCrossover(crossovers, i, v);
    }
  }
  const bands = base.bands.map((b, k) => {
    let nb = b;
    if (patch.everywhere) nb = patchBand(nb, patch.everywhere);
    if (patch.allBands) nb = patchBand(nb, patch.allBands);
    const own = patch.bands?.[k];
    if (own) nb = patchBand(nb, own);
    return nb;
  }) as MbSettings['bands'];
  let single = base.single;
  if (patch.everywhere) single = patchComp(single, patch.everywhere);
  if (patch.single) single = patchComp(single, patch.single);
  return {
    mode:
      patch.mode === 'multi' || patch.mode === 'single'
        ? patch.mode
        : base.mode,
    crossovers,
    bands,
    single,
    matching:
      typeof patch.matching === 'boolean' ? patch.matching : base.matching,
  };
}

/** Full compressor parameters for the worklet (knee, detection fixed; no sidechain). */
export function toParams(c: CompSettings): CompressorParams {
  return {
    ...DEFAULT_COMPRESSOR_PARAMS,
    thresholdDb: c.thresholdDb,
    ratio: c.ratio,
    kneeDb: FIXED_KNEE_DB,
    attackMs: c.attackMs,
    releaseMs: c.releaseMs,
    makeupDb: c.makeupDb,
    detection: FIXED_DETECTION,
    sidechain: false,
  };
}

const COMP_KEYS: (keyof CompSettings)[] = [
  'thresholdDb',
  'ratio',
  'attackMs',
  'releaseMs',
  'makeupDb',
];

function compDiff(a: CompSettings, b: CompSettings): Partial<CompSettings> {
  const out: Partial<CompSettings> = {};
  for (const k of COMP_KEYS) if (a[k] !== b[k]) out[k] = b[k];
  return out;
}

/** True when any band is soloed or muted (only meaningful in multi mode). */
export function anySoloOrMute(s: MbSettings): boolean {
  return s.bands.some((b) => b.solo || b.muted);
}

/**
 * Matching as the engine should run it. A soloed or muted band makes B a part of the
 * sound on purpose; matching it to the full original would turn a soloed band up by as
 * much as 24 dB. So matching pauses while a band is soloed or muted (in multi mode).
 */
export function effectiveMatching(s: MbSettings): boolean {
  return s.matching && !(s.mode === 'multi' && anySoloOrMute(s));
}

/** Linear mask gain per band (0 or 1), the same rule as the splitter. */
export function maskGains(s: MbSettings): number[] {
  return bandGains(s.bands);
}

/** What the session must do to move the running chain from `a` to `b`. */
export interface SettingsDiff {
  mode?: Mode;
  crossovers: { index: 0 | 1; hz: number }[];
  bands: Partial<CompSettings>[];
  single: Partial<CompSettings>;
  solo: { band: number; on: boolean }[];
  mute: { band: number; on: boolean }[];
  /** New effective matching state, if it changed. */
  matching?: boolean;
  /** The heard (B) path changed level, so the loudness match should re-measure. */
  remeasure: boolean;
}

export function diffSettings(a: MbSettings, b: MbSettings): SettingsDiff {
  const d: SettingsDiff = {
    crossovers: [],
    bands: b.bands.map((nb, k) => compDiff(a.bands[k], nb)),
    single: compDiff(a.single, b.single),
    solo: [],
    mute: [],
    remeasure: false,
  };
  if (a.mode !== b.mode) d.mode = b.mode;
  ([0, 1] as const).forEach((i) => {
    if (a.crossovers[i] !== b.crossovers[i])
      d.crossovers.push({ index: i, hz: b.crossovers[i] });
  });
  b.bands.forEach((nb, k) => {
    if (nb.solo !== a.bands[k].solo) d.solo.push({ band: k, on: nb.solo });
    if (nb.muted !== a.bands[k].muted) d.mute.push({ band: k, on: nb.muted });
  });
  const ea = effectiveMatching(a);
  const eb = effectiveMatching(b);
  if (ea !== eb) d.matching = eb;
  const has = (p: object) => Object.keys(p).length > 0;
  const multiHeard =
    d.crossovers.length > 0 ||
    d.bands.some(has) ||
    d.solo.length > 0 ||
    d.mute.length > 0;
  const singleHeard = has(d.single);
  d.remeasure =
    d.mode !== undefined ||
    (b.mode === 'multi' && multiHeard) ||
    (b.mode === 'single' && singleHeard);
  return d;
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export interface MbPreset {
  id: string;
  label: string;
  /** One sentence: what to listen for. Required for "break it" presets. */
  listenFor?: string;
  /** Applied to the demo's initial settings (a preset always starts from the same place). */
  patch: MbPatch;
  kind?: 'starting-point' | 'break-it';
  /** Optional source to switch to. */
  source?: SourceId;
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export type CompControlKey = keyof CompSettings;

export interface NumericSpec {
  label: string;
  widget: 'knob' | 'slider';
  min: number;
  max: number;
  step?: number;
  scale: 'linear' | 'log';
  unit: 'db' | 'ms' | 'ratio' | 'hz';
  decimals?: number;
}

export const COMP_CONTROLS: Record<CompControlKey, NumericSpec> = {
  thresholdDb: {
    label: 'Threshold',
    widget: 'knob',
    min: -60,
    max: 0,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
  },
  ratio: {
    label: 'Ratio',
    widget: 'knob',
    min: 1,
    max: RATIO_INFINITY_AT,
    scale: 'log',
    unit: 'ratio',
  },
  attackMs: {
    label: 'Attack',
    widget: 'knob',
    min: 0.1,
    max: 500,
    scale: 'log',
    unit: 'ms',
  },
  releaseMs: {
    label: 'Release',
    widget: 'knob',
    min: 5,
    max: 3000,
    scale: 'log',
    unit: 'ms',
    decimals: 0,
  },
  makeupDb: {
    label: 'Makeup',
    widget: 'knob',
    min: -12,
    max: 24,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
  },
};

export const COMP_CONTROL_ORDER: readonly CompControlKey[] = [
  'thresholdDb',
  'ratio',
  'attackMs',
  'releaseMs',
  'makeupDb',
];

/** Everything a demo can reveal. */
export type MbControlKey =
  CompControlKey | 'crossovers' | 'soloMute' | 'mode' | 'matching';

/** Value shown on a knob (∞:1 sits at the top of the ratio knob). */
export function compControlValue(c: CompSettings, k: CompControlKey): number {
  const spec = COMP_CONTROLS[k];
  return Math.min(spec.max, Math.max(spec.min, c[k]));
}

// ---------------------------------------------------------------------------
// Formatting (fixed-width slots: every changing text has sizers)
// ---------------------------------------------------------------------------

/** "150 Hz", "2.5 kHz", "12.0 kHz". */
export function formatHz(hz: number): string {
  if (hz >= 1000) return `${(hz / 1000).toFixed(1)} kHz`;
  return `${Math.round(hz)} Hz`;
}

/** The frequency range a band covers, for its column header. */
export function bandRangeText(
  band: number,
  crossovers: readonly [number, number],
): string {
  if (band === 0) return `below ${formatHz(crossovers[0])}`;
  if (band === BAND_COUNT - 1) return `above ${formatHz(crossovers[1])}`;
  return `${formatHz(crossovers[0])} – ${formatHz(crossovers[1])}`;
}

/**
 * The widest texts bandRangeText can produce for a band, given the slider ranges
 * (tabular digits: every digit is the same width, so "888" stands for any 3 digits).
 */
export function bandRangeSizers(band: number): string[] {
  if (band === 0) return ['below 888 Hz', 'below 8.8 kHz'];
  if (band === BAND_COUNT - 1) return ['above 888 Hz', 'above 88.8 kHz'];
  return ['888 Hz – 88.8 kHz', '8.8 kHz – 88.8 kHz'];
}

function compLine(c: CompSettings, hide: readonly MbControlKey[]): string[] {
  const parts: [CompControlKey, string][] = [
    ['thresholdDb', `threshold ${formatDb(c.thresholdDb)}`],
    ['ratio', `ratio ${formatRatio(c.ratio)}`],
    ['attackMs', `attack ${formatMs(c.attackMs)}`],
    ['releaseMs', `release ${formatMs(c.releaseMs)}`],
    ['makeupDb', `makeup ${formatDb(c.makeupDb)}`],
  ];
  return parts.filter(([k]) => !hide.includes(k)).map(([, t]) => t);
}

function sameComp(a: CompSettings, b: CompSettings): boolean {
  return COMP_KEYS.every((k) => a[k] === b[k]);
}

/** One-line summary of the settings a demo keeps fixed (shown under the controls). */
export function describeFixed(
  s: MbSettings,
  shown: readonly MbControlKey[],
): string {
  const out: string[] = [];
  if (!shown.includes('crossovers'))
    out.push(
      `crossovers ${formatHz(s.crossovers[0])} and ${formatHz(s.crossovers[1])}`,
    );
  const bandsSame = s.bands.every((b) => sameComp(b, s.bands[0]));
  const comp = compLine(s.bands[0], shown);
  if (comp.length > 0) {
    if (bandsSame) out.push(`every band: ${comp.join(', ')}`);
    else
      s.bands.forEach((b, k) =>
        out.push(
          `${BAND_NAMES[k].toLowerCase()}: ${compLine(b, shown).join(', ')}`,
        ),
      );
  }
  out.push(`knee ${formatDb(FIXED_KNEE_DB)}, peak detection, no lookahead`);
  return out.join('; ');
}

// ---------------------------------------------------------------------------
// Match badge (the engine's badge, plus "paused while a band is soloed")
// ---------------------------------------------------------------------------

export const MATCH_PAUSED_TEXT = 'Matching paused: band solo/mute';

export const MB_BADGE_SIZERS: readonly string[] = [
  ...MATCH_BADGE_SIZERS,
  MATCH_PAUSED_TEXT,
];

export function mbMatchBadge(input: {
  running: boolean;
  settings: MbSettings;
  match: MatchInfo | null | undefined;
}): MatchBadge {
  const { settings: s } = input;
  if (s.matching && !effectiveMatching(s))
    return { state: 'off', text: MATCH_PAUSED_TEXT };
  return matchBadge({
    running: input.running,
    enabled: s.matching,
    match: input.match,
  });
}

// ---------------------------------------------------------------------------
// Band response plot maths
// ---------------------------------------------------------------------------

export interface BandCurves {
  freqs: number[];
  /** Complex response per band per frequency (re, im interleaved per point). */
  re: number[][];
  im: number[][];
}

/** Per-band complex responses on a log grid (recomputed only when the crossovers move). */
export function bandCurves(
  crossovers: readonly [number, number],
  points = 96,
  sampleRate = UI_SAMPLE_RATE,
): BandCurves {
  const freqs = logFrequencies(points, 20, 20000);
  const re: number[][] = [[], [], []];
  const im: number[][] = [[], [], []];
  for (const f of freqs) {
    const h = bandResponses(crossovers, f, sampleRate);
    h.forEach((c, k) => {
      re[k].push(c.re);
      im[k].push(c.im);
    });
  }
  return { freqs, re, im };
}

const db = (re: number, im: number) =>
  20 * Math.log10(Math.max(1e-9, Math.hypot(re, im)));

/** One band's magnitude (dB) with a gain offset (makeup + live gain reduction). */
export function bandCurveDb(
  c: BandCurves,
  band: number,
  gainDb: number,
): number[] {
  return c.freqs.map((_, i) => db(c.re[band][i], c.im[band][i]) + gainDb);
}

/**
 * Magnitude (dB) of the summed output: Σ mask_k · 10^(gain_k/20) · H_k. With every gain
 * at 0 dB and no solo/mute this is 0 dB everywhere (the flat LR4 sum).
 */
export function summedCurveDb(
  c: BandCurves,
  gainsDb: readonly number[],
  masks: readonly number[],
): number[] {
  return c.freqs.map((_, i) => {
    let re = 0;
    let im = 0;
    for (let k = 0; k < BAND_COUNT; k++) {
      const g = masks[k] * 10 ** (gainsDb[k] / 20);
      re += g * c.re[k][i];
      im += g * c.im[k][i];
    }
    return db(re, im);
  });
}

/** Neighbouring crossovers stay at least this far apart (re-exported for the UI text). */
export const MIN_CROSSOVER_SPACING = MIN_CROSSOVER_RATIO;
