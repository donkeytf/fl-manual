import { describe, expect, it } from 'vitest';
import { kWeightedMeanSquare } from './render';
import {
  BOUNCE_PEAK_DB,
  PASS1_PRESETS,
  PASS2_PRESETS,
  bouncePass1,
  matchLoops,
  peakDb,
  processPass2,
} from './resample';
import { PRESETS, applySettings } from './model';
import { barSeconds } from './riff';

const FS = 44100;
const BAR = Math.round(barSeconds() * FS);

describe('resampling demo', () => {
  const a = bouncePass1(PASS1_PRESETS[1].settings, FS);

  it('pass 1 is exactly one bar, peak-normalised to −3 dBFS', () => {
    expect(a.length).toBe(BAR);
    expect(peakDb(a)).toBeCloseTo(BOUNCE_PEAK_DB, 6);
  });

  it('pass 1 loops seamlessly: the wrap is no bigger a jump than the steps inside the loop', () => {
    let maxStep = 0;
    for (let i = 1; i < a.length; i++)
      maxStep = Math.max(maxStep, Math.abs(a[i] - a[i - 1]));
    expect(Math.abs(a[0] - a[a.length - 1])).toBeLessThanOrEqual(maxStep);
  });

  it('pass 2 with every effect bypassed is the bounce itself, times the level', () => {
    const allOff = applySettings(PRESETS.walkSine.settings, {
      chain: { levelDb: -6 },
    });
    const b = processPass2(a, allOff, FS);
    const g = 10 ** (-6 / 20);
    for (let i = 0; i < b.length; i += 101)
      expect(b[i]).toBeCloseTo(a[i] * g, 6);
  });

  it('each pass-2 preset changes the bounce, and the match makes pass 2 as loud as pass 1', () => {
    for (const p of PASS2_PRESETS) {
      const b = processPass2(a, p.settings, FS);
      expect(b.length).toBe(BAR);
      let diff = 0;
      for (let i = 0; i < b.length; i++) diff += Math.abs(b[i] - a[i]);
      expect(diff / b.length, p.id).toBeGreaterThan(1e-3);
      const m = matchLoops(a, b, FS);
      if (!m.limited) {
        const g = 10 ** (m.gainDb / 20);
        const la = kWeightedMeanSquare(a, FS);
        const lb = kWeightedMeanSquare(
          b.map((v) => v * g),
          FS,
        );
        expect(Math.abs(10 * Math.log10(la / lb)), p.id).toBeLessThan(0.01);
      } else {
        expect(peakDb(b) + m.gainDb, p.id).toBeCloseTo(-1.5, 6);
      }
    }
  });
});
