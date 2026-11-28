/**
 * Pure helpers for the reorderable vocal chain (`vocal-chain.ts`): stage ids, order
 * validation and moves, latency sum and bypass gains. No Web Audio.
 */

export type VocalStageId = 'eq' | 'deesser' | 'compressor' | 'saturation';

export const VOCAL_STAGE_IDS: readonly VocalStageId[] = [
  'eq',
  'deesser',
  'compressor',
  'saturation',
];

/** A common starting order: clean up (EQ), tame sibilance, level, then colour. */
export const DEFAULT_VOCAL_ORDER: readonly VocalStageId[] = [
  'eq',
  'deesser',
  'compressor',
  'saturation',
];

/** Wet/dry crossfade time for a stage bypass, s (linear, so the levels sum to 1). */
export const BYPASS_FADE_SECONDS = 0.02;
/** Fade out / in around a reorder, s. The rewire happens while the chain is silent. */
export const REORDER_FADE_SECONDS = 0.015;
/** Extra wait after the fade-out before rewiring (main-thread timers are not exact), s. */
export const REORDER_MARGIN_SECONDS = 0.025;

/** Returns a copy of `order` if it is a permutation of the four stages; else throws. */
export function validateOrder(order: readonly string[]): VocalStageId[] {
  const ok =
    order.length === VOCAL_STAGE_IDS.length &&
    new Set(order).size === order.length &&
    order.every((s) => (VOCAL_STAGE_IDS as readonly string[]).includes(s));
  if (!ok)
    throw new RangeError(
      `A vocal chain order lists each of ${VOCAL_STAGE_IDS.join(', ')} once; got [${order.join(', ')}].`,
    );
  return [...order] as VocalStageId[];
}

/** Moves `id` by `delta` places (clamped at the ends) and returns the new order. */
export function moveStage(
  order: readonly VocalStageId[],
  id: VocalStageId,
  delta: number,
): VocalStageId[] {
  const out = validateOrder(order);
  const from = out.indexOf(id);
  const to = Math.min(out.length - 1, Math.max(0, from + Math.trunc(delta)));
  out.splice(from, 1);
  out.splice(to, 0, id);
  return out;
}

/** Sum of the stage latencies, s. Non-finite or negative values count as 0. */
export function chainLatencySeconds(latencies: readonly number[]): number {
  return latencies.reduce(
    (sum, l) => (Number.isFinite(l) && l > 0 ? sum + l : sum),
    0,
  );
}

/** Wet/dry gains of a stage slot. */
export function bypassGains(bypassed: boolean): { wet: number; dry: number } {
  return bypassed ? { wet: 0, dry: 1 } : { wet: 1, dry: 0 };
}
