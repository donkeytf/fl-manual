import { describe, expect, it } from 'vitest';
import {
  NOTE_DIVISIONS,
  STEPS_PER_BAR,
  type Transport,
  barSamples,
  barStart,
  divisionSamples,
  formatPattern,
  gridBoundary,
  gridIndexAt,
  parsePattern,
  patternRuns,
  runAt,
  sanitizePattern,
  sanitizeTransport,
  stepIndexAt,
  stepSamples,
  stepStart,
} from './glitch-sequencer-core';

const FS = 44100;
const tr = (originFrame = 0, bpm = 140): Transport => ({
  originFrame,
  bpm,
  sampleRate: FS,
});

describe('tempo maths at 140 bpm, 44.1 kHz (Song A)', () => {
  it('a beat is 18900 samples, a bar 75600, a 1/16 step 4725; 8 bars = the stem length', () => {
    expect(divisionSamples(140, FS, '1/4')).toBe(18900);
    expect(barSamples(140, FS)).toBe(75600);
    expect(stepSamples(140, FS)).toBe(4725);
    expect(8 * barSamples(140, FS)).toBe(604800); // manifest lengthSamples
  });

  it.each([
    ['1/4', 18900],
    ['1/8', 9450],
    ['1/16', 4725],
    ['1/32', 2362.5],
    ['1/64', 1181.25],
    ['1/4T', 12600],
    ['1/8T', 6300],
    ['1/16T', 3150],
    ['1/32T', 1575],
    ['1/64T', 787.5],
  ] as const)('%s is %d samples (exact, may be fractional)', (div, n) => {
    expect(divisionSamples(140, FS, div)).toBeCloseTo(n, 9);
  });

  it('lists the ten straight and triplet divisions', () => {
    expect(NOTE_DIVISIONS).toHaveLength(10);
  });

  it.each(['1/32', '1/64', '1/32T', '1/64T'] as const)(
    'sample-accurate %s slices: integer boundaries that never drift and fill a bar exactly',
    (div) => {
      const L = divisionSamples(140, FS, div);
      const perBar = Math.round(barSamples(140, FS) / L);
      const lengths: number[] = [];
      for (let k = 0; k < perBar; k++) {
        const a = gridBoundary(1000, L, k);
        const b = gridBoundary(1000, L, k + 1);
        expect(Number.isInteger(a)).toBe(true);
        lengths.push(b - a);
        // never more than half a sample from the exact grid
        expect(Math.abs(a - (1000 + k * L))).toBeLessThanOrEqual(0.5);
      }
      expect(lengths.reduce((s, v) => s + v, 0)).toBe(75600);
      for (const len of lengths)
        expect([Math.floor(L), Math.ceil(L)]).toContain(len);
    },
  );

  it('1/32 at 140 bpm alternates 2362 / 2363 samples', () => {
    const L = divisionSamples(140, FS, '1/32');
    const lens = [0, 1, 2, 3].map(
      (k) => gridBoundary(0, L, k + 1) - gridBoundary(0, L, k),
    );
    expect(lens.sort()).toEqual([2362, 2362, 2363, 2363]);
  });

  it('gridIndexAt inverts gridBoundary (including negative indices)', () => {
    const L = divisionSamples(140, FS, '1/64T');
    for (let k = -5; k < 40; k++) {
      const b = gridBoundary(500, L, k);
      expect(gridIndexAt(500, L, b)).toBe(k);
      expect(gridIndexAt(500, L, b - 1)).toBe(k - 1);
    }
  });
});

describe('transport grid', () => {
  it('step and bar starts are offset by the origin frame', () => {
    const t = tr(12345);
    expect(stepStart(t, 0)).toBe(12345);
    expect(stepStart(t, 1)).toBe(12345 + 4725);
    expect(barStart(t, 2)).toBe(12345 + 2 * 75600);
    expect(stepIndexAt(t, 12345)).toBe(0);
    expect(stepIndexAt(t, 12345 + 4724)).toBe(0);
    expect(stepIndexAt(t, 12345 + 4725)).toBe(1);
    expect(stepIndexAt(t, 12344)).toBe(-1);
  });

  it('a tempo with fractional steps (141 bpm) still lands bars on rounded samples', () => {
    const t = tr(0, 141);
    const bar = barSamples(141, FS);
    for (let b = 0; b < 20; b++)
      expect(Math.abs(barStart(t, b) - b * bar)).toBeLessThanOrEqual(0.5);
  });

  it('sanitises the transport', () => {
    expect(
      sanitizeTransport({ bpm: 5, sampleRate: FS, originFrame: 1.7 }),
    ).toEqual({ bpm: 60, sampleRate: FS, originFrame: 2 });
    expect(
      sanitizeTransport({ bpm: 900, sampleRate: FS, originFrame: 0 }).bpm,
    ).toBe(200);
  });
});

describe('glitch pattern', () => {
  it('parses and formats the 16-step text form', () => {
    const p = parsePattern('s s s s . . r r t t t t x x f f:1/8');
    expect(p).toHaveLength(STEPS_PER_BAR);
    expect(p[0]).toEqual({ fx: 'stutter' });
    expect(p[4]).toEqual({ fx: 'off' });
    expect(p[6]).toEqual({ fx: 'reverse' });
    expect(p[8]).toEqual({ fx: 'tapestop' });
    expect(p[12]).toEqual({ fx: 'shuffle' });
    expect(p[15]).toEqual({ fx: 'freeze', division: '1/8' });
    expect(parsePattern(formatPattern(p))).toEqual(p);
    expect(parsePattern('u')[0]).toEqual({ fx: 'tapestart' });
  });

  it('pads short patterns with off steps and rejects junk', () => {
    expect(sanitizePattern([{ fx: 'stutter' }])).toHaveLength(16);
    expect(sanitizePattern([{ fx: 'nope' }])[0]).toEqual({ fx: 'off' });
    expect(sanitizePattern(null).every((s) => s.fx === 'off')).toBe(true);
    expect(sanitizePattern([{ fx: 'stutter', division: '1/3' }])[0]).toEqual({
      fx: 'stutter',
    });
    expect(() => parsePattern('s q')).toThrow(/token/);
  });

  it('merges consecutive identical steps into runs, within the bar', () => {
    const runs = patternRuns(
      parsePattern('s s s:1/32 s:1/32 . r t t u u x . . . f f'),
    );
    expect(runs).toEqual([
      { fx: 'stutter', startStep: 0, endStep: 2 },
      { fx: 'stutter', division: '1/32', startStep: 2, endStep: 4 },
      { fx: 'reverse', startStep: 5, endStep: 6 },
      { fx: 'tapestop', startStep: 6, endStep: 8 },
      { fx: 'tapestart', startStep: 8, endStep: 10 },
      { fx: 'shuffle', startStep: 10, endStep: 11 },
      { fx: 'freeze', startStep: 14, endStep: 16 },
    ]);
  });

  it('runAt gives the active run with sample-accurate edges, in any bar', () => {
    const p = parsePattern('. . . . t t t t . . . . . . s s');
    const t = tr(1000);
    expect(runAt(p, t, 1000)).toBeNull(); // step 0 is off
    const r = runAt(p, t, 1000 + 75600 * 3 + 4 * 4725 + 10);
    expect(r).toMatchObject({
      fx: 'tapestop',
      bar: 3,
      startStep: 4,
      endStep: 8,
      t0: 1000 + 75600 * 3 + 4 * 4725,
      t1: 1000 + 75600 * 3 + 8 * 4725,
    });
    // a run at the end of the bar does not continue into the next bar
    const last = runAt(p, t, 1000 + 75600 - 1);
    expect(last).toMatchObject({ fx: 'stutter', t1: 1000 + 75600 });
    expect(runAt(p, t, 1000 + 75600)).toBeNull();
    // before the origin, the grid extends backwards (bar −1)
    expect(runAt(p, t, 999)).toMatchObject({ fx: 'stutter', bar: -1 });
  });
});
