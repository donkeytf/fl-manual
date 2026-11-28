/**
 * Lookahead brickwall limiter core. Pure and framework-free: it runs inside the
 * AudioWorklet (limiter.worklet.ts) and in unit tests (limiter-core.test.ts).
 *
 * Algorithm (stereo-linked, per sample):
 * 1. required gain  g_req[n] = min(1, ceiling / max_ch |x_ch[n]|)
 * 2. lookahead hold h[n]     = min(g_req[n-L .. n])           (monotonic deque, O(1))
 * 3. release        r[n]     = h[n] if h[n] < r[n-1], else exponential rise towards h[n]
 * 4. attack ramp    g[n]     = mean(r[n-L .. n])               (running sum)
 * 5. output         y[n]     = x[n-L] * g[n], then hard-clamped to +/- ceiling
 *
 * Why the ceiling holds: every r[k] in the averaging window k = n-L..n satisfies
 * r[k] <= h[k] <= g_req[n-L], so g[n] <= g_req[n-L] and |y[n]| <= ceiling. The final
 * clamp is only a backstop for floating-point rounding (see `maxPreClampPeak`), and it
 * makes the guarantee unconditional. Latency is L samples (the lookahead).
 *
 * Ceiling is on SAMPLE peaks. True (inter-sample) peaks are not measured; they can sit
 * slightly above the sample peak after D/A reconstruction.
 */

import { dbToGain, gainToDb } from './db';

export interface LimiterOptions {
  sampleRate: number;
  /** Ceiling in dBFS. Default -1. Values above -1 are lowered to -1 (safety ceiling). */
  ceilingDb?: number;
  /** Lookahead (= attack ramp = latency), ms. Default 5. */
  lookaheadMs?: number;
  /** Release time constant, ms. Default 100. */
  releaseMs?: number;
}

export const SAFETY_CEILING_DB = -1;

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** Largest float32 value <= x (x > 0). Makes the ceiling exact after Float32Array storage. */
export function float32AtMost(x: number): number {
  f32[0] = x;
  if (f32[0] > x) u32[0] -= 1;
  return f32[0];
}

export class BrickwallLimiter {
  /** Linear ceiling, exactly representable in float32. */
  readonly ceiling: number;
  /** Lookahead in samples; output is delayed by this much. */
  readonly latencySamples: number;
  /** Gain applied to the most recent output sample, dB (0 = no reduction). */
  gainReductionDb = 0;
  /**
   * Largest |y| seen before the final safety clamp. Should stay at the ceiling
   * (within float rounding); a larger value means the clamp, not the lookahead, acted.
   */
  maxPreClampPeak = 0;

  private readonly window: number; // L + 1
  private readonly releaseCoef: number;
  private delay: Float64Array[] = [];
  private delayPos = 0;
  // monotonic deque for the sliding minimum of g_req (values ascending from head)
  private readonly dqVal: Float64Array;
  private readonly dqIdx: Float64Array;
  private dqHead = 0;
  private dqLen = 0;
  // running mean of r
  private readonly rBuf: Float64Array;
  private rPos = 0;
  private rSum: number;
  private r = 1;
  private n = 0;

  constructor(options: LimiterOptions) {
    const { sampleRate } = options;
    if (!(sampleRate > 0))
      throw new Error('BrickwallLimiter: sampleRate must be positive');
    const ceilingDb = Math.min(
      options.ceilingDb ?? SAFETY_CEILING_DB,
      SAFETY_CEILING_DB,
    );
    this.ceiling = float32AtMost(dbToGain(ceilingDb));
    const lookaheadMs = options.lookaheadMs ?? 5;
    const releaseMs = options.releaseMs ?? 100;
    this.latencySamples = Math.max(
      1,
      Math.round((lookaheadMs * sampleRate) / 1000),
    );
    this.window = this.latencySamples + 1;
    this.releaseCoef = Math.exp(-1000 / (Math.max(1, releaseMs) * sampleRate));
    this.dqVal = new Float64Array(this.window + 1);
    this.dqIdx = new Float64Array(this.window + 1);
    this.rBuf = new Float64Array(this.window).fill(1);
    this.rSum = this.window;
  }

  private ensureChannels(count: number) {
    while (this.delay.length < count)
      this.delay.push(new Float64Array(this.latencySamples));
  }

  /**
   * Processes `frames` samples. `inputs` may have fewer channels than `outputs`
   * (missing channels are treated as silence, e.g. a disconnected input).
   * All output channels share one gain (stereo link).
   */
  process(
    inputs: readonly Float32Array[],
    outputs: Float32Array[],
    frames: number,
  ): void {
    const chOut = outputs.length;
    this.ensureChannels(chOut);
    const ceil = this.ceiling;
    const W = this.window;
    const L = this.latencySamples;
    const cap = this.dqVal.length;
    let g = 1;

    for (let i = 0; i < frames; i++) {
      // 1. stereo-linked peak of the incoming sample
      let peak = 0;
      for (let c = 0; c < chOut; c++) {
        const v = c < inputs.length ? inputs[c][i] : 0;
        const a = Math.abs(v);
        if (a > peak && a !== Infinity) peak = a; // NaN fails a > peak
      }
      const greq = peak > ceil ? ceil / peak : 1;

      // 2. sliding minimum over the last W required gains
      const n = this.n;
      while (this.dqLen > 0) {
        const back = (this.dqHead + this.dqLen - 1) % cap;
        if (this.dqVal[back] >= greq) this.dqLen--;
        else break;
      }
      const tail = (this.dqHead + this.dqLen) % cap;
      this.dqVal[tail] = greq;
      this.dqIdx[tail] = n;
      this.dqLen++;
      if (this.dqIdx[this.dqHead] <= n - W) {
        this.dqHead = (this.dqHead + 1) % cap;
        this.dqLen--;
      }
      const h = this.dqVal[this.dqHead];

      // 3. release (instant down, exponential up; never above h)
      this.r = h < this.r ? h : h + (this.r - h) * this.releaseCoef;

      // 4. attack ramp: running mean of r over W samples
      this.rSum += this.r - this.rBuf[this.rPos];
      this.rBuf[this.rPos] = this.r;
      this.rPos = this.rPos + 1 === W ? 0 : this.rPos + 1;
      if ((n & 0xffff) === 0xffff) {
        // re-sum occasionally so floating-point drift cannot accumulate
        let s = 0;
        for (let k = 0; k < W; k++) s += this.rBuf[k];
        this.rSum = s;
      }
      g = Math.min(1, this.rSum / W);

      // 5. delayed output, gain, safety clamp
      const pos = this.delayPos;
      for (let c = 0; c < chOut; c++) {
        const line = this.delay[c];
        const delayed = line[pos];
        const v = c < inputs.length ? inputs[c][i] : 0;
        line[pos] = Number.isFinite(v) ? v : 0;
        let y = delayed * g;
        const a = Math.abs(y);
        if (a > this.maxPreClampPeak) this.maxPreClampPeak = a;
        if (y > ceil) y = ceil;
        else if (y < -ceil) y = -ceil;
        outputs[c][i] = y;
      }
      this.delayPos = pos + 1 === L ? 0 : pos + 1;
      this.n = n + 1;
    }
    if (frames > 0) this.gainReductionDb = gainToDb(g);
  }
}

/** Registered name of the limiter AudioWorkletProcessor (shared by worklet and engine). */
export const LIMITER_PROCESSOR_NAME = 'fl-safety-limiter';
