/** Small pure helpers shared by the bass sound-design cores (bass-*-core.ts). */

import type { AdsrParams } from './synth-core';

/** `v` clamped to lo..hi; non-numbers and NaN give `fallback`. */
export function num(
  v: unknown,
  lo: number,
  hi: number,
  fallback: number,
): number {
  if (typeof v !== 'number' || Number.isNaN(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

/** Longest envelope segment the bass stages accept, s. */
export const MAX_ENV_SECONDS = 10;

export function sanitizeAdsr(
  p: Partial<AdsrParams> | undefined,
  d: AdsrParams,
): AdsrParams {
  return {
    attack: num(p?.attack, 0, MAX_ENV_SECONDS, d.attack),
    decay: num(p?.decay, 0, MAX_ENV_SECONDS, d.decay),
    sustain: num(p?.sustain, 0, 1, d.sustain),
    release: num(p?.release, 0, MAX_ENV_SECONDS, d.release),
    curve:
      p?.curve === 'linear' || p?.curve === 'exponential' ? p.curve : d.curve,
  };
}

/** Time constant of the per-sample parameter smoothing in the bass worklets, s. */
export const SMOOTH_SECONDS = 0.01;

/**
 * One-pole smoother for control values (no zipper noise when a knob moves). Starts at its
 * target, so a stage created with some settings plays them from the first sample.
 */
export class Smoother {
  private value: number;
  private target: number;
  private readonly coef: number;

  constructor(initial: number, sampleRate: number, seconds = SMOOTH_SECONDS) {
    this.value = initial;
    this.target = initial;
    this.coef = Math.exp(-1 / (seconds * sampleRate));
  }

  set(target: number): void {
    this.target = target;
  }

  /** Jumps to `v` without smoothing. */
  reset(v: number): void {
    this.value = v;
    this.target = v;
  }

  next(): number {
    if (this.value !== this.target) {
      this.value = this.target + (this.value - this.target) * this.coef;
      if (Math.abs(this.value - this.target) < 1e-9) this.value = this.target;
    }
    return this.value;
  }

  get current(): number {
    return this.value;
  }
}
