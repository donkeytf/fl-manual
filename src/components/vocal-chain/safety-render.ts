/**
 * Offline (pure JS) render of the vocal chain lesson's signal path, used by
 * vocal-chain-safety.test.ts to prove that every preset stays under the −1 dBFS ceiling.
 * It follows graph.ts stage by stage, with the real cores, not copies:
 *
 *   vocal -> inserts in the preset's order (bypassed ones skipped) -> post -+-> B
 *                                            post -> reverb send -> IR -> duck -+
 *                                            post -> delay loop (HP, LP, fb) -> duck -+
 *   kick (backing, untouched) ---------------------------------------------------> B
 *   A = vocal + kick
 *   B -> loudness-match gain (when matching is on) -> BrickwallLimiter;  A -> BrickwallLimiter
 *
 * - EQ: eq-core's Web Audio biquad coefficients (the same values the nodes get), run with
 *   bands-core's float64 biquad.
 * - Compressor, de-esser gain stage and both ducks: compressor-core, stereo-linked like the
 *   worklet. The de-esser is the same split-band topology as vocal-deesser.ts (LR4 bands,
 *   LP4 detector), stereo-linked.
 * - Saturation: vocal-saturation-core's `saturate` per sample (the node's 4x oversampling is
 *   not modelled; |y| <= 1/drive either way).
 * - Reverb: vocal-sends-core's stereo IR, convolved by FFT. Delay: tempo-synced loop with the
 *   same in-loop filters and feedback clamp as vocal-sends.ts.
 * - Loudness match: one static gain from the plain RMS of both paths, clamped to ±24 dB,
 *   the value the engine settles on after a reset. Master volume at its loudest (0 dB).
 */

import {
  type Biquad,
  processBands,
  processBiquad,
  stageCoefficients,
} from '../../audio/bands-core';
import { Compressor } from '../../audio/compressor-core';
import { dbToGain, gainToDb } from '../../audio/db';
import { rbjCoefficients, webAudioCoefficients } from '../../audio/eq-core';
import { BrickwallLimiter } from '../../audio/limiter-core';
import { matchGainDb } from '../../audio/loudness';
import {
  DEFAULT_DEESSER,
  deesserCompressorParams,
  deesserCrossovers,
  deesserDetectorExtraStages,
  sanitizeDeesser,
} from '../../audio/vocal-deesser-core';
import { saturate } from '../../audio/vocal-saturation-core';
import {
  DEFAULT_DELAY_NOTE,
  DEFAULT_DUCK,
  DEFAULT_REVERB_IR,
  SONG_B_BPM,
  clampFeedback,
  delaySecondsFor,
  duckCompressorParams,
  vocalReverbIr,
} from '../../audio/vocal-sends-core';
import { type Channels, peakOf } from '../compression/safety-render';
import {
  type ChainSettings,
  FIXED,
  biquadSettings,
  cleanupBands,
  deesserBand,
  toneBands,
} from './model';

type F64 = Float64Array;
const BLOCK = 128;
/** vocal-sends.ts defaults (the lesson does not change them). */
const DELAY_FEEDBACK = 0.35;
const LOOP_HP_HZ = 300;
const LOOP_LP_HZ = 5000;

export interface VcRenderInput {
  sampleRate: number;
  settings: ChainSettings;
  /** The dry lead vocal, stereo. */
  vocal: Channels;
  /** Song B's kick (backing), same length. Heard on both paths, never processed. */
  kick?: Channels;
}

export interface VcRenderResult {
  outputPeakDb: number;
  /** Peak reaching the limiter on B (after the match gain), dBFS. */
  preLimiterPeakDb: number;
  /** Same for A, dBFS. */
  bypassPreLimiterPeakDb: number;
  /** Deepest limiter gain reduction on either path, dB (<= 0). */
  limiterGrDb: number;
  matchGainDb: number;
}

const f64 = (chs: readonly ArrayLike<number>[]): F64[] =>
  chs.map((c) => Float64Array.from(c));
const f32 = (chs: readonly F64[]): Float32Array[] =>
  chs.map((c) => Float32Array.from(c));

function eqStage(chs: F64[], coefs: Biquad[]): F64[] {
  return chs.map((c) => coefs.reduce((y, k) => processBiquad(k, y), c));
}

function compress(
  sampleRate: number,
  main: F64[],
  params: ConstructorParameters<typeof Compressor>[0],
  key?: F64[],
): F64[] {
  const n = main[0].length;
  const comp = new Compressor({ ...params, sampleRate });
  const out = main.map(() => new Float32Array(n));
  comp.process(f32(main), key ? f32(key) : [], out, n);
  return f64(out);
}

function deesser(
  sampleRate: number,
  chs: F64[],
  s: ChainSettings['params']['deesser'],
): F64[] {
  const p = sanitizeDeesser(
    DEFAULT_DEESSER,
    { thresholdDb: s.thresholdDb, ...deesserBand(s.frequencyHz) },
    sampleRate,
  );
  const split = chs.map((c) =>
    processBands(deesserCrossovers(p), sampleRate, c),
  );
  const det = split.map(([, high]) =>
    deesserDetectorExtraStages(p).reduce(
      (y, st) => processBiquad(stageCoefficients(st, sampleRate), y),
      high,
    ),
  );
  if (s.listen) return det;
  const high = compress(
    sampleRate,
    split.map(([, h]) => h),
    { sampleRate, lookaheadMs: 0, ...deesserCompressorParams(p) },
    det,
  );
  return split.map(([low], c) => low.map((v, i) => v + high[c][i]));
}

/** Linear convolution by FFT (radix 2). */
export function fftConvolve(x: ArrayLike<number>, h: ArrayLike<number>): F64 {
  const outLen = x.length + h.length - 1;
  let n = 1;
  while (n < outLen) n *= 2;
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const br = new Float64Array(n);
  const bi = new Float64Array(n);
  ar.set(x);
  br.set(h);
  fft(ar, ai, false);
  fft(br, bi, false);
  for (let i = 0; i < n; i++) {
    const r = ar[i] * br[i] - ai[i] * bi[i];
    ai[i] = ar[i] * bi[i] + ai[i] * br[i];
    ar[i] = r;
  }
  fft(ar, ai, true);
  return ar.subarray(0, outLen);
}

function fft(re: F64, im: F64, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}

function tdf2(c: Biquad) {
  let s1 = 0;
  let s2 = 0;
  return (x: number) => {
    const y = c.b0 * x + s1;
    s1 = c.b1 * x - c.a1 * y + s2;
    s2 = c.b2 * x - c.a2 * y;
    return y;
  };
}

function sends(sampleRate: number, post: F64[], s: ChainSettings): F64[] {
  const n = post[0].length;
  const p = s.params.sends;
  // reverb: stereo IR, channel c of the input through channel c of the IR
  const ir = vocalReverbIr({ ...DEFAULT_REVERB_IR, sampleRate });
  const rg = dbToGain(p.reverbDb);
  const wetRev = post.map((c, ch) =>
    fftConvolve(
      c.map((v) => v * rg),
      ir[ch % 2],
    ).slice(0, n),
  );
  // delay: loopIn -> delay -> HP -> LP -> feedback -> loopIn; the LP output is the return
  const N = Math.round(
    delaySecondsFor(SONG_B_BPM, DEFAULT_DELAY_NOTE) * sampleRate,
  );
  const fb = clampFeedback(DELAY_FEEDBACK);
  const dg = dbToGain(p.delayDb);
  const bw = (type: 'highpass' | 'lowpass', frequency: number) =>
    rbjCoefficients(
      { type, frequency, q: Math.SQRT1_2, gainDb: 0 },
      sampleRate,
    );
  const wetDelay = post.map((c) => {
    const hp = tdf2(bw('highpass', LOOP_HP_HZ));
    const lp = tdf2(bw('lowpass', LOOP_LP_HZ));
    const loopIn = new Float64Array(n);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const d = i >= N ? loopIn[i - N] : 0;
      out[i] = lp(hp(d));
      loopIn[i] = c[i] * dg + fb * out[i];
    }
    return out;
  });
  const duck = {
    sampleRate,
    lookaheadMs: 0,
    ...duckCompressorParams({ ...DEFAULT_DUCK, enabled: p.duck }),
  };
  const rev = compress(sampleRate, wetRev, duck, post);
  const del = compress(sampleRate, wetDelay, duck, post);
  return rev.map((c, ch) => c.map((v, i) => v + del[ch][i]));
}

/** The processed vocal after the insert stages, in the settings' order. */
export function processInserts(
  sampleRate: number,
  s: ChainSettings,
  vocal: Channels,
): F64[] {
  let y = f64(vocal);
  const q = s.params;
  const coefs = (bands: Parameters<typeof biquadSettings>[0]) =>
    biquadSettings(bands).map((w) => webAudioCoefficients(w, sampleRate));
  for (const id of s.order) {
    if (s.bypass[id]) continue;
    if (id === 'cleanup') y = eqStage(y, coefs(cleanupBands(q.cleanup)));
    else if (id === 'tone') y = eqStage(y, coefs(toneBands(q.tone)));
    else if (id === 'compressor')
      y = compress(sampleRate, y, {
        sampleRate,
        ...FIXED.compressor,
        ...q.compressor,
        sidechain: false,
      });
    else if (id === 'deesser') y = deesser(sampleRate, y, q.deesser);
    else if (id === 'saturation')
      y = y.map((c) =>
        c.map((v) => saturate(q.saturation.curve, v, q.saturation.driveDb)),
      );
  }
  return y;
}

function rmsOf(chs: readonly F64[]): number {
  let s = 0;
  let k = 0;
  for (const c of chs)
    for (const v of c) {
      s += v * v;
      k++;
    }
  return Math.sqrt(s / Math.max(1, k));
}

function runLimiter(sampleRate: number, input: F64[]) {
  const n = input[0].length;
  const lim = new BrickwallLimiter({ sampleRate });
  const inp = f32(input);
  const out = inp.map(() => new Float32Array(n));
  let minGr = 0;
  for (let o = 0; o < n; o += BLOCK) {
    const len = Math.min(BLOCK, n - o);
    lim.process(
      inp.map((c) => c.subarray(o, o + len)),
      out.map((c) => c.subarray(o, o + len)),
      len,
    );
    if (lim.gainReductionDb < minGr) minGr = lim.gainReductionDb;
  }
  return { out, minGr };
}

export function renderVocalChain(input: VcRenderInput): VcRenderResult {
  const { sampleRate, settings } = input;
  const post = processInserts(sampleRate, settings, input.vocal);
  let b = post;
  if (!settings.bypass.sends) {
    const ret = sends(sampleRate, post, settings);
    b = post.map((c, ch) => c.map((v, i) => v + ret[ch][i]));
  }
  const kick = input.kick ? f64(input.kick) : null;
  const addKick = (chs: F64[]) =>
    kick
      ? chs.map((c, ch) => c.map((v, i) => v + kick[ch % kick.length][i]))
      : chs;
  b = addKick(b);
  const a = addKick(f64(input.vocal));
  let matchDb = 0;
  if (settings.matching) matchDb = matchGainDb(rmsOf(a), rmsOf(b)) ?? 0;
  if (matchDb !== 0) {
    const g = dbToGain(matchDb);
    b = b.map((c) => c.map((v) => v * g));
  }
  const rb = runLimiter(sampleRate, b);
  const ra = runLimiter(sampleRate, a);
  return {
    outputPeakDb: gainToDb(Math.max(peakOf(rb.out), peakOf(ra.out))),
    preLimiterPeakDb: gainToDb(peakOf(f32(b))),
    bypassPreLimiterPeakDb: gainToDb(peakOf(f32(a))),
    limiterGrDb: Math.min(rb.minGr, ra.minGr),
    matchGainDb: matchDb,
  };
}
