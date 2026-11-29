/**
 * Offline (pure JS) render of the glitch lesson's signal path, used by glitch-lesson-safety.test.ts
 * to prove that every preset stays under the −1 dBFS ceiling without leaning on the limiter. It
 * follows graph.ts and the engine, with the real cores, not copies:
 *
 *   source -> renderGlitchChain (the 14.3 cores, 128-sample blocks, absolute frame clock, level)
 *          -> [layer mode: high-pass (the node's coefficients) -> width -> layer level, + source]
 *          -> loudness-match gain -> BrickwallLimiter                                    (B)
 *   source -> BrickwallLimiter                                                            (A)
 *
 * The match gain is the one the engine's static matcher can settle on: K-weighted (the engine's
 * rough K-weighting, k-weighting.ts), mono down-mix, 50 ms blocks gated on the dry path at
 * −60 dBFS, 3 s of gated material, clamped to ±24 dB. Because a glitch pattern changes the level
 * from step to step, the 3 s estimate depends on where the measurement starts; the render tries
 * a start on every 1/16 step (every glitch-step boundary) and uses the LARGEST gain (the worst case for the limiter), and reports
 * the whole-loop value too. Master volume at its loudest (0 dB).
 */

import { processBiquad } from '../../audio/bands-core';
import { dbToGain, gainToDb } from '../../audio/db';
import { webAudioCoefficients } from '../../audio/eq-core';
import { renderGlitchChain } from '../../audio/glitch-render';
import { kWeightCoefficients } from '../../audio/k-weighting';
import { BrickwallLimiter } from '../../audio/limiter-core';
import { DEFAULT_MATCH_OPTIONS } from '../../audio/loudness';
import { HP_Q_DB } from './graph';
import { type GlitchSettings, widthGains } from './model';

const BLOCK = 128;
/** The engine's matcher reads its analysers every 50 ms. */
export const MATCH_BLOCK_SECONDS = 0.05;

export type Channels = Float32Array[];

export interface LessonRenderInput {
  sampleRate: number;
  settings: GlitchSettings;
  /** The source as it loops on the engine's bus (mono or stereo), bar 1 at sample 0. */
  source: readonly Float32Array[];
}

export interface LessonRenderResult {
  outputPeakDb: number;
  /** Peak reaching the limiter on B (after the match gain), dBFS. */
  preLimiterPeakDb: number;
  /** Peak reaching the limiter on A (the dry source), dBFS. */
  bypassPreLimiterPeakDb: number;
  /** Deepest limiter gain reduction on either path, dB (≤ 0). */
  limiterGrDb: number;
  /** Match gain used (worst case over measurement starts; 0 with matching off), dB. */
  matchGainDb: number;
  /** Match gain over the whole render, dB (null if silent). */
  matchWholeDb: number | null;
  /** B before the match gain, stereo. */
  b: [Float32Array, Float32Array];
}

const stereo = (src: readonly Float32Array[]): [Float32Array, Float32Array] => [
  src[0],
  src[1] ?? src[0],
];

/** Layer mode: high-pass, width and level on the glitch output, then the dry source added. */
export function placeLayer(
  sampleRate: number,
  settings: GlitchSettings,
  dry: readonly Float32Array[],
  wet: readonly Float32Array[],
): [Float32Array, Float32Array] {
  const p = settings.placement;
  const [dl, dr] = stereo(dry);
  if (!p.layer) return [Float32Array.from(wet[0]), Float32Array.from(wet[1])];
  let wl: ArrayLike<number> = wet[0];
  let wr: ArrayLike<number> = wet[1];
  if (p.hpHz > 0) {
    const c = webAudioCoefficients(
      { type: 'highpass', frequency: p.hpHz, Q: HP_Q_DB, gain: 0 },
      sampleRate,
    );
    wl = processBiquad(c, wl);
    wr = processBiquad(c, wr);
  }
  const { same, cross } = widthGains(p.width);
  const g = dbToGain(p.layerDb);
  const n = dl.length;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = wl[i];
    const b = wr[i];
    l[i] = dl[i] + g * (same * a + cross * b);
    r[i] = dr[i] + g * (cross * a + same * b);
  }
  return [l, r];
}

/** K-weighted mean square of the mono down-mix, per 50 ms block. */
export function blockLoudness(
  chs: readonly ArrayLike<number>[],
  sampleRate: number,
): Float64Array {
  const n = chs[0].length;
  const mono = new Float64Array(n);
  const r = chs[1] ?? chs[0];
  for (let i = 0; i < n; i++) mono[i] = (chs[0][i] + r[i]) / 2;
  const y = kWeightCoefficients(sampleRate).reduce<ArrayLike<number>>(
    (s, c) => processBiquad(c, s),
    mono,
  );
  const len = Math.round(MATCH_BLOCK_SECONDS * sampleRate);
  const nb = Math.floor(n / len);
  const out = new Float64Array(nb);
  for (let b = 0; b < nb; b++) {
    let s = 0;
    for (let i = b * len; i < (b + 1) * len; i++) s += y[i] * y[i];
    out[b] = s / len;
  }
  return out;
}

export interface MatchEstimate {
  /** Largest gain over every measurement start, dB. */
  worstDb: number;
  /** Over the whole render, dB (null if silent). */
  wholeDb: number | null;
}

/**
 * The engine's static match (matchGainDb on integrated, dry-gated block mean squares) over 3 s
 * of gated blocks from each start, wrapping round the loop.
 */
export function estimateMatch(
  dry: Float64Array,
  wet: Float64Array,
  startBlocks: readonly number[],
): MatchEstimate {
  const o = DEFAULT_MATCH_OPTIONS;
  const gate = 10 ** (o.silenceDb / 10);
  const need = Math.round(o.minMeasureSec / MATCH_BLOCK_SECONDS);
  const nb = dry.length;
  const gain = (sd: number, sw: number): number | null => {
    if (!(sd > 0) || !(sw > 1e-20)) return null;
    const raw = 10 * Math.log10(sd / sw);
    return Math.max(-o.maxDb, Math.min(o.maxDb, raw));
  };
  let sdAll = 0;
  let swAll = 0;
  for (let b = 0; b < nb; b++)
    if (dry[b] >= gate) {
      sdAll += dry[b];
      swAll += wet[b];
    }
  const wholeDb = gain(sdAll, swAll);
  let worst = Number.NEGATIVE_INFINITY;
  for (const s0 of startBlocks) {
    let sd = 0;
    let sw = 0;
    let got = 0;
    for (let k = 0; k < nb && got < need; k++) {
      const b = (s0 + k) % nb;
      if (dry[b] < gate) continue;
      sd += dry[b];
      sw += wet[b];
      got++;
    }
    const g = gain(sd, sw);
    // a silent wet path never settles (the engine holds 0 dB): count it as the clamp
    worst = Math.max(worst, g ?? (sd > 0 ? o.maxDb : 0));
  }
  return {
    worstDb: Number.isFinite(worst) ? worst : (wholeDb ?? 0),
    wholeDb,
  };
}

function runLimiter(sampleRate: number, chs: readonly Float32Array[]) {
  const n = chs[0].length;
  const lim = new BrickwallLimiter({ sampleRate });
  const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  let peak = 0;
  let gr = 0;
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    lim.process(
      [chs[0].subarray(o, o + len), chs[1].subarray(o, o + len)],
      [out[0].subarray(0, len), out[1].subarray(0, len)],
      len,
    );
    gr = Math.min(gr, lim.gainReductionDb);
    for (let i = 0; i < len; i++)
      peak = Math.max(peak, Math.abs(out[0][i]), Math.abs(out[1][i]));
  }
  return { peak, gr };
}

function peakOf(chs: readonly ArrayLike<number>[]): number {
  let p = 0;
  for (const c of chs)
    for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i]));
  return p;
}

export function renderLesson(input: LessonRenderInput): LessonRenderResult {
  const { sampleRate: fs, settings } = input;
  const dry = stereo(input.source);
  const wet = renderGlitchChain({
    sampleRate: fs,
    chain: settings.chain,
    input: dry,
  }).output;
  const b = placeLayer(fs, settings, dry, wet);
  let matchDb = 0;
  let wholeDb: number | null = null;
  if (settings.matching) {
    // a measurement can start on any glitch step: try every 1/16 step boundary
    const step = (60 / settings.chain.bpm / 4) * fs;
    const blockLen = Math.round(MATCH_BLOCK_SECONDS * fs);
    const steps = Math.floor(dry[0].length / step);
    const starts = Array.from({ length: Math.max(1, steps) }, (_, k) =>
      Math.floor((k * step) / blockLen),
    );
    const est = estimateMatch(
      blockLoudness(dry, fs),
      blockLoudness(b, fs),
      starts,
    );
    matchDb = est.worstDb;
    wholeDb = est.wholeDb;
  }
  const g = dbToGain(matchDb);
  const bm = b.map((c) => c.map((v) => Math.fround(v * g)));
  const rb = runLimiter(fs, bm);
  const ra = runLimiter(fs, dry);
  return {
    outputPeakDb: gainToDb(Math.max(rb.peak, ra.peak)),
    preLimiterPeakDb: gainToDb(peakOf(bm)),
    bypassPreLimiterPeakDb: gainToDb(peakOf(dry)),
    limiterGrDb: Math.min(rb.gr, ra.gr),
    matchGainDb: matchDb,
    matchWholeDb: wholeDb,
    b,
  };
}

/** Tiles a loop `times` times (the engine loops the stem). */
export function tile(src: readonly Float32Array[], times: number): Channels {
  return src.map((c) => {
    const out = new Float32Array(c.length * times);
    for (let k = 0; k < times; k++) out.set(c, k * c.length);
    return out;
  });
}
