/**
 * Loudness matching for honest A/B comparisons (spec.md section 5, "A/B honesty").
 *
 * The match gain is a STATIC offset, not an automatic gain control. A controller that
 * follows short-term loudness would ride the wet gain so the processed signal's level
 * follows the dry signal's level, which restores the dry macro dynamics and cancels any
 * compression slower than its window (long releases, vocal leveling, bus glue). Then you
 * cannot tell which level changes come from the processor. So:
 *
 * - Measurement: integrated loudness of each path since the last (re)measure. The engine
 *   feeds each path through a rough K-weighting pre-filter (two native biquads, see
 *   engine.ts) and reads one block per tick from an AnalyserNode. Every block in which the
 *   DRY path is non-silent (level >= `silenceDb`, a simple absolute gate) adds the dry and
 *   the wet mean square, with equal weight, to two cumulative sums: integrated mean
 *   square = sum / count. Both sums cover the same blocks, gated on dry (the reference),
 *   so a gate or expander that silences parts of the wet path is measured as quieter
 *   rather than having its silent parts dropped.
 * - After `minMeasureSec` of gated material on both paths (default 3 s: at least one bar
 *   at 80 BPM, and long enough that one loud hit cannot dominate the mean), the gain is set
 *   to the target once, with a short glide (`glideSec`), and then held.
 * - Integration continues, so the estimate keeps improving. The held gain only moves if
 *   the estimate drifts more than `driftDb` away, at most once per `nudgeIntervalSec`, and
 *   then with a slow ramp (`nudgeSec`). Because the estimate is a cumulative mean, a phrase
 *   or a level ride moves it very little, so the gain never follows the music.
 * - `remeasureState()` restarts the integration while holding the current gain (call it
 *   after a processor parameter changes). While measuring, `matched` is false.
 *
 * This is NOT a calibrated BS.1770 / LUFS meter: no relative gate, no exact filter
 * coefficients, and the analyser mixes stereo to mono. It is good enough to cancel the
 * "louder sounds better" bias.
 *
 * All functions here are pure and unit-tested; the engine only wires them to Web Audio.
 */

import { gainToDb } from './db';

export interface MatchOptions {
  /** Largest correction in either direction, in dB. */
  maxDb: number;
  /** Blocks below this level (dBFS) are silence: gated out of the measurement. */
  silenceDb: number;
  /** Gated material needed on both paths before the gain is first set, in seconds. */
  minMeasureSec: number;
  /** Glide from the held gain to the first measured target, in seconds. */
  glideSec: number;
  /** After matching, the held gain only moves when the estimate is this many dB away. */
  driftDb: number;
  /** Ramp length of a drift correction, in seconds (slow on purpose). */
  nudgeSec: number;
  /** Minimum time between two gain changes, in seconds. */
  nudgeIntervalSec: number;
}

export const DEFAULT_MATCH_OPTIONS: Readonly<MatchOptions> = Object.freeze({
  maxDb: 24,
  silenceDb: -60,
  minMeasureSec: 3,
  glideSec: 0.5,
  driftDb: 1,
  nudgeSec: 3,
  nudgeIntervalSec: 5,
});

/**
 * A throttled timer (background tab) can deliver one block after a long gap. That block
 * still represents ~50 ms of audio, so it never adds more than this to the measured time.
 */
export const MAX_BLOCK_SEC = 0.25;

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

/** Gated, equal-weight cumulative mean square of one path. */
export interface PathIntegral {
  /** Sum of the mean squares of the non-silent blocks. */
  sum: number;
  /** Number of non-silent blocks. */
  count: number;
  /** Audio time covered by the non-silent blocks, seconds. */
  sec: number;
}

export const EMPTY_INTEGRAL: Readonly<PathIntegral> = Object.freeze({
  sum: 0,
  count: 0,
  sec: 0,
});

/**
 * Adds one block to an integral. Silent blocks (below `silenceDb`) and non-finite values
 * are gated out and leave the integral unchanged.
 */
export function accumulate(
  integral: PathIntegral,
  blockMeanSquare: number,
  dtSec: number,
  silenceDb: number,
): PathIntegral {
  if (!Number.isFinite(blockMeanSquare) || !(dtSec > 0)) return integral;
  if (!(gainToDb(Math.sqrt(blockMeanSquare)) >= silenceDb)) return integral;
  return {
    sum: integral.sum + blockMeanSquare,
    count: integral.count + 1,
    sec: integral.sec + Math.min(dtSec, MAX_BLOCK_SEC),
  };
}

/** Integrated mean square (sum / count), or null before the first non-silent block. */
export function integratedMeanSquare(integral: PathIntegral): number | null {
  return integral.count > 0 ? integral.sum / integral.count : null;
}

export type MatchPhase = 'measuring' | 'matched';

export interface MatchState {
  dry: PathIntegral;
  /** Wet path before the matching gain. */
  wet: PathIntegral;
  /** Gain held on the wet path, dB (where the engine ramps to). */
  gainDb: number;
  /** Integrated estimate of the matching gain, or null while still measuring. */
  targetDb: number | null;
  /** 'measuring' after a (re)set until the first estimate is applied, then 'matched'. */
  phase: MatchPhase;
  /** True when matching is on, the static gain is applied and it is not clamped. */
  matched: boolean;
  /** > 0 when this step changed `gainDb`: ramp to the new gain over this many seconds. */
  rampSec: number;
  /** Time since the last gain change, seconds. */
  sinceChangeSec: number;
}

/** Fresh state: nothing measured, gain `gainDb` (0 dB by default), measuring. */
export function initialMatchState(gainDb = 0): MatchState {
  return {
    dry: EMPTY_INTEGRAL,
    wet: EMPTY_INTEGRAL,
    gainDb,
    targetDb: null,
    phase: 'measuring',
    matched: false,
    rampSec: 0,
    sinceChangeSec: 0,
  };
}

/** Restarts the integration but holds the current gain until a new estimate is ready. */
export function remeasureState(state: MatchState): MatchState {
  return initialMatchState(state.gainDb);
}

/**
 * One controller tick. Feed it the mean square of the latest dry and wet blocks and the
 * time since the previous tick. Pure: returns a new state.
 * - measuring: gain held until both paths have `minMeasureSec` of gated material, then
 *   set to the integrated target once (`rampSec = glideSec`)
 * - matched: gain held; nudged to the estimate only if it drifted > `driftDb` and the
 *   last change is at least `nudgeIntervalSec` old (`rampSec = nudgeSec`)
 * - silence: gated out, so nothing changes (the gain is held)
 * - disabled: gain 0 dB, not matched (measurement keeps running)
 * - gain at the clamp limit: not matched (the correction is not sufficient)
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
  // One gate for both paths, decided by the dry (reference) block.
  const gate = accumulate(state.dry, blockMsDry, dtSec, opts.silenceDb);
  const counted = gate !== state.dry;
  const dry = gate;
  const wet = counted
    ? {
        sum: state.wet.sum + (Number.isFinite(blockMsWet) ? blockMsWet : 0),
        count: state.wet.count + 1,
        sec: state.wet.sec + Math.min(dtSec, MAX_BLOCK_SEC),
      }
    : state.wet;
  const msDry = integratedMeanSquare(dry);
  const msWet = integratedMeanSquare(wet);
  const ready =
    msDry !== null &&
    msWet !== null &&
    dry.sec >= opts.minMeasureSec &&
    wet.sec >= opts.minMeasureSec;
  const targetDb = ready
    ? matchGainDb(Math.sqrt(msDry), Math.sqrt(msWet), opts)
    : null;
  const sinceChangeSec = state.sinceChangeSec + (dtSec > 0 ? dtSec : 0);
  const base = { dry, wet, targetDb, rampSec: 0, sinceChangeSec };

  if (!enabled)
    return { ...base, gainDb: 0, phase: state.phase, matched: false };
  let { gainDb, phase } = state;
  let rampSec = 0;
  if (targetDb !== null) {
    if (phase === 'measuring') {
      gainDb = targetDb;
      phase = 'matched';
      rampSec = opts.glideSec;
    } else if (
      Math.abs(targetDb - gainDb) > opts.driftDb &&
      sinceChangeSec >= opts.nudgeIntervalSec
    ) {
      gainDb = targetDb;
      rampSec = opts.nudgeSec;
    }
  }
  const clamped = Math.abs(gainDb) >= opts.maxDb;
  return {
    ...base,
    gainDb,
    phase,
    matched: phase === 'matched' && !clamped,
    rampSec,
    sinceChangeSec: rampSec > 0 ? 0 : sinceChangeSec,
  };
}
