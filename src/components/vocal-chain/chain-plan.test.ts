import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER,
  INSERT_STAGE_IDS,
  type InsertStageId,
  applyPlan,
  canMove,
  chainEdges,
  isValidOrder,
  moveStage,
  moveToIndex,
  orderFromEdges,
  planRewire,
  validateOrder,
} from './chain-plan';

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) =>
    permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
  );
}
const ALL = permutations(INSERT_STAGE_IDS);
const key = (e: { from: string; to: string }) => `${e.from}>${e.to}`;

describe('order validation', () => {
  it('accepts every permutation of the five insert stages (120 of them)', () => {
    expect(ALL).toHaveLength(120);
    for (const o of ALL) expect(isValidOrder(o)).toBe(true);
  });

  it('rejects missing, repeated, unknown and extra stages, and the sends', () => {
    const bad: unknown[][] = [
      ['cleanup', 'compressor', 'deesser', 'saturation'],
      ['cleanup', 'compressor', 'deesser', 'saturation', 'saturation'],
      ['cleanup', 'compressor', 'deesser', 'saturation', 'eq'],
      [...DEFAULT_ORDER, 'sends'],
      ['cleanup', 'compressor', 'deesser', 'saturation', 'sends'],
      [],
    ];
    for (const o of bad) {
      expect(isValidOrder(o)).toBe(false);
      expect(() => validateOrder(o)).toThrow(RangeError);
    }
  });

  it('validateOrder returns a copy', () => {
    const o = [...DEFAULT_ORDER];
    const v = validateOrder(o);
    expect(v).toEqual(o);
    expect(v).not.toBe(o);
  });
});

describe('moving stages', () => {
  it('moves one place up or down and clamps at the ends', () => {
    expect(moveStage(DEFAULT_ORDER, 'deesser', -1)).toEqual([
      'cleanup',
      'deesser',
      'compressor',
      'saturation',
      'tone',
    ]);
    expect(moveStage(DEFAULT_ORDER, 'deesser', 1)).toEqual([
      'cleanup',
      'compressor',
      'saturation',
      'deesser',
      'tone',
    ]);
    expect(moveStage(DEFAULT_ORDER, 'cleanup', -1)).toEqual([...DEFAULT_ORDER]);
    expect(moveStage(DEFAULT_ORDER, 'tone', 1)).toEqual([...DEFAULT_ORDER]);
    expect(moveStage(DEFAULT_ORDER, 'cleanup', 99)).toEqual([
      'compressor',
      'deesser',
      'saturation',
      'tone',
      'cleanup',
    ]);
  });

  it('never changes the input array and always returns a valid order', () => {
    for (const o of ALL.slice(0, 30)) {
      const copy = [...o];
      for (const id of INSERT_STAGE_IDS)
        for (const d of [-2, -1, 1, 2]) {
          const next = moveStage(o, id, d);
          expect(isValidOrder(next)).toBe(true);
        }
      expect(o).toEqual(copy);
    }
  });

  it('moveToIndex supports drag and drop, clamping out-of-range indices', () => {
    expect(moveToIndex(DEFAULT_ORDER, 4, 0)).toEqual([
      'tone',
      'cleanup',
      'compressor',
      'deesser',
      'saturation',
    ]);
    expect(moveToIndex(DEFAULT_ORDER, 0, 99)).toEqual(
      moveStage(DEFAULT_ORDER, 'cleanup', 99),
    );
  });

  it('canMove disables up on the first row and down on the last', () => {
    expect(canMove(0, -1, 5)).toBe(false);
    expect(canMove(0, 1, 5)).toBe(true);
    expect(canMove(4, 1, 5)).toBe(false);
    expect(canMove(4, -1, 5)).toBe(true);
  });
});

describe('series edges', () => {
  it('chains in -> stages -> out, one edge per hop', () => {
    expect(chainEdges(DEFAULT_ORDER).map(key)).toEqual([
      'in>cleanup',
      'cleanup>compressor',
      'compressor>deesser',
      'deesser>saturation',
      'saturation>tone',
      'tone>out',
    ]);
  });

  it('orderFromEdges inverts chainEdges for every order', () => {
    for (const o of ALL) expect(orderFromEdges(chainEdges(o))).toEqual(o);
  });

  it('orderFromEdges refuses a branching or broken chain', () => {
    const e = chainEdges(DEFAULT_ORDER);
    expect(() => orderFromEdges([...e, { from: 'in', to: 'tone' }])).toThrow(
      /2 outputs/,
    );
    expect(() => orderFromEdges(e.slice(1))).toThrow(/0 outputs/);
  });
});

describe('rewire plan', () => {
  it('for every pair of orders, applying the plan to the old wiring gives the new one', () => {
    for (const a of ALL)
      for (const b of ALL) {
        const plan = planRewire(a, b);
        const wired = applyPlan(chainEdges(a), plan);
        expect(orderFromEdges(wired)).toEqual(b);
        expect(new Set(wired.map(key))).toEqual(
          new Set(chainEdges(b).map(key)),
        );
      }
  });

  it('is minimal: it never disconnects an edge it reconnects, and keeps shared edges', () => {
    for (const a of ALL.slice(0, 20))
      for (const b of ALL) {
        const plan = planRewire(a, b);
        const dis = new Set(plan.disconnect.map(key));
        for (const e of plan.connect) expect(dis.has(key(e))).toBe(false);
        expect(plan.disconnect.length).toBe(plan.connect.length);
        expect(plan.keep.length + plan.connect.length).toBe(6);
      }
  });

  it('the same order needs no rewire', () => {
    const plan = planRewire(DEFAULT_ORDER, DEFAULT_ORDER);
    expect(plan.disconnect).toEqual([]);
    expect(plan.connect).toEqual([]);
    expect(plan.keep).toHaveLength(6);
  });

  it('swapping two neighbours touches exactly three edges', () => {
    const next = moveStage(DEFAULT_ORDER, 'deesser', -1);
    const plan = planRewire(DEFAULT_ORDER, next);
    expect(plan.disconnect.map(key).sort()).toEqual(
      ['cleanup>compressor', 'compressor>deesser', 'deesser>saturation'].sort(),
    );
    expect(plan.connect.map(key).sort()).toEqual(
      ['cleanup>deesser', 'deesser>compressor', 'compressor>saturation'].sort(),
    );
  });

  it('rejects invalid orders', () => {
    expect(() =>
      planRewire(DEFAULT_ORDER, ['tone'] as unknown as InsertStageId[]),
    ).toThrow(RangeError);
  });
});
