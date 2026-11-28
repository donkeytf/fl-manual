/**
 * Pure game logic for the ear-training mini-games (no DOM, no Web Audio): a seeded RNG,
 * round generation, answer checking, scoring and streaks, adaptive difficulty, and the stem
 * choice. The stem choice obeys the song rule (spec section 6): a round plays one stem or a
 * same-song set, never stems from Song A and Song B together.
 */

import type { GraphBand } from '../../audio/eq-graph';
import {
  type StemInfo,
  type Song,
  validateStemSet,
} from '../../audio/manifest';

/* ---------------------------------------------------------------- RNG */

export type Rng = () => number;

/** mulberry32: a small, fast seeded generator. Returns floats in [0, 1). */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform integer in [0, n). */
export function randInt(rng: Rng, n: number): number {
  return Math.min(n - 1, Math.floor(rng() * n));
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[randInt(rng, items.length)]!;
}

/** Uniform in [lo, hi], rounded to `step` (lo and hi must be multiples of `step`). */
function randRange(rng: Rng, lo: number, hi: number, step: number): number {
  const steps = Math.round((hi - lo) / step);
  return lo + randInt(rng, steps + 1) * step;
}

/* -------------------------------------------------------- difficulty */

/** Octave-band centres, Hz (ISO). */
export const BAND_CENTRES_ALL: readonly number[] = [
  31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
];

const CENTRES_BY_COUNT: Record<number, readonly number[]> = {
  3: [125, 1000, 8000],
  5: [63, 250, 1000, 4000, 16000],
  10: BAND_CENTRES_ALL,
};

export function bandCentres(n: number): number[] {
  const c = CENTRES_BY_COUNT[n];
  if (!c) throw new Error(`Unsupported band count ${n} (use 3, 5 or 10).`);
  return [...c];
}

export interface BandLevel {
  /** How many octave bands the boost might be in. */
  bands: number;
  boostDb: number;
}

/** Level 0 is the easiest. Every level only ever gets harder: more bands or a smaller boost. */
export const BAND_LEVELS: readonly BandLevel[] = [
  { bands: 3, boostDb: 12 },
  { bands: 5, boostDb: 12 },
  { bands: 5, boostDb: 9 },
  { bands: 10, boostDb: 9 },
  { bands: 10, boostDb: 6 },
];

export const BAND_Q = 1.4;

export interface CompressionLevel {
  ratio: readonly [number, number];
  thresholdDb: readonly [number, number];
}

/** Level 0: heavy, obvious squash. Level 4: gentle compression that takes real listening. */
export const COMPRESSION_LEVELS: readonly CompressionLevel[] = [
  { ratio: [10, 12], thresholdDb: [-34, -30] },
  { ratio: [6, 8], thresholdDb: [-32, -28] },
  { ratio: [4, 6], thresholdDb: [-30, -24] },
  { ratio: [3, 4], thresholdDb: [-28, -22] },
  { ratio: [2, 3], thresholdDb: [-26, -20] },
];

export const MAX_LEVEL = BAND_LEVELS.length - 1;

const RATIO_CHOICES: readonly (readonly number[])[] = [
  [2, 4, 8],
  [2, 4, 8],
  [2, 3, 4, 6, 8],
  [2, 3, 4, 6, 8],
  [1.5, 2, 3, 4, 6, 8],
];

/** The ratios offered in the "which ratio?" mode at this level. */
export function ratioChoices(level: number): number[] {
  return [...RATIO_CHOICES[clampLevel(level)]!];
}

function clampLevel(level: number): number {
  return Math.max(0, Math.min(MAX_LEVEL, Math.floor(level)));
}

/* -------------------------------------------------------------- stems */

export interface StemSetDef {
  ids: readonly string[];
  label: string;
}

export interface StemChoice {
  ids: string[];
  label: string;
  song: Song;
  /** Stable identity of the set, used to avoid immediate repeats. */
  key: string;
}

/** Broadband material, so a boost in any octave band is audible. */
export const BAND_STEM_SETS: readonly StemSetDef[] = [
  { ids: ['drums_140'], label: 'drums' },
  { ids: ['synths_140_wet'], label: 'synths' },
  {
    ids: ['drums_140', 'bass_140', 'synths_140_wet'],
    label: 'drums, bass and synths',
  },
  { ids: ['vocals_150_wet'], label: 'full vocal mix' },
];

export const COMPRESSION_STEM_SETS: readonly StemSetDef[] = [
  { ids: ['drums_140'], label: 'drums' },
  { ids: ['bass_140'], label: 'bass' },
  { ids: ['vocals_lead_150_dry'], label: 'lead vocal (dry)' },
  { ids: ['vocals_150_wet'], label: 'full vocal mix' },
];

function resolveSet(
  def: StemSetDef,
  stems: readonly StemInfo[],
): StemInfo[] | null {
  const infos: StemInfo[] = [];
  for (const id of def.ids) {
    const s = stems.find((x) => x.id === id);
    if (!s) return null;
    infos.push(s);
  }
  try {
    validateStemSet(infos); // one song, one tempo, one length
  } catch {
    return null;
  }
  return infos;
}

/** The sets whose stems all exist and belong to one song. */
export function availableStemSets(
  defs: readonly StemSetDef[],
  stems: readonly StemInfo[],
): StemSetDef[] {
  return defs.filter((d) => resolveSet(d, stems) !== null);
}

export function chooseStem(
  rng: Rng,
  defs: readonly StemSetDef[],
  stems: readonly StemInfo[],
  prevKey: string | null,
): StemChoice {
  const ok = availableStemSets(defs, stems);
  if (ok.length === 0) throw new Error('No playable stem set in the manifest.');
  const keyOf = (d: StemSetDef) => d.ids.join('+');
  const fresh = ok.filter((d) => keyOf(d) !== prevKey);
  const def = pick(rng, fresh.length > 0 ? fresh : ok);
  const infos = resolveSet(def, stems)!;
  return {
    ids: [...def.ids],
    label: def.label,
    song: infos[0]!.song,
    key: keyOf(def),
  };
}

/* ------------------------------------------------------------- rounds */

export interface BandRound {
  game: 'band';
  id: number;
  level: number;
  stem: StemChoice;
  centres: number[];
  targetIndex: number;
  boostDb: number;
  q: number;
}

export type CompressionMode = 'detect' | 'ratio';

export interface CompressionSettings {
  thresholdDb: number;
  ratio: number;
  kneeDb: number;
  attackMs: number;
  releaseMs: number;
}

export interface CompressionRound {
  game: 'compression';
  id: number;
  level: number;
  mode: CompressionMode;
  stem: StemChoice;
  /** detect mode: which of A/B holds the compressed copy. In ratio mode A is the original. */
  compressedIsA: boolean;
  params: CompressionSettings;
  /** ratio mode only: the offered ratios. */
  ratioChoices?: number[];
}

export type Round = BandRound | CompressionRound;
export type Answer = number | 'A' | 'B';

export function generateBandRound(
  rng: Rng,
  level: number,
  prev: BandRound | null,
  stems: readonly StemInfo[],
): BandRound {
  const lv = clampLevel(level);
  const def = BAND_LEVELS[lv]!;
  const centres = bandCentres(def.bands);
  const stem = chooseStem(rng, BAND_STEM_SETS, stems, prev?.stem.key ?? null);
  const prevCentre = prev ? prev.centres[prev.targetIndex] : undefined;
  const options = centres
    .map((_, i) => i)
    .filter((i) => centres[i] !== prevCentre);
  const targetIndex = pick(rng, options);
  return {
    game: 'band',
    id: (prev?.id ?? 0) + 1,
    level: lv,
    stem,
    centres,
    targetIndex,
    boostDb: def.boostDb,
    q: BAND_Q,
  };
}

export function generateCompressionRound(
  rng: Rng,
  level: number,
  mode: CompressionMode,
  prev: CompressionRound | null,
  stems: readonly StemInfo[],
): CompressionRound {
  const lv = clampLevel(level);
  const def = COMPRESSION_LEVELS[lv]!;
  const stem = chooseStem(
    rng,
    COMPRESSION_STEM_SETS,
    stems,
    prev?.stem.key ?? null,
  );
  const choices = mode === 'ratio' ? ratioChoices(lv) : undefined;
  let ratio: number;
  if (choices) {
    const prevRatio = prev?.mode === 'ratio' ? prev.params.ratio : undefined;
    const options = choices.filter((r) => r !== prevRatio);
    ratio = pick(rng, options.length > 0 ? options : choices);
  } else {
    ratio = randRange(rng, def.ratio[0], def.ratio[1], 0.5);
  }
  const params: CompressionSettings = {
    thresholdDb: randRange(rng, def.thresholdDb[0], def.thresholdDb[1], 1),
    ratio,
    kneeDb: randRange(rng, 0, 6, 1),
    attackMs: randRange(rng, 3, 20, 1),
    releaseMs: randRange(rng, 80, 300, 5),
  };
  let compressedIsA = mode === 'detect' ? rng() < 0.5 : false;
  const same =
    prev !== null &&
    prev.stem.key === stem.key &&
    prev.compressedIsA === compressedIsA &&
    prev.params.ratio === ratio;
  if (same && mode === 'detect') compressedIsA = !compressedIsA;
  return {
    game: 'compression',
    id: (prev?.id ?? 0) + 1,
    level: lv,
    mode,
    stem,
    compressedIsA,
    params,
    ...(choices ? { ratioChoices: choices } : {}),
  };
}

/* ------------------------------------------------------------ answers */

export function correctAnswer(round: Round): Answer {
  if (round.game === 'band') return round.targetIndex;
  if (round.mode === 'ratio') return round.params.ratio;
  return round.compressedIsA ? 'A' : 'B';
}

export function checkAnswer(round: Round, answer: Answer): boolean {
  return answer === correctAnswer(round);
}

/** The answers in the order their buttons and number keys appear. */
export function answerList(round: Round): Answer[] {
  if (round.game === 'band') return round.centres.map((_, i) => i);
  if (round.mode === 'ratio') return [...(round.ratioChoices ?? [])];
  return ['A', 'B'];
}

/** Number key to answer: 1-9, then 0 for the tenth. Null if the key maps to nothing. */
export function answerFromKey(round: Round, key: string): Answer | null {
  if (!/^[0-9]$/.test(key)) return null;
  const index = key === '0' ? 9 : Number(key) - 1;
  return answerList(round)[index] ?? null;
}

export function keyForAnswer(round: Round, answer: Answer): string | null {
  const index = answerList(round).indexOf(answer);
  if (index < 0) return null;
  return index === 9 ? '0' : String(index + 1);
}

/** The peaking boost of a band round, as the EQ graph and plot maths take it. */
export function boostBand(round: BandRound): GraphBand {
  return {
    id: 'target',
    type: 'peaking',
    frequency: round.centres[round.targetIndex]!,
    q: round.q,
    gainDb: round.boostDb,
  };
}

/** A boost at any band of the round, e.g. the player's wrong guess. */
export function boostAt(round: BandRound, index: number): GraphBand {
  return { ...boostBand(round), frequency: round.centres[index]! };
}

export function formatHz(f: number): string {
  return f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`;
}

/* ------------------------------------------------------------ scoring */

export interface Score {
  points: number;
  streak: number;
  bestStreak: number;
  rounds: number;
  correct: number;
}

export function initialScore(): Score {
  return { points: 0, streak: 0, bestStreak: 0, rounds: 0, correct: 0 };
}

/** 10 per level step, plus 5 for each answer already in the streak (capped at 5). */
export function roundPoints(level: number, streakBefore: number): number {
  return (
    10 * (clampLevel(level) + 1) + 5 * Math.min(Math.max(streakBefore, 0), 5)
  );
}

export function applyResult(
  score: Score,
  correct: boolean,
  level: number,
): Score {
  const streak = correct ? score.streak + 1 : 0;
  return {
    points: score.points + (correct ? roundPoints(level, score.streak) : 0),
    streak,
    bestStreak: Math.max(score.bestStreak, streak),
    rounds: score.rounds + 1,
    correct: score.correct + (correct ? 1 : 0),
  };
}

/* --------------------------------------------------- adaptive difficulty */

export interface Adaptive {
  level: number;
  /** Correct answers in a row at this level. */
  run: number;
}

export const STEP_UP_AFTER = 3;

export function initialAdaptive(level = 0): Adaptive {
  return { level: clampLevel(level), run: 0 };
}

/** Up one level after `k` correct in a row, down one (to a floor of 0) after a miss. */
export function stepAdaptive(
  state: Adaptive,
  correct: boolean,
  maxLevel: number = MAX_LEVEL,
  k: number = STEP_UP_AFTER,
): Adaptive {
  if (!correct) return { level: Math.max(0, state.level - 1), run: 0 };
  const run = state.run + 1;
  if (run >= k && state.level < maxLevel)
    return { level: state.level + 1, run: 0 };
  return { level: state.level, run: state.level < maxLevel ? run : 0 };
}
