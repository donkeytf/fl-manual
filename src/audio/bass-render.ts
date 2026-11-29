/**
 * Offline (pure JS) render of the bass sound-design chain, used by bass-safety.test.ts to prove
 * that every demo preset stays under the −1 dBFS ceiling. It runs the same cores, in the same
 * order and the same 128-sample blocks as the worklets (bass-graph.ts):
 *
 *   FmOperatorPair -> Distorter -> FormantFilter -> CombFilter -> low-pass -> level -> BrickwallLimiter
 *
 * - A bypassed stage is skipped (in the graph its dry path is a plain delay, which does not
 *   change the peak). The 20 ms bypass crossfades are not modelled (presets are static).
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
}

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
    const stage = (run: (i: Float32Array, o: Float32Array) => void) => {
      run(cur, other);
      [cur, other] = [other, cur];
    };
    if (!chain.bypass.distortion)
      stage((i, o2) => dist.process([i], [o2], len));
    if (!chain.bypass.formant)
      stage((i, o2) => formant.process([i], [o2], len));
    if (!chain.bypass.comb) stage((i, o2) => comb.process([i], [o2], len));
    for (let i = 0; i < len; i++) {
      let v = cur[i];
      if (!chain.bypass.filter) {
        const yv = lp.b0 * v + s1;
        s1 = lp.b1 * v - lp.a1 * yv + s2;
        s2 = lp.b2 * v - lp.a2 * yv;
        v = yv;
      }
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
  };
}
