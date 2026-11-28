import { describe, expect, it } from 'vitest';
import {
  buildIr,
  DEFAULT_IR_PARAMS,
  type IrKind,
  type IrParams,
} from './convolution-presets';
import { estimateRt60, irEnergy } from './convolution-core';

const SR = 44100;
const p = (o: Partial<IrParams>): IrParams => ({ ...DEFAULT_IR_PARAMS, ...o });

describe('buildIr', () => {
  it('identity is a single sample', () => {
    expect(Array.from(buildIr(p({ kind: 'identity' }), SR))).toEqual([1]);
  });

  it('every kind gives unit energy and finite samples', () => {
    const kinds: IrKind[] = [
      'identity',
      'echo',
      'room',
      'tail',
      'reverse',
      'comb',
      'drawn',
    ];
    for (const kind of kinds) {
      const h = buildIr(p({ kind, taps: [1, 0, -0.5] }), SR);
      expect(h.length, kind).toBeGreaterThan(0);
      expect(irEnergy(h), kind).toBeCloseTo(1, 4);
      expect(Array.from(h).every(Number.isFinite), kind).toBe(true);
    }
  });

  it('echo puts repeats at the requested delay', () => {
    const h = buildIr(
      p({ kind: 'echo', delayMs: 100, repeats: 2, feedback: 0.5 }),
      SR,
    );
    expect(h.length).toBe(Math.round(0.1 * SR) * 2 + 1);
    expect(h[Math.round(0.1 * SR)]).not.toBe(0);
  });

  it('tail keeps the requested RT60 and pre-delay', () => {
    const h = buildIr(
      p({ kind: 'tail', rt60: 1, preDelayMs: 40, damping: 0, maxLengthS: 10 }),
      SR,
    );
    expect(estimateRt60(h, SR)).toBeGreaterThan(0.95);
    expect(estimateRt60(h, SR)).toBeLessThan(1.05);
    const pre = Math.round(0.04 * SR);
    for (let i = 0; i < pre; i++) expect(h[i]).toBe(0);
  });

  it('maxLengthS truncates the IR', () => {
    const h = buildIr(p({ kind: 'tail', rt60: 3, maxLengthS: 0.5 }), SR);
    expect(h.length).toBeLessThanOrEqual(Math.round(0.5 * SR));
  });

  it('reverse puts the loudest part of a decaying tail at the end', () => {
    const h = buildIr(p({ kind: 'reverse', rt60: 0.5, maxLengthS: 5 }), SR);
    const q = Math.floor(h.length / 4);
    let first = 0;
    let last = 0;
    for (let i = 0; i < q; i++) {
      first += h[i] * h[i];
      last += h[h.length - 1 - i] * h[h.length - 1 - i];
    }
    expect(last).toBeGreaterThan(first * 100);
  });

  it('comb repeats at one period of the chosen pitch', () => {
    const h = buildIr(p({ kind: 'comb', combHz: 441, feedback: 0.8 }), SR);
    const period = Math.round(SR / 441);
    expect(h[0]).not.toBe(0);
    expect(h[period]).not.toBe(0);
    expect(h[period - 1]).toBe(0);
  });

  it('is deterministic', () => {
    const a = buildIr(p({ kind: 'room' }), SR);
    const b = buildIr(p({ kind: 'room' }), SR);
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});
