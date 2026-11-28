import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMEASURE_DEBOUNCE_MS, createRemeasureScheduler } from './remeasure';

describe('createRemeasureScheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('remeasures once, 250 ms after the last change of a burst', () => {
    expect(REMEASURE_DEBOUNCE_MS).toBe(250);
    const engine = { remeasure: vi.fn() };
    const s = createRemeasureScheduler(() => engine);
    for (let i = 0; i < 10; i++) {
      s.schedule();
      vi.advanceTimersByTime(100);
    }
    expect(engine.remeasure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(149);
    expect(engine.remeasure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(engine.remeasure).toHaveBeenCalledTimes(1);
  });

  it('cancel() drops a pending remeasure; a missing engine is ignored', () => {
    const engine = { remeasure: vi.fn() };
    const s = createRemeasureScheduler(() => engine);
    s.schedule();
    s.cancel();
    vi.advanceTimersByTime(1000);
    expect(engine.remeasure).not.toHaveBeenCalled();
    const none = createRemeasureScheduler(() => null);
    none.schedule();
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
  });
});
