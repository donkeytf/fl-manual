import { describe, expect, it } from 'vitest';
import {
  dbToPosition,
  positionToDb,
  sampleCurve,
  updatePeakHold,
  type PeakHoldState,
} from './scales';

describe('dbToPosition', () => {
  it('maps -60..0 to 0..1 and clamps', () => {
    expect(dbToPosition(-60, -60, 0)).toBe(0);
    expect(dbToPosition(0, -60, 0)).toBe(1);
    expect(dbToPosition(-30, -60, 0)).toBe(0.5);
    expect(dbToPosition(6, -60, 0)).toBe(1);
    expect(dbToPosition(-Infinity, -60, 0)).toBe(0);
    expect(dbToPosition(Number.NaN, -60, 0)).toBe(0);
  });
  it('works for reversed (gain reduction) range 0..-24', () => {
    expect(dbToPosition(0, 0, -24)).toBe(0);
    expect(dbToPosition(-12, 0, -24)).toBe(0.5);
    expect(dbToPosition(-24, 0, -24)).toBe(1);
  });
  it('inverts', () => {
    expect(positionToDb(0.5, -60, 0)).toBe(-30);
  });
});

describe('updatePeakHold', () => {
  const start: PeakHoldState = { value: -Infinity, since: 0 };
  it('rises immediately', () => {
    expect(updatePeakHold(start, -10, 100, 1000, 20).value).toBe(-10);
  });
  it('holds, then decays', () => {
    let s = updatePeakHold(start, -10, 0, 1000, 20);
    s = updatePeakHold(s, -50, 500, 1000, 20);
    expect(s.value).toBe(-10);
    s = updatePeakHold(s, -50, 2000, 1000, 20);
    expect(s.value).toBeCloseTo(-30, 5); // 1 s past hold at 20 dB/s
    s = updatePeakHold(s, -50, 5000, 1000, 20);
    expect(s.value).toBe(-50); // never decays below the live level
  });
});

describe('sampleCurve', () => {
  it('samples endpoints inclusive', () => {
    const pts = sampleCurve((x) => x * 2, -60, 0, 5);
    expect(pts).toHaveLength(5);
    expect(pts[0]).toEqual({ x: -60, y: -120 });
    expect(pts[4]).toEqual({ x: 0, y: 0 });
  });
  it('drops non-finite outputs', () => {
    const pts = sampleCurve((x) => (x < -30 ? -Infinity : x), -60, 0, 7);
    expect(pts.every((p) => Number.isFinite(p.y))).toBe(true);
    expect(pts.length).toBeLessThan(7);
  });
  it('requires at least 2 points', () => {
    expect(() => sampleCurve((x) => x, 0, 1, 1)).toThrow();
  });
});
