/**
 * Pure model for the compression lesson demos: stem catalogue, settings, control specs and
 * the small offline simulations drawn by the plots. No Web Audio and no UI here, so all of
 * it is unit-tested. The DSP maths is NOT duplicated: the plots call the same functions as
 * the AudioWorklet (src/audio/compressor-core.ts).
 */

import {
  type CompressorParams,
  DEFAULT_COMPRESSOR_PARAMS,
  LEVEL_FLOOR_DB,
  MAX_LOOKAHEAD_MS,
  gainComputerDb,
  meanSquareStep,
  sanitizeParams,
  smoothBranchingStep,
  timeCoef,
} from '../../audio/compressor-core';

// ---------------------------------------------------------------------------
// Stems (spec.md section 6: Song A and Song B never play together)
// ---------------------------------------------------------------------------

export type SongId = 'A' | 'B';

export interface StemEntry {
  song: SongId;
  label: string;
}

/** Stems the lesson uses. Ids match public/audio/manifest.json. */
export const STEMS = {
  drums_140: { song: 'A', label: 'Drums (Song A, 140 bpm)' },
  kick_140: { song: 'A', label: 'Kick (Song A, 140 bpm, dry)' },
  bass_140: { song: 'A', label: 'Bass (Song A, 140 bpm)' },
  vocals_lead_150_dry: {
    song: 'B',
    label: 'Lead vocal (Song B, 150 bpm, dry)',
  },
} as const satisfies Record<string, StemEntry>;

export type StemId = keyof typeof STEMS;

export function isStemId(v: unknown): v is StemId {
  return typeof v === 'string' && Object.hasOwn(STEMS, v);
}

/**
 * What a demo plays: one main stem, plus an optional key stem that drives the sidechain
 * (and is heard too, un-compressed). Both must come from the same song.
 */
export interface SourceChoice {
  stem: StemId;
  keyStem?: StemId;
}

/** "bass_140" or "bass_140+kick_140" (main + sidechain key). */
export function sourceId(s: SourceChoice): string {
  return s.keyStem ? `${s.stem}+${s.keyStem}` : s.stem;
}

/** Inverse of sourceId(). Throws on unknown stems or a key from another song. */
export function parseSourceId(id: string): SourceChoice {
  const [stem, keyStem, extra] = id.split('+');
  if (!isStemId(stem) || extra !== undefined)
    throw new Error(`Unknown stem "${id}".`);
  if (keyStem === undefined) return { stem };
  if (!isStemId(keyStem)) throw new Error(`Unknown key stem "${keyStem}".`);
  assertSameSong(stem, keyStem);
  return { stem, keyStem };
}

export function sourceLabel(s: SourceChoice): string {
  if (!s.keyStem) return STEMS[s.stem].label;
  return `${STEMS[s.stem].label.split(' (')[0]} with ${STEMS[s.keyStem].label
    .split(' (')[0]
    .toLowerCase()} on the sidechain (Song ${STEMS[s.stem].song})`;
}

/** Song-mixing guard for demo configuration (the engine checks again before loading). */
export function assertSameSong(a: StemId, b: StemId): void {
  if (STEMS[a].song !== STEMS[b].song)
    throw new Error(
      `${a} (Song ${STEMS[a].song}) and ${b} (Song ${STEMS[b].song}) come from different songs and must never play together.`,
    );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Everything a demo can set: the compressor parameters plus lookahead and the blend. */
export interface DemoSettings extends CompressorParams {
  /** Audio-path lookahead, ms. Changing it rebuilds the compressor node. */
  lookaheadMs: number;
  /** Compressed share of the output, 0..1 (1 = normal insert, below 1 = parallel). */
  mix: number;
  /** Loudness-matched A/B (on by default, spec.md section 5). */
  matching: boolean;
}

export const DEFAULT_SETTINGS: Readonly<DemoSettings> = {
  ...DEFAULT_COMPRESSOR_PARAMS,
  lookaheadMs: 0,
  mix: 1,
  matching: true,
};

/** Ratios at or above this are treated (and shown) as infinity: a limiter. */
export const RATIO_INFINITY_AT = 50;

export function normalizeRatio(r: number): number {
  return r >= RATIO_INFINITY_AT ? Infinity : r;
}

/** Merges a patch into settings, clamping everything to the engine's ranges. */
export function applySettings(
  base: DemoSettings,
  patch: Partial<DemoSettings>,
): DemoSettings {
  const p: Partial<CompressorParams> = { ...patch };
  if (patch.ratio !== undefined) p.ratio = normalizeRatio(patch.ratio);
  const params = sanitizeParams(base, p);
  const look =
    typeof patch.lookaheadMs === 'number' && !Number.isNaN(patch.lookaheadMs)
      ? Math.min(MAX_LOOKAHEAD_MS, Math.max(0, patch.lookaheadMs))
      : base.lookaheadMs;
  const mix =
    typeof patch.mix === 'number' && !Number.isNaN(patch.mix)
      ? Math.min(1, Math.max(0, patch.mix))
      : base.mix;
  const matching =
    typeof patch.matching === 'boolean' ? patch.matching : base.matching;
  return { ...params, lookaheadMs: look, mix, matching };
}

/** The compressor parameters only (what the worklet receives). */
export function compressorParams(s: DemoSettings): CompressorParams {
  return {
    thresholdDb: s.thresholdDb,
    ratio: s.ratio,
    kneeDb: s.kneeDb,
    attackMs: s.attackMs,
    releaseMs: s.releaseMs,
    makeupDb: s.makeupDb,
    detection: s.detection,
    rmsMs: s.rmsMs,
    sidechain: s.sidechain,
  };
}

/** Keys of compressor parameters that differ between two settings objects. */
export function changedParams(
  a: DemoSettings,
  b: DemoSettings,
): Partial<CompressorParams> {
  const pa = compressorParams(a);
  const pb = compressorParams(b);
  const out: Partial<CompressorParams> = {};
  for (const k of Object.keys(pb) as (keyof CompressorParams)[])
    if (pa[k] !== pb[k]) (out as Record<string, unknown>)[k] = pb[k];
  return out;
}

// ---------------------------------------------------------------------------
// Presets (task 3.2 refines these; "break it" presets exaggerate on purpose)
// ---------------------------------------------------------------------------

export interface CompressionPreset {
  id: string;
  label: string;
  /** One sentence: what to listen for. */
  listenFor?: string;
  settings: Partial<DemoSettings>;
  /** "break-it" presets exaggerate a setting so its side effect is obvious. */
  kind?: 'starting-point' | 'break-it';
  /** Optional stem to switch to when the preset is chosen. */
  stem?: StemId;
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export type NumericControlKey =
  | 'thresholdDb'
  | 'ratio'
  | 'kneeDb'
  | 'attackMs'
  | 'releaseMs'
  | 'makeupDb'
  | 'rmsMs'
  | 'lookaheadMs'
  | 'mix';

export type ControlKey =
  NumericControlKey | 'detection' | 'sidechain' | 'matching';

export const CONTROL_ORDER: readonly ControlKey[] = [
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
];

export interface NumericControlSpec {
  label: string;
  widget: 'knob' | 'slider';
  min: number;
  max: number;
  step?: number;
  scale: 'linear' | 'log';
  unit: 'db' | 'ms' | 'ratio' | 'pct';
  decimals?: number;
}

export const NUMERIC_CONTROLS: Record<NumericControlKey, NumericControlSpec> = {
  thresholdDb: {
    label: 'Threshold',
    widget: 'slider',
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
  kneeDb: {
    label: 'Knee',
    widget: 'knob',
    min: 0,
    max: 24,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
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
    label: 'Makeup gain',
    widget: 'knob',
    min: -12,
    max: 24,
    step: 0.5,
    scale: 'linear',
    unit: 'db',
  },
  rmsMs: {
    label: 'RMS window',
    widget: 'knob',
    min: 1,
    max: 300,
    scale: 'log',
    unit: 'ms',
  },
  lookaheadMs: {
    label: 'Lookahead',
    widget: 'slider',
    min: 0,
    max: MAX_LOOKAHEAD_MS,
    step: 0.5,
    scale: 'linear',
    unit: 'ms',
  },
  mix: {
    label: 'Mix (compressed share)',
    widget: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 'linear',
    unit: 'pct',
  },
};

export function isNumericControl(k: ControlKey): k is NumericControlKey {
  return Object.hasOwn(NUMERIC_CONTROLS, k);
}

/** Value shown by a numeric control (ratio infinity sits at the top of the knob). */
export function controlValue(s: DemoSettings, k: NumericControlKey): number {
  const v = s[k];
  if (k === 'ratio') return Math.min(RATIO_INFINITY_AT, v);
  const spec = NUMERIC_CONTROLS[k];
  return Math.min(spec.max, Math.max(spec.min, v));
}

export function formatRatio(r: number): string {
  if (r >= RATIO_INFINITY_AT) return '∞:1';
  return `${r < 10 ? r.toFixed(1) : Math.round(r)}:1`;
}

export function formatDb(db: number, decimals = 1): string {
  if (!Number.isFinite(db) || db <= LEVEL_FLOOR_DB)
    return db > 0 ? '+∞ dB' : '−∞ dB';
  const s = Math.abs(db).toFixed(decimals);
  const sign = db < 0 && Number(s) !== 0 ? '−' : '';
  return `${sign}${s} dB`;
}

export function formatMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')} s`;
  return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

/** One-line summary of the settings a demo keeps fixed (shown under the controls). */
export function describeSettings(
  s: DemoSettings,
  hide: readonly ControlKey[],
): string {
  const parts: [ControlKey, string][] = [
    ['thresholdDb', `threshold ${formatDb(s.thresholdDb)}`],
    ['ratio', `ratio ${formatRatio(s.ratio)}`],
    ['kneeDb', `knee ${formatDb(s.kneeDb)}`],
    ['attackMs', `attack ${formatMs(s.attackMs)}`],
    ['releaseMs', `release ${formatMs(s.releaseMs)}`],
    ['makeupDb', `makeup ${formatDb(s.makeupDb)}`],
    [
      'detection',
      s.detection === 'rms'
        ? `RMS detection (${formatMs(s.rmsMs)})`
        : 'peak detection',
    ],
    ['lookaheadMs', `lookahead ${formatMs(s.lookaheadMs)}`],
  ];
  if (s.mix < 1) parts.push(['mix', `mix ${Math.round(s.mix * 100)}%`]);
  return parts
    .filter(([k]) => !hide.includes(k))
    .map(([, t]) => t)
    .join(', ');
}

// ---------------------------------------------------------------------------
// Static curve
// ---------------------------------------------------------------------------

/** Output level (dB) for a steady input level: the static curve plus makeup. */
export function staticOutputDb(xG: number, s: DemoSettings): number {
  return gainComputerDb(xG, s.thresholdDb, s.ratio, s.kneeDb) + s.makeupDb;
}

/** Steady-state gain reduction (dB, >= 0) for an input level. Makeup not included. */
export function staticReductionDb(xG: number, s: DemoSettings): number {
  return Math.max(0, xG - gainComputerDb(xG, s.thresholdDb, s.ratio, s.kneeDb));
}

// ---------------------------------------------------------------------------
// Offline simulations for the plots
// ---------------------------------------------------------------------------

export interface EnvelopeSim {
  /** Time of each point, ms. */
  tMs: number[];
  /** Input level, dB (a burst 20 dB over the threshold). */
  inputDb: number[];
  /** Gain reduction the static curve asks for, dB (<= 0). */
  targetDb: number[];
  /** Gain reduction after attack/release smoothing, dB (<= 0). */
  grDb: number[];
  burstStartMs: number;
  burstEndMs: number;
}

/**
 * Gain reduction over time for a level burst: quiet (threshold − 20 dB), then loud
 * (threshold + 20 dB) for `burstMs`, then quiet again. Uses the worklet's own detector
 * step (smooth branching peak detector, log domain), simulated at `rate` Hz.
 */
export function simulateEnvelope(
  s: DemoSettings,
  opts: { burstMs?: number; totalMs?: number; rate?: number } = {},
): EnvelopeSim {
  const rate = opts.rate ?? 4000;
  const burstMs = opts.burstMs ?? 200;
  const totalMs = opts.totalMs ?? Math.max(700, 60 + burstMs + 440);
  const start = 60;
  const end = start + burstMs;
  const aA = timeCoef(s.attackMs, rate);
  const aR = timeCoef(s.releaseMs, rate);
  const n = Math.round((totalMs / 1000) * rate);
  const sim: EnvelopeSim = {
    tMs: [],
    inputDb: [],
    targetDb: [],
    grDb: [],
    burstStartMs: start,
    burstEndMs: end,
  };
  let yL = 0;
  for (let i = 0; i < n; i++) {
    const t = (i / rate) * 1000;
    const x = t >= start && t < end ? s.thresholdDb + 20 : s.thresholdDb - 20;
    const xL = staticReductionDb(x, s);
    yL = smoothBranchingStep(yL, xL, aA, aR);
    sim.tMs.push(t);
    sim.inputDb.push(x);
    sim.targetDb.push(-xL);
    sim.grDb.push(-yL);
  }
  return sim;
}

export interface DetectorSim {
  tMs: number[];
  /** The test signal itself (for drawing). */
  signal: number[];
  peakLevelDb: number[];
  rmsLevelDb: number[];
  peakGrDb: number[];
  rmsGrDb: number[];
}

/**
 * Peak versus RMS detection on a synthetic drum-like hit: a 4 ms near-full-scale click,
 * then a sustained 110 Hz tone at −12 dBFS peak. Both detectors feed the same gain computer
 * and attack/release smoothing as the worklet.
 */
export function simulateDetection(
  s: DemoSettings,
  opts: { totalMs?: number; rate?: number } = {},
): DetectorSim {
  const rate = opts.rate ?? 8000;
  const totalMs = opts.totalMs ?? 300;
  const n = Math.round((totalMs / 1000) * rate);
  const aA = timeCoef(s.attackMs, rate);
  const aR = timeCoef(s.releaseMs, rate);
  const aRms = timeCoef(s.rmsMs, rate);
  const floorMs = 10 ** (LEVEL_FLOOR_DB / 10);
  const out: DetectorSim = {
    tMs: [],
    signal: [],
    peakLevelDb: [],
    rmsLevelDb: [],
    peakGrDb: [],
    rmsGrDb: [],
  };
  let ms = 0;
  let yP = 0;
  let yR = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const tMs = t * 1000;
    let x = 0;
    if (tMs >= 20 && tMs < 24) x = 0.9 * Math.sin(2 * Math.PI * 900 * t);
    if (tMs >= 20) x += 0.25 * Math.sin(2 * Math.PI * 110 * (t - 0.02));
    const peakDb = Math.max(
      LEVEL_FLOOR_DB,
      x === 0 ? LEVEL_FLOOR_DB : 20 * Math.log10(Math.abs(x)),
    );
    ms = meanSquareStep(ms, x * x, aRms);
    const rmsDb = ms > floorMs ? 10 * Math.log10(ms) : LEVEL_FLOOR_DB;
    yP = smoothBranchingStep(yP, staticReductionDb(peakDb, s), aA, aR);
    yR = smoothBranchingStep(yR, staticReductionDb(rmsDb, s), aA, aR);
    out.tMs.push(tMs);
    out.signal.push(x);
    out.peakLevelDb.push(peakDb);
    out.rmsLevelDb.push(rmsDb);
    out.peakGrDb.push(-yP);
    out.rmsGrDb.push(-yR);
  }
  return out;
}

/**
 * Reduces a long series to at most `buckets` points, keeping each bucket's minimum
 * (deepest gain reduction) so short spikes are not lost when drawing.
 */
export function bucketMin(
  values: readonly number[],
  buckets: number,
): number[] {
  if (values.length <= buckets) return [...values];
  const out: number[] = [];
  for (let b = 0; b < buckets; b++) {
    const a = Math.floor((b / buckets) * values.length);
    const e = Math.max(a + 1, Math.floor(((b + 1) / buckets) * values.length));
    let m = Infinity;
    for (let i = a; i < e; i++) if (values[i] < m) m = values[i];
    out.push(m);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Live metering helpers
// ---------------------------------------------------------------------------

export interface BlockLevels {
  peakDb: number;
  rmsDb: number;
}

/** Sample peak and RMS of a block, dBFS, floored at LEVEL_FLOOR_DB. */
export function blockLevels(buf: ArrayLike<number>): BlockLevels {
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    if (!Number.isFinite(v)) continue;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sum += v * v;
    n++;
  }
  const toDb = (a: number) =>
    a > 0 ? Math.max(LEVEL_FLOOR_DB, 20 * Math.log10(a)) : LEVEL_FLOOR_DB;
  return { peakDb: toDb(peak), rmsDb: toDb(n ? Math.sqrt(sum / n) : 0) };
}

/**
 * "Level spread" used by the dynamic range demo: the 95th minus the 10th percentile of a
 * series of short-term levels, with everything below `floorDb` treated as `floorDb`.
 * A simple, honest stand-in for dynamic range over a few seconds (not a standard metric).
 */
export function levelSpreadDb(
  levelsDb: readonly number[],
  floorDb = -60,
): number {
  if (levelsDb.length < 2) return 0;
  const v = levelsDb
    .map((x) => (Number.isFinite(x) ? Math.max(floorDb, x) : floorDb))
    .sort((a, b) => a - b);
  const pick = (q: number) =>
    v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))];
  return pick(0.95) - pick(0.1);
}
