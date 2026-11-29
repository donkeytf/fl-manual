/**
 * Loudness-matched bypass for one bass chain stage (spec §5: A/B must not be "louder sounds
 * better"). Pure: bass-graph.ts feeds it block mean squares from two taps and applies the result.
 *
 * The stage's output (with the stage on) is the reference; the stage's input, which is what the
 * bypass plays, gets a static trim so both sit at the same loudness. It reuses loudness.ts's
 * controller with drift correction switched off, so it is a static offset, not an AGC:
 *
 * - integrated, silence-gated mean squares (the gate is decided by the reference block);
 * - the trim is held (0 dB at first, the previous value after a re-measure) until both taps
 *   have STAGE_MATCH_MEASURE_SEC of gated material, then set once and held;
 * - `stageRemeasure` restarts the integration and holds the trim (knob drags, debounced);
 *   `stageMatchReset` also drops the trim to 0 dB (presets, large changes);
 * - clamped to ±24 dB; at the clamp the stage does not count as matched.
 *
 * The taps sit before the stage's wet and dry gains, so measuring works whether or not the stage
 * is bypassed at that moment.
 */

import {
  type MatchOptions,
  type MatchState,
  initialMatchState,
  matchStep,
  remeasureState,
} from './loudness';

/** Gated material needed on both taps before the trim is set, s. */
export const STAGE_MATCH_MEASURE_SEC = 2;

export const STAGE_MATCH_OPTIONS: Readonly<Partial<MatchOptions>> =
  Object.freeze({
    minMeasureSec: STAGE_MATCH_MEASURE_SEC,
    // static offset: once matched, never follow the music
    driftDb: Infinity,
  });

export type StageMatchState = MatchState;

export function stageMatchReset(): StageMatchState {
  return initialMatchState(0);
}

export function stageRemeasure(s: StageMatchState): StageMatchState {
  return remeasureState(s);
}

/**
 * One tick: `msIn` = mean square of the stage input block (what bypass plays), `msOut` = of the
 * stage output block (the reference). `gainDb` of the result is the trim for the bypassed path.
 */
export function stageMatchStep(
  s: StageMatchState,
  msIn: number,
  msOut: number,
  dtSec: number,
): StageMatchState {
  return matchStep(s, msOut, msIn, dtSec, true, STAGE_MATCH_OPTIONS);
}

/** What the UI shows per stage. */
export interface StageMatchInfo {
  /** Matched bypass switched on for this stage. */
  enabled: boolean;
  /** A static trim is applied (and not at the ±24 dB clamp). */
  matched: boolean;
  /** Still integrating after a (re)set. */
  measuring: boolean;
  /** Trim applied to the bypassed path while bypassed, dB (0 when disabled). */
  trimDb: number;
}

export function stageMatchInfo(
  s: StageMatchState,
  enabled: boolean,
): StageMatchInfo {
  return {
    enabled,
    matched: enabled && s.matched,
    measuring: enabled && s.phase === 'measuring',
    trimDb: enabled ? s.gainDb : 0,
  };
}
