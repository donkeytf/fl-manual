/**
 * Offline (pure JS) render of a multiband demo's signal chain, used by
 * multiband-safety.test.ts to prove that every preset stays under the −1 dBFS ceiling.
 *
 *   stems (manifest gain) -> bus (sum) -+-> [multi]  LR4 split -> compressor per band -> solo/mute mask -> sum
 *                                       +-> [single] one compressor
 *   -> loudness-match gain (B only, when effective matching is on) -> BrickwallLimiter -> master (0 dB)
 *
 * The band split (bands-core processBands), the compressor (compressor-core) and the
 * limiter (limiter-core) are the real cores, not copies. As in the compression render, the
 * loudness match is approximated by one static gain from the plain RMS of both paths
 * (clamped to ±24 dB like the engine's), and master volume is taken at its loudest (0 dB).
 */

import { processBands } from '../../audio/bands-core';
import { Compressor } from '../../audio/compressor-core';
import { dbToGain, gainToDb } from '../../audio/db';
import { BrickwallLimiter } from '../../audio/limiter-core';
import { matchGainDb, meanSquare } from '../../audio/loudness';
import { type Channels, peakOf } from '../compression/safety-render';
import {
  BAND_COUNT,
  type CompSettings,
  type MbSettings,
  effectiveMatching,
  maskGains,
  toParams,
} from './model';

const BLOCK = 128;

export interface MbRenderInput {
  sampleRate: number;
  settings: MbSettings;
  /** The source's stems, each already scaled by its manifest gain. Same length. */
  stems: Channels[];
  /** Force the match gain (dB), to test the engine's worst case (+24 dB). */
  matchOverrideDb?: number;
}

export interface MbRenderResult {
  outputPeak: number;
  outputPeakDb: number;
  preLimiterPeakDb: number;
  bypassPreLimiterPeakDb: number;
  limiterGrDb: number;
  limiterPreClampPeakDb: number;
  matchGainDb: number;
}

/** Sums stems into one stereo bus. */
export function sumStems(stems: readonly Channels[]): Channels {
  const n = stems[0][0].length;
  const out: Channels = [new Float32Array(n), new Float32Array(n)];
  for (const st of stems)
    for (let c = 0; c < 2; c++) {
      const src = st[c % st.length];
      for (let i = 0; i < n; i++) out[c][i] += src[i];
    }
  return out;
}

function compress(
  sampleRate: number,
  c: CompSettings,
  input: Channels,
): Channels {
  const n = input[0].length;
  const comp = new Compressor({ sampleRate, ...toParams(c), lookaheadMs: 0 });
  const out: Channels = input.map(() => new Float32Array(n));
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    comp.process(
      input.map((ch) => ch.subarray(o, o + len)),
      [],
      out.map((ch) => ch.subarray(o, o + len)),
      len,
    );
  }
  return out;
}

/** The processed (B) path before matching: the chain the session builds. */
export function processMultiband(
  sampleRate: number,
  settings: MbSettings,
  input: Channels,
): Channels {
  const n = input[0].length;
  if (settings.mode === 'single')
    return compress(sampleRate, settings.single, input);
  // per channel: bands[k] for that channel
  const split = input.map((ch) =>
    processBands(settings.crossovers, sampleRate, ch),
  );
  const masks = maskGains(settings);
  const out: Channels = input.map(() => new Float32Array(n));
  for (let k = 0; k < BAND_COUNT; k++) {
    if (masks[k] === 0) continue;
    const band: Channels = split.map((bands) => Float32Array.from(bands[k]));
    const y = compress(sampleRate, settings.bands[k], band);
    for (let c = 0; c < out.length; c++)
      for (let i = 0; i < n; i++) out[c][i] += masks[k] * y[c][i];
  }
  return out;
}

function rmsOf(chs: readonly Float32Array[]): number {
  let ms = 0;
  for (const ch of chs) ms += meanSquare(ch);
  return Math.sqrt(ms / chs.length);
}

function runLimiter(sampleRate: number, input: Channels) {
  const n = input[0].length;
  const lim = new BrickwallLimiter({ sampleRate });
  const out: Channels = input.map(() => new Float32Array(n));
  let minGr = 0;
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    lim.process(
      input.map((c) => c.subarray(o, o + len)),
      out.map((c) => c.subarray(o, o + len)),
      len,
    );
    if (lim.gainReductionDb < minGr) minGr = lim.gainReductionDb;
  }
  return { out, minGr, preClamp: lim.maxPreClampPeak };
}

export function renderMultiband(input: MbRenderInput): MbRenderResult {
  const { sampleRate, settings } = input;
  const a = sumStems(input.stems);
  const b = processMultiband(sampleRate, settings, a);
  let matchDb = 0;
  if (input.matchOverrideDb !== undefined) matchDb = input.matchOverrideDb;
  else if (effectiveMatching(settings))
    matchDb = matchGainDb(rmsOf(a), rmsOf(b)) ?? 0;
  if (matchDb !== 0) {
    const g = dbToGain(matchDb);
    for (const ch of b) for (let i = 0; i < ch.length; i++) ch[i] *= g;
  }
  const rb = runLimiter(sampleRate, b);
  const ra = runLimiter(sampleRate, a);
  const outputPeak = Math.max(peakOf(rb.out), peakOf(ra.out));
  return {
    outputPeak,
    outputPeakDb: gainToDb(outputPeak),
    preLimiterPeakDb: gainToDb(peakOf(b)),
    bypassPreLimiterPeakDb: gainToDb(peakOf(a)),
    limiterGrDb: Math.min(rb.minGr, ra.minGr),
    limiterPreClampPeakDb: gainToDb(Math.max(rb.preClamp, ra.preClamp)),
    matchGainDb: matchDb,
  };
}
