/** Pure meter / plot helpers: dB <-> position, peak hold, curve sampling. */

import { clamp } from './mapping';

/** dB -> position in [0, 1] where `fromDb` is 0 and `toDb` is 1 (may be reversed). */
export function dbToPosition(db: number, fromDb: number, toDb: number): number {
  if (Number.isNaN(db) || db === -Infinity) return fromDb <= toDb ? 0 : 1;
  if (db === Infinity) return fromDb <= toDb ? 1 : 0;
  return clamp((db - fromDb) / (toDb - fromDb), 0, 1);
}

export function positionToDb(
  pos: number,
  fromDb: number,
  toDb: number,
): number {
  return fromDb + clamp(pos, 0, 1) * (toDb - fromDb);
}

export interface PeakHoldState {
  value: number;
  /** Timestamp (ms) at which the held value was set. */
  since: number;
}

/**
 * Peak-hold: rises instantly, holds for `holdMs`, then falls at `decayDbPerSec`,
 * never below the live level.
 */
export function updatePeakHold(
  state: PeakHoldState,
  levelDb: number,
  now: number,
  holdMs: number,
  decayDbPerSec: number,
): PeakHoldState {
  if (levelDb >= state.value) return { value: levelDb, since: now };
  const over = now - state.since - holdMs;
  if (over <= 0) return state;
  const decayed = state.value - (over / 1000) * decayDbPerSec;
  return { value: Math.max(levelDb, decayed), since: state.since };
}

export interface Point {
  x: number;
  y: number;
}

/** Sample fn over [from, to] at n evenly spaced points; non-finite outputs are dropped. */
export function sampleCurve(
  fn: (x: number) => number,
  from: number,
  to: number,
  n: number,
): Point[] {
  if (n < 2) throw new RangeError('sampleCurve needs at least 2 points');
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const x = from + ((to - from) * i) / (n - 1);
    const y = fn(x);
    if (Number.isFinite(y)) pts.push({ x, y });
  }
  return pts;
}
