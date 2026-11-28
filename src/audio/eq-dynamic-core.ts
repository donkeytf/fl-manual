/**
 * Detector maths for a dynamic EQ band. Pure and framework-free: it runs in the AudioWorklet
 * (eq-dynamic.worklet.ts) and in unit tests (eq-dynamic-core.test.ts).
 *
 * A dynamic band is a peaking filter whose gain moves with the level of its own frequency
 * region. Per sample:
 *
 *   x     = max over channels of |band-passed input|      (stereo-linked)
 *   env   = branching envelope follower of x               (attack when rising, release when falling)
 *   level = 20·log10(env)                                  dBFS
 *   cut   = min(range, max(0, (level − threshold)·(1 − 1/ratio)))
 *   out   = −cut                                           dB, added to the peaking band's gain
 *
 * The envelope follower uses α = exp(−1/(τ·fs)) for each branch, so after τ_attack a step
 * is covered by 1 − 1/e and after τ_release it has decayed to 1/e.
 *
 * The gain computer, time constants, envelope step and level conversion are the teaching
 * compressor's (compressor-core.ts, Giannoulis et al. 2012), reused here with a hard knee.
 * Unlike the compressor, this detector smooths the level before the gain computer (a plain
 * envelope follower on the band-passed signal), which is enough for a teaching dynamic EQ.
 */

import {
  LEVEL_FLOOR_DB,
  gainComputerDb,
  levelDb,
  smoothBranchingStep,
  timeCoef,
} from './compressor-core';

export const EQ_DETECTOR_PROCESSOR_NAME = 'fl-eq-dynamic-detector';

export interface DynamicBandParams {
  /** Band level above which the band starts cutting, dBFS (of the band-passed signal). */
  thresholdDb: number;
  /** >= 1. 4 means 4 dB over the threshold gives 3 dB of cut. */
  ratio: number;
  /** Most the band may cut, dB (>= 0). */
  rangeDb: number;
  attackMs: number;
  releaseMs: number;
}

export const DEFAULT_DYNAMIC_PARAMS: Readonly<DynamicBandParams> = {
  thresholdDb: -30,
  ratio: 4,
  rangeDb: 12,
  attackMs: 5,
  releaseMs: 120,
};

/** One step of the branching envelope follower (the compressor's smooth branching step). */
export const envelopeStep = smoothBranchingStep;

export { LEVEL_FLOOR_DB, levelDb, timeCoef };

/** Amount of cut (dB, >= 0) for a band level: the compressor's hard-knee gain computer, capped at the range. */
export function dynamicCutDb(
  levelDbValue: number,
  thresholdDb: number,
  ratio: number,
  rangeDb: number,
): number {
  if (!(ratio > 1) || !(rangeDb > 0) || !(levelDbValue > thresholdDb)) return 0;
  const cut =
    levelDbValue - gainComputerDb(levelDbValue, thresholdDb, ratio, 0);
  return Math.min(rangeDb, Math.max(0, cut));
}

function sanitize(p: DynamicBandParams): DynamicBandParams {
  const finite = (v: number, d: number) => (Number.isFinite(v) ? v : d);
  return {
    thresholdDb: finite(p.thresholdDb, DEFAULT_DYNAMIC_PARAMS.thresholdDb),
    ratio: Number.isNaN(p.ratio) ? 1 : Math.max(1, p.ratio),
    rangeDb: Math.max(0, finite(p.rangeDb, 0)),
    attackMs: Math.max(0, finite(p.attackMs, 0)),
    releaseMs: Math.max(0, finite(p.releaseMs, 0)),
  };
}

/** Stateful detector: band-passed input in, band gain change (dB, <= 0) out, per sample. */
export class DynamicBandDetector {
  private p: DynamicBandParams;
  private attack = 0;
  private release = 0;
  private env = 0;
  private last = 0;

  constructor(
    params: DynamicBandParams,
    private readonly sampleRate: number,
  ) {
    this.p = sanitize(params);
    this.updateCoefs();
  }

  /** Latest output value, dB (0 = no cut). */
  get gainDb(): number {
    return this.last;
  }

  get params(): Readonly<DynamicBandParams> {
    return this.p;
  }

  setParams(patch: Partial<DynamicBandParams>): void {
    this.p = sanitize({ ...this.p, ...patch });
    this.updateCoefs();
  }

  private updateCoefs() {
    this.attack = timeCoef(this.p.attackMs, this.sampleRate);
    this.release = timeCoef(this.p.releaseMs, this.sampleRate);
  }

  /** `inputs` = channels of the band-passed signal; writes n values of gain change into `out`. */
  process(inputs: readonly Float32Array[], out: Float32Array, n: number): void {
    const { thresholdDb, ratio, rangeDb } = this.p;
    let env = this.env;
    let g = this.last;
    for (let i = 0; i < n; i++) {
      let x = 0;
      for (const ch of inputs) {
        const v = Math.abs(ch[i]);
        if (v > x && Number.isFinite(v)) x = v;
      }
      env = envelopeStep(env, x, this.attack, this.release);
      if (env < 1e-12) env = 0; // flush denormals
      const cut = dynamicCutDb(levelDb(env), thresholdDb, ratio, rangeDb);
      g = cut > 0 ? -cut : 0;
      out[i] = g;
    }
    this.env = env;
    this.last = g;
  }
}
