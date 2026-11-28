/**
 * Loudness matching for honest A/B comparisons (spec.md section 5, "A/B honesty").
 *
 * Measurement: short-term RMS. The engine feeds each path through a rough K-weighting
 * pre-filter (two native biquads, see engine.ts) and reads blocks from an AnalyserNode.
 * Each block's mean square is integrated with a one-pole "sliding window" (time constant
 * `windowSec`, about the 400 ms of a short-term loudness meter). This is NOT a calibrated
 * BS.1770 / LUFS meter: no gating, no exact filter coefficients, and the analyser mixes
 * stereo to mono. It is good enough to cancel the "louder sounds better" bias.
 *
 * All functions here are pure and unit-tested; the engine only wires them to Web Audio.
 */

import { gainToDb } from './db';

export interface MatchOptions {
  /** Largest correction in either direction, in dB. */
  maxDb: number;
  /** Below this RMS (dBFS) a path counts as silent and the gain is held. */
  silenceDb: number;
  /** Time constant of the mean-square integrator (the "sliding window"), in seconds. */
  windowSec: number;
  /** Time constant of the gain smoothing, in seconds. */
  smoothingSec: number;
  /** `matched` is true once the applied gain is within this many dB of the target. */
  toleranceDb: number;
}

export const DEFAULT_MATCH_OPTIONS: Readonly<MatchOptions> = Object.freeze({
  maxDb: 24,
  silenceDb: -60,
  windowSec: 0.4,
  smoothingSec: 0.3,
  toleranceDb: 1,
});

/** Mean of squared samples. Non-finite samples count as 0. Empty block -> 0. */
export function meanSquare(block: ArrayLike<number>): number {
  const n = block.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = block[i];
    if (Number.isFinite(v)) sum += v * v;
  }
  return sum / n;
}

/** One-pole coefficient for a step of `dtSec` with time constant `tauSec` (0..1). */
function onePoleAlpha(dtSec: number, tauSec: number): number {
  if (!(dtSec > 0)) return 0;
  if (!(tauSec > 0)) return 1;
  return 1 - Math.exp(-dtSec / tauSec);
}

/**
 * Sliding-window mean square: exponential integration of block mean squares.
 * `prev === null` (no history yet) starts from the block value.
 */
export function integrateMeanSquare(
  prev: number | null,
  blockMeanSquare: number,
  dtSec: number,
  windowSec: number,
): number {
  if (prev === null) return blockMeanSquare;
  return prev + (blockMeanSquare - prev) * onePoleAlpha(dtSec, windowSec);
}

/**
 * Gain (dB) to apply to the wet (processed) path so its RMS equals the dry path's RMS.
 * Clamped to +/- `maxDb`. Returns `null` when either RMS is below `silenceDb` or not a
 * number: there is nothing to match, so the caller should hold its current gain.
 */
export function matchGainDb(
  rmsDry: number,
  rmsWet: number,
  options: Partial<MatchOptions> = {},
): number | null {
  const { maxDb, silenceDb } = { ...DEFAULT_MATCH_OPTIONS, ...options };
  const dryDb = gainToDb(rmsDry);
  const wetDb = gainToDb(rmsWet);
  if (!(dryDb >= silenceDb) || !(wetDb >= silenceDb)) return null;
  const raw = dryDb - wetDb;
  return Math.max(-maxDb, Math.min(maxDb, raw));
}

/** One smoothing step from `currentDb` towards `targetDb` (one-pole, never overshoots). */
export function smoothDb(
  currentDb: number,
  targetDb: number,
  dtSec: number,
  tauSec: number,
): number {
  const a = onePoleAlpha(dtSec, tauSec);
  if (a === 1) return targetDb;
  return currentDb + (targetDb - currentDb) * a;
}

export interface MatchState {
  /** Integrated mean square of the dry path (null until the first measurement). */
  msDry: number | null;
  /** Integrated mean square of the wet path before the matching gain. */
  msWet: number | null;
  /** Gain currently applied to the wet path, dB. */
  gainDb: number;
  /** Latest clamped target, or null when a path is silent. */
  targetDb: number | null;
  /** True when matching is on, measurable, not clamped and converged. */
  matched: boolean;
}

export function initialMatchState(): MatchState {
  return {
    msDry: null,
    msWet: null,
    gainDb: 0,
    targetDb: null,
    matched: false,
  };
}

/**
 * One controller tick. Feed it the mean square of the latest dry and wet blocks and the
 * time since the previous tick. Pure: returns a new state.
 * - disabled: gain 0 dB, not matched (measurement keeps running so re-enabling is quick)
 * - a path silent: gain held, not matched
 * - target at the clamp limit: not matched (the correction is not sufficient)
 */
export function matchStep(
  state: MatchState,
  blockMsDry: number,
  blockMsWet: number,
  dtSec: number,
  enabled: boolean,
  options: Partial<MatchOptions> = {},
): MatchState {
  const opts = { ...DEFAULT_MATCH_OPTIONS, ...options };
  const msDry = integrateMeanSquare(
    state.msDry,
    blockMsDry,
    dtSec,
    opts.windowSec,
  );
  const msWet = integrateMeanSquare(
    state.msWet,
    blockMsWet,
    dtSec,
    opts.windowSec,
  );
  const targetDb = matchGainDb(Math.sqrt(msDry), Math.sqrt(msWet), opts);
  if (!enabled) return { msDry, msWet, gainDb: 0, targetDb, matched: false };
  if (targetDb === null)
    return { msDry, msWet, gainDb: state.gainDb, targetDb, matched: false };
  const gainDb = smoothDb(state.gainDb, targetDb, dtSec, opts.smoothingSec);
  const clamped = Math.abs(targetDb) >= opts.maxDb;
  const matched = !clamped && Math.abs(targetDb - gainDb) <= opts.toleranceDb;
  return { msDry, msWet, gainDb, targetDb, matched };
}
