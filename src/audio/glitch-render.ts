/**
 * Offline (pure JS) render of the glitch and granular chain, used by glitch-safety.test.ts to
 * prove that every demo preset stays under the −1 dBFS ceiling. It runs the same cores, in the
 * same order and the same 128-sample blocks as the worklets (glitch-graph.ts), with the same
 * absolute frame clock:
 *
 *   input -> WarpStage ×4 -> GranularStage -> Distorter (crush, 1×) -> level -> BrickwallLimiter
 *
 * - A bypassed stage is skipped (in the graph its dry path is a plain wire, so the steady state
 *   is the same). The 20 ms bypass crossfades are not modelled (presets are static).
 * - Engine: attachGlitchChainToEngine turns loudness matching off, so on B the limiter sees the
 *   chain output directly; A (the dry stem) is not rendered here. Master volume at its loudest.
 */

import { Distorter } from './bass-distortion-core';
import { dbToGain, gainToDb } from './db';
import {
  CRUSH_OVERSAMPLE,
  type GlitchChainParams,
  crushDistortionParams,
} from './glitch-chain-core';
import { GranularStage } from './glitch-granular-core';
import type { Transport } from './glitch-sequencer-core';
import { WARP_KINDS, WarpStage } from './glitch-warp-core';
import { BrickwallLimiter } from './limiter-core';

const BLOCK = 128;

interface BlockStage {
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
    frame: number,
  ): void;
}

export interface GlitchRenderInput {
  sampleRate: number;
  chain: GlitchChainParams;
  /** The material, mono or stereo. */
  input: readonly Float32Array[];
  /** Absolute frame of the first input sample, and of bar 1 (default 0). */
  originFrame?: number;
  /** Granular PRNG seed (default 1, as in the graph). */
  seed?: number;
}

export interface GlitchRenderResult {
  outputPeakDb: number;
  preLimiterPeakDb: number;
  /** Deepest limiter gain reduction, dB (≤ 0). */
  limiterGrDb: number;
  /** RMS of the chain output, dBFS. */
  rmsDb: number;
  /** Chain output before the limiter, stereo. */
  output: [Float32Array, Float32Array];
}

/** The non-bypassed stages, in chain order, as block processors. */
export function buildGlitchStages(
  sampleRate: number,
  chain: GlitchChainParams,
  transport: Transport,
  seed = 1,
): BlockStage[] {
  const stages: BlockStage[] = [];
  for (const kind of WARP_KINDS)
    if (!chain.bypass[kind])
      stages.push(
        new WarpStage({
          sampleRate,
          kind,
          params: chain[kind],
          pattern: chain.pattern,
          transport,
        }),
      );
  if (!chain.bypass.granular)
    stages.push(
      new GranularStage({
        sampleRate,
        params: chain.granular,
        pattern: chain.pattern,
        transport,
        seed,
      }),
    );
  if (!chain.bypass.crush) {
    const d = new Distorter({
      sampleRate,
      oversample: CRUSH_OVERSAMPLE,
      params: crushDistortionParams(chain.crush),
    });
    stages.push({ process: (i, o, n) => d.process(i, o, n) });
  }
  return stages;
}

export function renderGlitchChain(
  input: GlitchRenderInput,
): GlitchRenderResult {
  const { sampleRate: fs, chain } = input;
  const origin = input.originFrame ?? 0;
  const n = input.input[0]?.length ?? 0;
  const transport: Transport = {
    originFrame: origin,
    bpm: chain.bpm,
    sampleRate: fs,
  };
  const stages = buildGlitchStages(fs, chain, transport, input.seed ?? 1);
  const level = dbToGain(chain.levelDb);
  const limiter = new BrickwallLimiter({ sampleRate: fs });
  const out: [Float32Array, Float32Array] = [
    new Float32Array(n),
    new Float32Array(n),
  ];
  const bufA = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  const bufB = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  const limL = new Float32Array(BLOCK);
  const limR = new Float32Array(BLOCK);
  let outPeak = 0;
  let prePeak = 0;
  let minGr = 0;
  let sq = 0;
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    for (let c = 0; c < 2; c++) {
      const src = input.input[c] ?? input.input[0];
      bufA[c].set(src.subarray(o, o + len));
    }
    let cur = bufA.map((b) => b.subarray(0, len));
    let other = bufB.map((b) => b.subarray(0, len));
    for (const s of stages) {
      s.process(cur, other, len, origin + o);
      [cur, other] = [other, cur];
    }
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < len; i++) {
        const v = Math.fround(cur[c][i] * level);
        out[c][o + i] = v;
        prePeak = Math.max(prePeak, Math.abs(v));
        sq += v * v;
      }
    limiter.process(
      [out[0].subarray(o, o + len), out[1].subarray(o, o + len)],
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
    rmsDb: gainToDb(Math.sqrt(sq / Math.max(1, 2 * n))),
    output: out,
  };
}
