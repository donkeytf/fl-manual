/**
 * Offline (pure JS) render of the growl builder's whole signal path, used for the FM bypass
 * match (match.ts), the resampling demo and the safety tests. It runs the real bass cores in the
 * same order and the same 128-sample blocks as the worklets (like src/audio/bass-render.ts,
 * which renders one held note), but takes any list of note events (the riff, a held note) and
 * adds the lesson's own parts after the chain:
 *
 *   FM pair -> [distortion | latency delay] -> [formant] -> [comb] -> [low-pass] -> level
 *     -> FM trim -> [sub split: growl high-passed at the crossover (2 × Butterworth) + sine sub]
 *     -> BrickwallLimiter (both channels; the chain is mono)
 *
 * - Matched bypass: a bypassed effect stage plays its input times `bypassTrimsDb[stage]`, as
 *   the graph does (src/audio/bass-graph.ts). A bypassed FM source is trimmed by `fmTrimDb`
 *   and a bypassed sub split by `subTrimDb` (graph.ts). All default to 0 dB.
 * - A bypassed distortion is a plain delay of its latency, as in the graph (its dry path is
 *   latency-matched), so the sub split lines up the same way live and offline.
 * - The sine sub: phase continuous, re-pitched at each note-on, a linear envelope with the FM
 *   amp envelope's attack and release times, delayed by the chain latency (graph.ts does the
 *   same with native nodes).
 */

import { processBiquad } from '../../audio/bands-core';
import {
  type BassChainParams,
  bassChainLatencySamples,
  bassFilterCoefficients,
} from '../../audio/bass-chain-core';
import { CombFilter } from '../../audio/bass-comb-core';
import { Distorter } from '../../audio/bass-distortion-core';
import { FmOperatorPair } from '../../audio/bass-fm-core';
import { FormantFilter } from '../../audio/bass-formant-core';
import { oversamplingLatency } from '../../audio/bass-oversample';
import type { BassEffectStageId } from '../../audio/bass-render';
import { dbToGain, gainToDb } from '../../audio/db';
import {
  type BiquadCoefficients,
  webAudioCoefficients,
} from '../../audio/eq-core';
import { kWeightCoefficients } from '../../audio/k-weighting';
import { BrickwallLimiter } from '../../audio/limiter-core';
import type { GrowlSettings } from './model';
import type { NoteEvent } from './riff';

const BLOCK = 128;

/** Q of each crossover high-pass in the node's dB units (Butterworth, 1/√2). */
export const CROSSOVER_Q_DB = 20 * Math.log10(Math.SQRT1_2);

export function crossoverCoefficients(
  hz: number,
  sampleRate: number,
): BiquadCoefficients {
  return webAudioCoefficients(
    { type: 'highpass', frequency: hz, Q: CROSSOVER_Q_DB, gain: 0 },
    sampleRate,
  );
}

/** K-weighted (the matchers' rough K-weighting) mean square of `x` over samples [from, to). */
export function kWeightedMeanSquare(
  x: ArrayLike<number>,
  sampleRate: number,
  from = 0,
  to = x.length,
): number {
  const y = kWeightCoefficients(sampleRate).reduce<ArrayLike<number>>(
    (s, c) => processBiquad(c, s),
    x,
  );
  let s = 0;
  const a = Math.max(0, from);
  const b = Math.min(y.length, to);
  for (let i = a; i < b; i++) s += y[i] * y[i];
  return b > a ? s / (b - a) : 0;
}

/** Transposed direct form II biquad, float64 state. */
class Bq {
  private s1 = 0;
  private s2 = 0;
  constructor(private readonly c: BiquadCoefficients) {}
  run(x: number): number {
    const { b0, b1, b2, a1, a2 } = this.c;
    const y = b0 * x + this.s1;
    this.s1 = b1 * x - a1 * y + this.s2;
    this.s2 = b2 * x - a2 * y;
    return y;
  }
}

/** Linear sub envelope: ramps from wherever it is, like a native linearRamp. */
class SubEnv {
  private from = 0;
  private to = 0;
  private start = 0;
  private len = 1;
  level(t: number): number {
    if (t >= this.start + this.len) return this.to;
    return this.from + ((this.to - this.from) * (t - this.start)) / this.len;
  }
  ramp(target: number, t: number, seconds: number): void {
    this.from = this.level(t);
    this.to = target;
    this.start = t;
    this.len = Math.max(1e-6, seconds);
  }
}

export interface GrowlRenderInput {
  sampleRate: number;
  settings: GrowlSettings;
  events: readonly NoteEvent[];
  /** Length of the render, s. */
  seconds: number;
  /** Matched-bypass trims of bypassed effect stages, dB (the graph's, see bass-render.ts). */
  bypassTrimsDb?: Partial<Record<BassEffectStageId, number>>;
  /** Trim of a bypassed FM source, dB (graph.ts). */
  fmTrimDb?: number;
  /** Trim of a bypassed sub split, dB (graph.ts). */
  subTrimDb?: number;
}

export interface GrowlRenderResult {
  /** Mono output, before the limiter. */
  output: Float32Array;
  /** The growl before the sub split (after the level and FM trim). */
  growl: Float32Array;
  /** Peak reaching the limiter, dBFS. */
  preLimiterPeakDb: number;
  /** Limiter output sample peak, dBFS. */
  outputPeakDb: number;
  /** Deepest limiter gain reduction, dB (≤ 0). */
  limiterGrDb: number;
  /** NaN or ±∞ samples reaching the limiter (it would silence them and hide a fault). */
  nonFiniteSamples: number;
}

export function renderGrowl(input: GrowlRenderInput): GrowlRenderResult {
  const { sampleRate: fs, settings } = input;
  const chain: BassChainParams = settings.chain;
  const n = Math.max(1, Math.round(input.seconds * fs));
  const trim = (id: BassEffectStageId) =>
    dbToGain(input.bypassTrimsDb?.[id] ?? 0);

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
  const distDelay = new Float32Array(oversamplingLatency(chain.oversample));
  let distPos = 0;
  const formant = new FormantFilter({ sampleRate: fs, params: chain.formant });
  const comb = new CombFilter({ sampleRate: fs, params: chain.comb });
  const lp = new Bq(bassFilterCoefficients(chain.filter, fs));
  const level =
    dbToGain(chain.levelDb) *
    (chain.bypass.fm ? dbToGain(input.fmTrimDb ?? 0) : 1);

  const sub = settings.sub;
  const hp1 = new Bq(crossoverCoefficients(sub.crossoverHz, fs));
  const hp2 = new Bq(crossoverCoefficients(sub.crossoverHz, fs));
  const subGain = dbToGain(sub.subLevelDb);
  const subTrim = dbToGain(input.subTrimDb ?? 0);
  const subEnv = new SubEnv();
  const latency = bassChainLatencySamples(chain.oversample);
  let subPhase = 0;
  let subHz = 0;

  const limiter = new BrickwallLimiter({ sampleRate: fs });
  const events = [...input.events].sort((a, b) => a.t - b.t);
  const eventSample = events.map((e) => Math.round(e.t * fs));
  let next = 0;
  // the sub hears each event `latency` samples later, like the live graph's delay
  let subNext = 0;

  const out = new Float32Array(n);
  const growl = new Float32Array(n);
  const x = new Float32Array(BLOCK);
  const a = new Float32Array(BLOCK);
  const b = new Float32Array(BLOCK);
  const limL = new Float32Array(BLOCK);
  const limR = new Float32Array(BLOCK);
  let prePeak = 0;
  let outPeak = 0;
  let minGr = 0;
  let nonFinite = 0;

  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    // a note event takes effect at the first block that starts at or after it, as a port
    // message does in the worklet (and as bass-render.ts renders note-offs)
    while (next < events.length && eventSample[next] <= o) {
      const e = events[next++];
      if (e.type === 'on') fm.noteOn(e.hz);
      else fm.noteOff();
    }
    const xs = x.subarray(0, len);
    fm.process([xs], len);
    let cur = xs;
    let other = b.subarray(0, len);
    const scale = (g: number) => {
      if (g !== 1) for (let i = 0; i < len; i++) cur[i] *= g;
    };
    const as = a.subarray(0, len);
    if (!chain.bypass.distortion) {
      dist.process([cur], [as], len);
    } else {
      for (let i = 0; i < len; i++) {
        if (distDelay.length === 0) as[i] = cur[i];
        else {
          as[i] = distDelay[distPos];
          distDelay[distPos] = cur[i];
          distPos = (distPos + 1) % distDelay.length;
        }
      }
    }
    cur = as;
    other = b.subarray(0, len);
    if (chain.bypass.distortion) scale(trim('distortion'));
    const stage = (
      id: 'formant' | 'comb',
      run: (i: Float32Array, o2: Float32Array) => void,
    ) => {
      if (chain.bypass[id]) {
        scale(trim(id));
        return;
      }
      run(cur, other);
      [cur, other] = [other, cur];
    };
    stage('formant', (i, o2) => formant.process([i], [o2], len));
    stage('comb', (i, o2) => comb.process([i], [o2], len));
    const filterGain = chain.bypass.filter ? trim('filter') : 1;

    for (let i = 0; i < len; i++) {
      const at = o + i;
      let v = chain.bypass.filter ? cur[i] * filterGain : lp.run(cur[i]);
      v *= level;
      growl[at] = v;
      const t = at / fs;
      while (subNext < events.length && eventSample[subNext] + latency <= at) {
        const e = events[subNext];
        const te = (eventSample[subNext] + latency) / fs;
        subNext++;
        if (e.type === 'on') {
          subHz = e.hz;
          subEnv.ramp(1, te, chain.fm.ampEnv.attack);
        } else subEnv.ramp(0, te, chain.fm.ampEnv.release);
      }
      const s = subGain * subEnv.level(t) * Math.sin(2 * Math.PI * subPhase);
      subPhase += subHz / fs;
      if (subPhase >= 1) subPhase -= Math.floor(subPhase);
      // the split's processor runs either way (its filters keep their state), as in the graph
      const split = hp2.run(hp1.run(v)) + s;
      v = sub.bypass ? v * subTrim : split;
      if (!Number.isFinite(v)) nonFinite++;
      out[at] = v;
      prePeak = Math.max(prePeak, Math.abs(Math.fround(v)));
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
    output: out,
    growl,
    preLimiterPeakDb: gainToDb(prePeak),
    outputPeakDb: gainToDb(outPeak),
    limiterGrDb: minGr,
    nonFiniteSamples: nonFinite,
  };
}
