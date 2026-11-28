import { describe, expect, it } from 'vitest';
import {
  clamp,
  dbToGain,
  formatValue,
  gainToDb,
  normToValue,
  snapToStep,
  stepValue,
  valueToNorm,
  type Scale,
} from './mapping';

const lin: Scale = { kind: 'linear', min: 0, max: 100 };
const log: Scale = { kind: 'log', min: 20, max: 20000 };
const db: Scale = { kind: 'db', min: -24, max: 12 };

describe('clamp / snap', () => {
  it('clamps', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
  });
  it('snaps to step from min without float noise', () => {
    expect(snapToStep(0.3, 0, 0.1)).toBe(0.3);
    expect(snapToStep(12.34, -24, 0.5)).toBe(12.5);
  });
});

describe('value <-> normalized', () => {
  it('linear endpoints and midpoint', () => {
    expect(valueToNorm(lin, 0)).toBe(0);
    expect(valueToNorm(lin, 100)).toBe(1);
    expect(valueToNorm(lin, 25)).toBe(0.25);
    expect(normToValue(lin, 0.5)).toBe(50);
  });
  it('dB is linear in dB', () => {
    expect(valueToNorm(db, 0)).toBeCloseTo(24 / 36, 10);
    expect(normToValue(db, 1)).toBe(12);
  });
  it('log is geometric', () => {
    expect(valueToNorm(log, 20)).toBeCloseTo(0, 10);
    expect(valueToNorm(log, 20000)).toBeCloseTo(1, 10);
    expect(valueToNorm(log, 632.4555)).toBeCloseTo(0.5, 3);
    expect(normToValue(log, 0.5)).toBeCloseTo(632.4555, 2);
  });
  it('clamps out-of-range input', () => {
    expect(valueToNorm(lin, 500)).toBe(1);
    expect(normToValue(lin, -3)).toBe(0);
  });
  it('round-trips', () => {
    for (const s of [lin, log, db]) {
      const v = normToValue(s, 0.37);
      expect(valueToNorm(s, v)).toBeCloseTo(0.37, 8);
    }
  });
  it('rejects non-positive log range', () => {
    expect(() => valueToNorm({ kind: 'log', min: 0, max: 10 }, 1)).toThrow();
  });
});

describe('stepValue', () => {
  it('linear steps by step and clamps', () => {
    expect(stepValue(lin, 50, 1, 1)).toBe(51);
    expect(stepValue(lin, 100, 5, 1)).toBe(100);
    expect(stepValue(lin, 0, -5, 1)).toBe(0);
  });
  it('log steps in normalized space (1% per step)', () => {
    const up = stepValue(log, 20, 1, 1);
    expect(valueToNorm(log, up)).toBeCloseTo(0.01, 6);
  });
  it('coarse multiplier', () => {
    expect(stepValue(lin, 0, 1, 1, 10)).toBe(10);
  });
});

describe('gain helpers', () => {
  it('dB <-> gain', () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6.0206)).toBeCloseTo(0.5, 4);
    expect(gainToDb(1)).toBe(0);
    expect(gainToDb(0)).toBe(-Infinity);
  });
});

describe('formatValue', () => {
  it('dB uses a true minus sign', () => {
    expect(formatValue('db', -12)).toBe('−12.0 dB');
    expect(formatValue('db', 3.25, 1)).toBe('3.3 dB');
    expect(formatValue('db', -Infinity)).toBe('−∞ dB');
  });
  it('Hz / kHz', () => {
    expect(formatValue('hz', 1200)).toBe('1.2 kHz');
    expect(formatValue('hz', 440)).toBe('440 Hz');
    expect(formatValue('hz', 20000)).toBe('20 kHz');
    expect(formatValue('hz', 85.5)).toBe('85.5 Hz');
  });
  it('ratio', () => {
    expect(formatValue('ratio', 4)).toBe('4:1');
    expect(formatValue('ratio', 1.5)).toBe('1.5:1');
    expect(formatValue('ratio', Infinity)).toBe('∞:1');
  });
  it('ms / s', () => {
    expect(formatValue('ms', 10)).toBe('10 ms');
    expect(formatValue('ms', 2.5)).toBe('2.5 ms');
    expect(formatValue('ms', 1500)).toBe('1.5 s');
  });
  it('percent and none', () => {
    expect(formatValue('pct', 0.5)).toBe('50%');
    expect(formatValue('none', 3)).toBe('3');
  });
});
