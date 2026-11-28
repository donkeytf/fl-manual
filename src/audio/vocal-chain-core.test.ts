import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOCAL_ORDER,
  VOCAL_STAGE_IDS,
  type VocalStageId,
  bypassGains,
  chainLatencySeconds,
  moveStage,
  validateOrder,
} from './vocal-chain-core';

describe('vocal chain order helpers', () => {
  it('has four stages and a default order of eq, de-esser, compressor, saturation', () => {
    expect([...VOCAL_STAGE_IDS]).toEqual([
      'eq',
      'deesser',
      'compressor',
      'saturation',
    ]);
    expect([...DEFAULT_VOCAL_ORDER]).toEqual([
      'eq',
      'deesser',
      'compressor',
      'saturation',
    ]);
  });

  it('validateOrder accepts any permutation and returns a copy', () => {
    const o: VocalStageId[] = ['saturation', 'compressor', 'deesser', 'eq'];
    const v = validateOrder(o);
    expect(v).toEqual(o);
    expect(v).not.toBe(o);
  });

  it('validateOrder rejects missing, duplicate and unknown stages', () => {
    expect(() => validateOrder(['eq', 'deesser', 'compressor'])).toThrow(
      RangeError,
    );
    expect(() =>
      validateOrder(['eq', 'eq', 'compressor', 'saturation']),
    ).toThrow(RangeError);
    expect(() =>
      validateOrder(['eq', 'deesser', 'compressor', 'reverb' as VocalStageId]),
    ).toThrow(RangeError);
  });

  it('moveStage moves one step and stops at the ends', () => {
    const o = DEFAULT_VOCAL_ORDER;
    expect(moveStage(o, 'compressor', -1)).toEqual([
      'eq',
      'compressor',
      'deesser',
      'saturation',
    ]);
    expect(moveStage(o, 'eq', 1)).toEqual([
      'deesser',
      'eq',
      'compressor',
      'saturation',
    ]);
    expect(moveStage(o, 'eq', -1)).toEqual([...o]);
    expect(moveStage(o, 'saturation', 1)).toEqual([...o]);
    expect(moveStage(o, 'saturation', -3)).toEqual([
      'saturation',
      'eq',
      'deesser',
      'compressor',
    ]);
  });

  it('chain latency is the sum of the stage latencies (non-finite or negative count as 0)', () => {
    expect(chainLatencySeconds([0, 0.003, 0, 0])).toBeCloseTo(0.003, 15);
    expect(chainLatencySeconds([0.001, 0.002, Number.NaN, -1])).toBeCloseTo(
      0.003,
      15,
    );
    expect(chainLatencySeconds([])).toBe(0);
  });

  it('bypass gains: wet 1 / dry 0 when active, wet 0 / dry 1 when bypassed', () => {
    expect(bypassGains(false)).toEqual({ wet: 1, dry: 0 });
    expect(bypassGains(true)).toEqual({ wet: 0, dry: 1 });
  });
});
