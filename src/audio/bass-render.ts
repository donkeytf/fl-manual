/**
 * Offline (pure JS) render of the bass sound-design chain, used by bass-safety.test.ts to prove
 * that every demo preset stays under the −1 dBFS ceiling. It runs the same cores, in the same
 * order and the same 128-sample blocks as the worklets (bass-graph.ts):
 *
 *   FmOperatorPair -> Distorter -> FormantFilter -> CombFilter -> low-pass -> level -> BrickwallLimiter
 *
 * - A bypassed stage is skipped (in the graph its dry path is a plain delay, which does not
 *   change the peak), times its matched-bypass trim when `bypassTrimsDb` gives one. The bypass
 *   crossfades and trim glides are not modelled (presets are static).
 * - `measureStageTrimDb` measures that trim the way the graph does: the stage's input and output
 *   (stage on) through the rough K-weighting, in 2048-sample blocks, into stageMatchStep.
 * - Low-pass: the cookbook coefficients the native BiquadFilterNode uses (bassFilterCoefficients),
 *   transposed direct form II in float64.
 * - Engine: a sound source plays with the A/B on B and loudness matching off
 *   (attachBassChainToEngine), so the limiter sees the chain output directly. Master volume at its
 *   loudest (0 dB). The mono chain output feeds both limiter channels.
 */

import {
  type BassChainParams,
  bassFilterCoefficients,
} from './bass-chain-core';
import { CombFilter } from './bass-comb-core';
import { Distorter } from './bass-distortion-core';
import { FmOperatorPair } from './bass-fm-core';
import { FormantFilter } from './bass-formant-core';
import { processBiquad } from './bands-core';
import { stageMatchReset, stageMatchStep } from './bass-match-core';
import { kWeightCoefficients } from './k-weighting';
import { meanSquare } from './loudness';
import { dbToGain, gainToDb } from './db';
import { BrickwallLimiter } from './limiter-core';

const BLOCK = 128;

export interface BassRenderInput {
  sampleRate: number;
  chain: BassChainParams;
  /** Note frequency, Hz. */
  noteHz: number;
  /** Gate-on time, s (the note starts at 0). */
  holdSeconds: number;
  /** Rendered after the note off, s. */
  tailSeconds: number;
  /** Matched-bypass trim (dB) applied to a bypassed stage's path, as the graph does. */
  bypassTrimsDb?: Partial<Record<BassEffectStageId, number>>;
  /** Records this stage's input and output (whether or not it is bypassed). */
  capture?: BassEffectStageId;
}

export type BassEffectStageId = 'distortion' | 'formant' | 'comb' | 'filter';

export interface BassRenderResult {
  /** Limiter output sample peak, dBFS. */
  outputPeakDb: number;
  /** Peak reaching the limiter, dBFS. */
  preLimiterPeakDb: number;
  /** Deepest limiter gain reduction, dB (≤ 0). */
  limiterGrDb: number;
  /**
   * Samples reaching the limiter that were NaN or ±∞. The limiter maps them to silence, which
   * would hide a DSP fault, so the safety test requires 0.
   */
  nonFiniteSamples: number;
  /** RMS of the chain output over the held note, dBFS. */
  heldRmsDb: number;
  /** The chain output (mono, before the limiter). */
  output: Float32Array;
  /** Input and output of the `capture` stage (with the stage processing, even if bypassed). */
  captured?: { input: Float32Array; output: Float32Array };
}

export function renderBassChain(input: BassRenderInput): BassRenderResult {
  const { sampleRate: fs, chain } = input;
  const n = Math.round((input.holdSeconds + input.tailSeconds) * fs);
  const offAt = Math.round(input.holdSeconds * fs);
  const fm = new FmOperatorPair({
    sampleRate: fs,
    oversample: chain.oversample,
    params: { ...chain.fm, bypass: chain.bypass.fm },
  });
  const dist = new Distorter({
    sampleRate: fs,
    oversample: chain.oversample,
    params: chain.distortion,
  });
  const formant = new FormantFilter({ sampleRate: fs, params: chain.formant });
  const comb = new CombFilter({ sampleRate: fs, params: chain.comb });
  const lp = bassFilterCoefficients(chain.filter, fs);
  let s1 = 0;
  let s2 = 0;
  const level = dbToGain(chain.levelDb);
  const limiter = new BrickwallLimiter({ sampleRate: fs });

  const out = new Float32Array(n);
  const a = new Float32Array(BLOCK);
  const b = new Float32Array(BLOCK);
  const limL = new Float32Array(BLOCK);
  const limR = new Float32Array(BLOCK);
  let outPeak = 0;
  let prePeak = 0;
  let minGr = 0;
  let heldSq = 0;
  let nonFinite = 0;
  const trim = (id: BassEffectStageId) =>
    dbToGain(input.bypassTrimsDb?.[id] ?? 0);
  const cap = input.capture;
  const capIn = cap ? new Float32Array(n) : null;
  const capOut = cap ? new Float32Array(n) : null;
  const tmp = new Float32Array(BLOCK);

  fm.noteOn(input.noteHz);
  let off = false;
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    if (!off && o >= offAt) {
      fm.noteOff();
      off = true;
    }
    const x = a.subarray(0, len);
    const y = b.subarray(0, len);
    fm.process([x], len);
    let cur = x;
    let other = y;
    const stage = (
      id: BassEffectStageId,
      run: (i: Float32Array, o: Float32Array) => void,
    ) => {
      const bypassed = chain.bypass[id];
      if (id === cap) {
        capIn!.set(cur, o);
        run(cur, bypassed ? tmp.subarray(0, len) : other);
        capOut!.set(bypassed ? tmp.subarray(0, len) : other, o);
      } else if (!bypassed) run(cur, other);
      if (bypassed) {
        const g = trim(id);
        if (g !== 1) for (let i = 0; i < len; i++) cur[i] *= g;
        return;
      }
      [cur, other] = [other, cur];
    };
    stage('distortion', (i, o2) => dist.process([i], [o2], len));
    stage('formant', (i, o2) => formant.process([i], [o2], len));
    stage('comb', (i, o2) => comb.process([i], [o2], len));
    stage('filter', (i, o2) => {
      for (let k = 0; k < len; k++) {
        const v = i[k];
        const yv = lp.b0 * v + s1;
        s1 = lp.b1 * v - lp.a1 * yv + s2;
        s2 = lp.b2 * v - lp.a2 * yv;
        o2[k] = yv;
      }
    });
    for (let i = 0; i < len; i++) {
      let v = cur[i];
      v *= level;
      if (!Number.isFinite(v)) nonFinite++;
      out[o + i] = v;
      prePeak = Math.max(prePeak, Math.abs(Math.fround(v)));
      if (o + i < offAt) heldSq += v * v;
    }
    const block = out.subarray(o, o + len);
    limiter.process(
      [block, block],
      [limL.subarray(0, len), limR.subarray(0, len)],
      len,
    );
    if (limiter.gainReductionDb < minGr) minGr = limiter.gainReductionDb;
    for (let i = 0; i < len; i++)
      outPeak = Math.max(outPeak, Math.abs(limL[i]), Math.abs(limR[i]));
  }
  return {
    outputPeakDb: gainToDb(outPeak),
    preLimiterPeakDb: gainToDb(prePeak),
    limiterGrDb: minGr,
    nonFiniteSamples: nonFinite,
    heldRmsDb: gainToDb(Math.sqrt(heldSq / Math.max(1, offAt))),
    output: out,
    captured: capIn && capOut ? { input: capIn, output: capOut } : undefined,
  };
}

/**
 * The matched-bypass trim (dB) the graph would settle on for `stage` with this preset and note:
 * the stage's input and output, K-weighted, in 2048-sample blocks into stageMatchStep. null if
 * the measurement never completes (too little non-silent material).
 */
export function measureStageTrimDb(
  input: Omit<BassRenderInput, 'capture' | 'bypassTrimsDb'>,
  stage: BassEffectStageId,
): number | null {
  const fs = input.sampleRate;
  const r = renderBassChain({ ...input, capture: stage });
  const k = kWeightCoefficients(fs);
  const weigh = (x: Float32Array) =>
    k.reduce<ArrayLike<number>>((y, c) => processBiquad(c, y), x);
  const wi = weigh(r.captured!.input);
  const wo = weigh(r.captured!.output);
  const N = 2048;
  let m = stageMatchReset();
  for (let o = 0; o + N <= wi.length; o += N) {
    const sl = (a: ArrayLike<number>) =>
      Array.prototype.slice.call(a, o, o + N);
    m = stageMatchStep(m, meanSquare(sl(wi)), meanSquare(sl(wo)), N / fs);
  }
  return m.phase === 'matched' ? m.gainDb : null;
}
