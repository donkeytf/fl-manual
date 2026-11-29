import { describe, expect, it } from 'vitest';
import {
  STAGE_MATCH_MEASURE_SEC,
  stageMatchInfo,
  stageMatchReset,
  stageMatchStep,
  stageRemeasure,
} from './bass-match-core';
import { dbToGain } from './db';

const ms = (db: number) => dbToGain(db) ** 2;

/** Feeds `sec` seconds of 50 ms blocks at constant levels. */
function run(
  s: ReturnType<typeof stageMatchReset>,
  inDb: number,
  outDb: number,
  sec: number,
) {
  for (let t = 0; t < sec - 1e-9; t += 0.05)
    s = stageMatchStep(s, ms(inDb), ms(outDb), 0.05);
  return s;
}

describe('stage matched bypass (static offset)', () => {
  it('holds 0 dB while measuring, then sets the trim that brings the input to the output loudness', () => {
    let s = stageMatchReset();
    s = run(s, -12, -27, STAGE_MATCH_MEASURE_SEC - 0.1);
    expect(s.phase).toBe('measuring');
    expect(s.gainDb).toBe(0);
    s = run(s, -12, -27, 0.2);
    expect(s.phase).toBe('matched');
    expect(s.matched).toBe(true);
    expect(s.gainDb).toBeCloseTo(-15, 9); // the formant stage removed 15 dB: bypass is trimmed by −15 dB
  });

  it('is not an AGC: once matched, later level changes do not move the trim', () => {
    let s = run(stageMatchReset(), -12, -18, 3);
    expect(s.gainDb).toBeCloseTo(-6, 9);
    s = run(s, -12, -6, 20);
    expect(s.gainDb).toBeCloseTo(-6, 9);
  });

  it('gates silence (by the reference) out of the measurement', () => {
    let s = run(stageMatchReset(), -12, -80, 10);
    expect(s.phase).toBe('measuring');
    expect(s.dry.count).toBe(0);
    s = run(s, -12, -12, STAGE_MATCH_MEASURE_SEC + 0.05);
    expect(s.gainDb).toBeCloseTo(0, 9);
  });

  it('re-measure holds the old trim until the new estimate is ready; reset drops it to 0 dB', () => {
    let s = run(stageMatchReset(), -12, -18, 3);
    s = stageRemeasure(s);
    expect(s.gainDb).toBeCloseTo(-6, 9);
    expect(s.phase).toBe('measuring');
    s = run(s, -12, -9, 3);
    expect(s.gainDb).toBeCloseTo(3, 9);
    expect(stageMatchReset().gainDb).toBe(0);
  });

  it('clamps at ±24 dB and then does not count as matched', () => {
    const s = run(stageMatchReset(), -10, -50, 3);
    expect(s.gainDb).toBe(-24);
    expect(s.matched).toBe(false);
  });

  it('info: disabled reports no trim and not matched', () => {
    const s = run(stageMatchReset(), -12, -18, 3);
    expect(stageMatchInfo(s, true)).toEqual({
      enabled: true,
      matched: true,
      measuring: false,
      trimDb: s.gainDb,
    });
    expect(stageMatchInfo(s, false)).toEqual({
      enabled: false,
      matched: false,
      measuring: false,
      trimDb: 0,
    });
  });
});
