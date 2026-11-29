/**
 * Comb filter for metallic and "phasey" bass tones. Pure maths, shared by bass.worklet.ts
 * (processor `fl-bass-comb`) and the offline safety render.
 *
 *   feed-forward:  y = (x + g·LP(x delayed by D)) / (1 + |g|)
 *   feedback:      w = (1 − |g|)·x + g·LP(w delayed by D),  y = w
 *   out = gain · ((1 − mix)·x + mix·y)
 *
 * - Delay set by frequency: D = fs / f0 samples (fractional, read with linear interpolation), so
 *   the peaks sit at k·f0 (g > 0) and the notches halfway between, or the other way round for
 *   g < 0. Clamped to 2 ≤ D ≤ fs / 20 Hz.
 * - Feedback is clamped to |g| ≤ MAX_COMB_FEEDBACK = 0.95 < 1, so the loop always decays.
 * - Damping is a one-pole low-pass in the delayed path, LP(z) = (1 − d) / (1 − d·z⁻¹): unity at
 *   DC, so the upper peaks get darker and decay faster, as in a real string or tube.
 * - Normalised: the input scale (1 − |g|), or 1/(1 + |g|) feed-forward, keeps the gain at or
 *   below 1 everywhere (|LP| ≤ 1 and |interpolated delay| ≤ 1), so the comb never boosts. For
 *   g > 0 the peak at DC is exactly 1 (LP and the delay are unity there). For g < 0 the peaks sit
 *   at (k + ½)·f0, where damping and the interpolation are below unity, so the peak is below 1
 *   (much lower for a high f0 with heavy damping). A feedback comb at 0.95 would otherwise peak at
 *   +26 dB.
 * - The delay length is smoothed (10 ms), so sweeping the frequency glides instead of clicking.
 */

import { Smoother, num } from './bass-util';
import { dbToGain } from './db';

export type CombMode = 'feedforward' | 'feedback';
export const COMB_MODES: readonly CombMode[] = ['feedforward', 'feedback'];

export const MAX_COMB_FEEDBACK = 0.95;
export const MIN_COMB_HZ = 20;
export const MAX_COMB_HZ = 20000;
export const MAX_COMB_DAMPING = 0.95;

export interface CombParams {
  mode: CombMode;
  /** Comb fundamental f0, Hz: the delay is fs / f0. */
  frequencyHz: number;
  /** −0.95..0.95 (clamped). Negative swaps peaks and notches. */
  feedback: number;
  /** Low-pass in the delayed path, 0 (bright) .. 0.95 (dark). */
  damping: number;
  /** Wet/dry, 0..1. */
  mix: number;
  /** Output gain, dB (−24..+12). */
  outputDb: number;
}

export const DEFAULT_COMB_PARAMS: Readonly<CombParams> = Object.freeze({
  mode: 'feedback',
  frequencyHz: 220,
  feedback: 0.7,
  damping: 0.2,
  mix: 1,
  outputDb: 0,
});

export function clampCombFeedback(g: number): number {
  if (Number.isNaN(g)) return 0;
  return Math.min(MAX_COMB_FEEDBACK, Math.max(-MAX_COMB_FEEDBACK, g));
}

export function sanitizeCombParams(p: Partial<CombParams>): CombParams {
  const d = DEFAULT_COMB_PARAMS;
  return {
    mode: COMB_MODES.includes(p.mode as CombMode)
      ? (p.mode as CombMode)
      : d.mode,
    frequencyHz: num(p.frequencyHz, MIN_COMB_HZ, MAX_COMB_HZ, d.frequencyHz),
    feedback: clampCombFeedback(num(p.feedback, -1, 1, d.feedback)),
    damping: num(p.damping, 0, MAX_COMB_DAMPING, d.damping),
    mix: num(p.mix, 0, 1, d.mix),
    outputDb: num(p.outputDb, -24, 12, d.outputDb),
  };
}

/** Delay in samples for a comb fundamental: fs / f0, clamped to 2 .. fs / MIN_COMB_HZ. */
export function delaySamplesFor(
  frequencyHz: number,
  sampleRate: number,
): number {
  const d = sampleRate / frequencyHz;
  const max = sampleRate / MIN_COMB_HZ;
  if (!(d >= 2)) return 2;
  return d > max ? max : d;
}

/** |H(f)| of the whole stage (comb, mix and output gain), for plots and tests. */
export function combMagnitude(
  p: CombParams,
  f: number,
  sampleRate: number,
): number {
  const g = clampCombFeedback(p.feedback);
  const D = delaySamplesFor(p.frequencyHz, sampleRate);
  const di = Math.floor(D);
  const a = D - di;
  const w = (2 * Math.PI * f) / sampleRate;
  // interpolated delay Z = (1 − a)·e^(−jω·di) + a·e^(−jω(di + 1))
  const zr = (1 - a) * Math.cos(w * di) + a * Math.cos(w * (di + 1));
  const zi = -(1 - a) * Math.sin(w * di) - a * Math.sin(w * (di + 1));
  // damping LP = (1 − d) / (1 − d·e^(−jω))
  const d = p.damping;
  const lr0 = 1 - d * Math.cos(w);
  const li0 = d * Math.sin(w);
  const lden = lr0 * lr0 + li0 * li0;
  const lr = ((1 - d) * lr0) / lden;
  const li = (-(1 - d) * li0) / lden;
  // G = g·LP·Z
  const gr = g * (lr * zr - li * zi);
  const gi = g * (lr * zi + li * zr);
  let hr: number;
  let hi: number;
  if (p.mode === 'feedforward') {
    const s = 1 / (1 + Math.abs(g));
    hr = (1 + gr) * s;
    hi = gi * s;
  } else {
    // (1 − |g|) / (1 − G)
    const dr = 1 - gr;
    const den = dr * dr + gi * gi;
    const k = 1 - Math.abs(g);
    hr = (k * dr) / den;
    hi = (k * gi) / den;
  }
  const mr = 1 - p.mix + p.mix * hr;
  const mi = p.mix * hi;
  return dbToGain(p.outputDb) * Math.hypot(mr, mi);
}

interface CombChannel {
  buf: Float64Array;
  pos: number;
  lp: number;
}

export interface CombFilterOptions {
  sampleRate: number;
  params?: Partial<CombParams>;
}

export class CombFilter {
  readonly sampleRate: number;
  readonly latencySamples = 0;
  private p: CombParams;
  private readonly size: number;
  private readonly channels: CombChannel[] = [];
  private readonly sDelay: Smoother;
  private readonly sFeedback: Smoother;
  private readonly sMix: Smoother;
  private readonly sOut: Smoother;

  constructor(o: CombFilterOptions) {
    this.sampleRate = o.sampleRate;
    this.p = sanitizeCombParams({ ...DEFAULT_COMB_PARAMS, ...o.params });
    let size = 1;
    while (size < o.sampleRate / MIN_COMB_HZ + 4) size *= 2;
    this.size = size;
    const fs = o.sampleRate;
    this.sDelay = new Smoother(delaySamplesFor(this.p.frequencyHz, fs), fs);
    this.sFeedback = new Smoother(this.p.feedback, fs);
    this.sMix = new Smoother(this.p.mix, fs);
    this.sOut = new Smoother(dbToGain(this.p.outputDb), fs);
  }

  get params(): Readonly<CombParams> {
    return this.p;
  }

  setParams(patch: Partial<CombParams>): void {
    this.p = sanitizeCombParams({ ...this.p, ...patch });
    this.sDelay.set(delaySamplesFor(this.p.frequencyHz, this.sampleRate));
    this.sFeedback.set(this.p.feedback);
    this.sMix.set(this.p.mix);
    this.sOut.set(dbToGain(this.p.outputDb));
  }

  private channel(c: number): CombChannel {
    while (this.channels.length <= c)
      this.channels.push({ buf: new Float64Array(this.size), pos: 0, lp: 0 });
    return this.channels[c];
  }

  /** Processes `n` samples. Missing input channels count as silence. */
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    n: number,
  ): void {
    const channels = output.length;
    for (let c = 0; c < channels; c++) this.channel(c);
    const mask = this.size - 1;
    const ff = this.p.mode === 'feedforward';
    const damp = this.p.damping;
    for (let i = 0; i < n; i++) {
      const D = this.sDelay.next();
      const g = this.sFeedback.next();
      const mix = this.sMix.next();
      const og = this.sOut.next();
      const di = Math.floor(D);
      const a = D - di;
      const ag = Math.abs(g);
      for (let c = 0; c < channels; c++) {
        const ch = this.channels[c];
        const inp = input[c] ?? input[0];
        const raw = inp ? inp[i] : 0;
        const x = Number.isFinite(raw) ? raw : 0;
        const r0 = ch.buf[(ch.pos - di) & mask];
        const r1 = ch.buf[(ch.pos - di - 1) & mask];
        const delayed = (1 - a) * r0 + a * r1;
        ch.lp = (1 - damp) * delayed + damp * ch.lp;
        let wet: number;
        if (ff) {
          wet = (x + g * ch.lp) / (1 + ag);
          ch.buf[ch.pos] = x;
        } else {
          wet = (1 - ag) * x + g * ch.lp;
          ch.buf[ch.pos] = wet;
        }
        ch.pos = (ch.pos + 1) & mask;
        output[c][i] = og * ((1 - mix) * x + mix * wet);
      }
    }
  }
}
