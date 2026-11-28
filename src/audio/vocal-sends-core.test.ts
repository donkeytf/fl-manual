import { describe, expect, it } from 'vitest';
import { normalizeEnergy, rt60TailIr } from './convolution-core';
import {
  DEFAULT_DUCK,
  MAX_DELAY_SECONDS,
  MAX_FEEDBACK,
  SONG_B_BPM,
  beatSeconds,
  clampFeedback,
  delaySecondsFor,
  duckCompressorParams,
  noteSeconds,
  vocalReverbIr,
} from './vocal-sends-core';

describe('tempo-synced delay maths', () => {
  it('Song B is 150 bpm, so a beat is 0.4 s', () => {
    expect(SONG_B_BPM).toBe(150);
    expect(beatSeconds(150)).toBeCloseTo(0.4, 15);
    expect(beatSeconds(140)).toBeCloseTo(60 / 140, 15);
  });

  it('1/8 dotted at 150 bpm is 300 ms', () => {
    expect(noteSeconds(150, '1/8', 'dotted')).toBeCloseTo(0.3, 15);
  });

  it('straight, dotted and triplet values at 150 bpm', () => {
    expect(noteSeconds(150, '1/4')).toBeCloseTo(0.4, 15);
    expect(noteSeconds(150, '1/2')).toBeCloseTo(0.8, 15);
    expect(noteSeconds(150, '1/8')).toBeCloseTo(0.2, 15);
    expect(noteSeconds(150, '1/16')).toBeCloseTo(0.1, 15);
    expect(noteSeconds(150, '1/4', 'dotted')).toBeCloseTo(0.6, 15);
    expect(noteSeconds(150, '1/8', 'triplet')).toBeCloseTo(0.4 / 3, 15);
    expect(noteSeconds(150, '1/4', 'triplet')).toBeCloseTo(0.8 / 3, 15);
  });

  it('rejects a non-positive or non-finite tempo', () => {
    expect(() => noteSeconds(0, '1/4')).toThrow(RangeError);
    expect(() => noteSeconds(Number.NaN, '1/4')).toThrow(RangeError);
    expect(() => beatSeconds(-1)).toThrow(RangeError);
  });

  it('delaySecondsFor clamps to what the DelayNode can hold', () => {
    expect(
      delaySecondsFor(150, { division: '1/8', modifier: 'dotted' }),
    ).toBeCloseTo(0.3, 15);
    expect(delaySecondsFor(20, { division: '1/1', modifier: 'dotted' })).toBe(
      MAX_DELAY_SECONDS,
    );
  });

  it('feedback is clamped below 1 so the loop always decays', () => {
    expect(clampFeedback(2)).toBe(MAX_FEEDBACK);
    expect(MAX_FEEDBACK).toBeLessThan(1);
    expect(clampFeedback(-1)).toBe(0);
    expect(clampFeedback(Number.NaN)).toBe(0);
    expect(clampFeedback(0.4)).toBe(0.4);
  });
});

describe('synthetic reverb IR', () => {
  it('reuses convolution-core: each channel is an energy-normalised rt60 tail with its own seed', () => {
    const opts = {
      sampleRate: 44100,
      rt60Seconds: 1.2,
      preDelaySeconds: 0.02,
      damping: 0.3,
    };
    const [l, r] = vocalReverbIr(opts);
    expect(l).toEqual(normalizeEnergy(rt60TailIr({ ...opts, seed: 1 })));
    expect(r).toEqual(normalizeEnergy(rt60TailIr({ ...opts, seed: 2 })));
    expect(l.length).toBe(Math.round(1.22 * 44100));
    // pre-delay is silent
    expect(l.subarray(0, Math.round(0.02 * 44100)).every((v) => v === 0)).toBe(
      true,
    );
  });

  it('left and right are decorrelated (|correlation| < 0.1) for width', () => {
    const [l, r] = vocalReverbIr({ sampleRate: 44100, rt60Seconds: 1.5 });
    let lr = 0;
    let ll = 0;
    let rr = 0;
    for (let i = 0; i < l.length; i++) {
      lr += l[i] * r[i];
      ll += l[i] * l[i];
      rr += r[i] * r[i];
    }
    expect(Math.abs(lr / Math.sqrt(ll * rr))).toBeLessThan(0.1);
    expect(ll).toBeCloseTo(1, 4);
    expect(rr).toBeCloseTo(1, 4);
  });
});

describe('ducking compressor parameters', () => {
  it('enabled: keyed from the sidechain, no makeup', () => {
    const c = duckCompressorParams(DEFAULT_DUCK);
    expect(DEFAULT_DUCK.enabled).toBe(true);
    expect(c.sidechain).toBe(true);
    expect(c.makeupDb).toBe(0);
    expect(c.ratio).toBe(DEFAULT_DUCK.ratio);
    expect(c.thresholdDb).toBe(DEFAULT_DUCK.thresholdDb);
    expect(c.attackMs).toBe(DEFAULT_DUCK.attackMs);
    expect(c.releaseMs).toBe(DEFAULT_DUCK.releaseMs);
  });

  it('disabled: ratio 1, which the compressor core treats as exact unity', () => {
    const c = duckCompressorParams({ ...DEFAULT_DUCK, enabled: false });
    expect(c.ratio).toBe(1);
    expect(c.sidechain).toBe(true); // stays keyed, so it never detects the wet signal
  });
});
