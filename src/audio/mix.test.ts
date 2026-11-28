import { describe, expect, it } from 'vitest';
import { effectiveStemGains } from './mix';

describe('effectiveStemGains (gain / mute / solo)', () => {
  it('applies per-stem gain in dB', () => {
    const g = effectiveStemGains([
      { gainDb: 0, muted: false, solo: false },
      { gainDb: -6, muted: false, solo: false },
    ]);
    expect(g[0]).toBe(1);
    expect(g[1]).toBeCloseTo(0.501187, 6);
  });

  it('silences muted stems', () => {
    expect(
      effectiveStemGains([{ gainDb: 0, muted: true, solo: false }]),
    ).toEqual([0]);
  });

  it('plays only soloed stems when any stem is soloed', () => {
    const g = effectiveStemGains([
      { gainDb: 0, muted: false, solo: true },
      { gainDb: 0, muted: false, solo: false },
      { gainDb: -6, muted: false, solo: true },
    ]);
    expect(g[0]).toBe(1);
    expect(g[1]).toBe(0);
    expect(g[2]).toBeCloseTo(0.501187, 6);
  });

  it('mute wins over solo', () => {
    expect(
      effectiveStemGains([{ gainDb: 0, muted: true, solo: true }]),
    ).toEqual([0]);
  });
});
