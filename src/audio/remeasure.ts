/**
 * Debounced `engine.remeasure()` for demos. A knob drag sends many changes; the loudness
 * match should restart once, shortly after the last one, so it measures the new setting
 * and not a mix of every value on the way.
 */

/** Delay between the last parameter change and the remeasure, ms. */
export const REMEASURE_DEBOUNCE_MS = 250;

export interface RemeasureTarget {
  remeasure(): void;
}

export interface RemeasureScheduler {
  /** Call on every parameter change; remeasures `delayMs` after the last call. */
  schedule(): void;
  /** Drops a pending remeasure (unmount, demo switch). */
  cancel(): void;
}

export function createRemeasureScheduler(
  getEngine: () => RemeasureTarget | null | undefined,
  delayMs = REMEASURE_DEBOUNCE_MS,
): RemeasureScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    schedule() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        getEngine()?.remeasure();
      }, delayMs);
    },
    cancel,
  };
}
