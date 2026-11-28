/**
 * Teaching compressor core. Pure and framework-free: it runs inside the AudioWorklet
 * (compressor.worklet.ts) and in unit tests (compressor-core.test.ts).
 *
 * Reference: D. Giannoulis, M. Massberg and J. D. Reiss, "Digital Dynamic Range
 * Compressor Design — A Tutorial and Analysis", J. Audio Eng. Soc. 60(6), 2012.
 *
 * Signal flow per sample (log-domain detection, smoothing after the gain computer):
 *
 *   detect  = sidechain input if enabled and connected, else main input
 *   xG      = 20·log10(max_ch |detect|)            peak mode (stereo-linked: max of channels)
 *           = 10·log10(max_ch ms_ch)               RMS mode, ms_ch = one-pole mean square
 *   yG      = gainComputerDb(xG, T, R, W)          static curve, eq. (4)
 *   xL      = xG − yG                              requested gain reduction, dB (>= 0)
 *   yL      = smooth branching peak detector(xL)   attack αA when rising, release αR when falling
 *   gain dB = makeup − yL
 *   out     = main delayed by the lookahead × 10^(gain/20)
 *
 * Detector: the paper's SMOOTH BRANCHING peak detector, eq. (16) (see README for a note on
 * the equation numbering), with α = exp(−1/(τ·fs)):
 *   yL[n] = αA·yL[n−1] + (1−αA)·xL[n]   if xL[n] > yL[n−1]
 *   yL[n] = αR·yL[n−1] + (1−αR)·xL[n]   otherwise
 * It was chosen over the smooth decoupled detector because its attack and release are
 * each a pure one-pole exponential: after τ_attack a step of gain reduction is covered by
 * exactly 1 − 1/e, and after τ_release it has decayed to 1/e. The knobs mean what they say,
 * which matters for teaching (the decoupled detector's release is shaped by both filters).
 *
 * Lookahead delays only the audio path; the detector sees the undelayed signal, so gain
 * reduction starts N samples before the audio it applies to arrives.
 */

import { dbToGain, gainToDb } from './db';

export const COMPRESSOR_PROCESSOR_NAME = 'fl-teaching-compressor';
/** Level reported for silence instead of -Infinity, dB. */
export const LEVEL_FLOOR_DB = -120;
/** Largest lookahead the delay line supports, ms. */
export const MAX_LOOKAHEAD_MS = 20;
/** Makeup gain dezipper time constant, ms (prevents clicks when the knob moves). */
const MAKEUP_SMOOTH_MS = 5;
const FLOOR_MS = 10 ** (LEVEL_FLOOR_DB / 10);

export type DetectionMode = 'peak' | 'rms';

export interface CompressorParams {
  /** Threshold T, dBFS. Default -24. */
  thresholdDb: number;
  /** Ratio R (>= 1). 1 = no compression; Infinity (or e.g. 1000) = limiting. Default 4. */
  ratio: number;
  /** Knee width W, dB (>= 0). 0 = hard knee. Default 6. */
  kneeDb: number;
  /** Attack time constant, ms (0 = instant). Default 10. */
  attackMs: number;
  /** Release time constant, ms (0 = instant). Default 100. */
  releaseMs: number;
  /** Makeup gain, dB. Default 0 (no auto-makeup). */
  makeupDb: number;
  /** Level detection. Default 'peak'. */
  detection: DetectionMode;
  /** RMS averaging time constant, ms (RMS mode only). Default 10. */
  rmsMs: number;
  /** Use the external sidechain (input 1) when it is connected. Default true. */
  sidechain: boolean;
}

export interface CompressorOptions extends Partial<CompressorParams> {
  sampleRate: number;
  /** Audio-path lookahead, ms, 0..MAX_LOOKAHEAD_MS. Fixed at construction. Default 0. */
  lookaheadMs?: number;
}

export interface CompressorMeter {
  /** Deepest gain reduction since the last read, dB (<= 0; 0 = none). Makeup not included. */
  gainReductionDb: number;
  /** Main-input sample peak since the last read, dBFS (floored at LEVEL_FLOOR_DB). */
  inputPeakDb: number;
  /** Output sample peak since the last read, dBFS (floored at LEVEL_FLOOR_DB). */
  outputPeakDb: number;
  /** Whether the external sidechain was driving detection in the last block. */
  sidechainActive: boolean;
}

export const DEFAULT_COMPRESSOR_PARAMS: Readonly<CompressorParams> = {
  thresholdDb: -24,
  ratio: 4,
  kneeDb: 6,
  attackMs: 10,
  releaseMs: 100,
  makeupDb: 0,
  detection: 'peak',
  rmsMs: 10,
  sidechain: true,
};

/**
 * Static gain computer, Giannoulis et al. (2012) eq. (4). All values in dB.
 *   yG = xG                                    2(xG−T) < −W
 *   yG = xG + (1/R − 1)(xG − T + W/2)² / (2W)  |2(xG−T)| <= W
 *   yG = T + (xG − T)/R                        2(xG−T) > W
 * W = 0 gives the hard knee (the middle branch is skipped to avoid 0/0).
 */
export function gainComputerDb(
  xG: number,
  thresholdDb: number,
  ratio: number,
  kneeDb: number,
): number {
  const d = 2 * (xG - thresholdDb);
  // ratio 1 makes every branch equal to xG; return it exactly (no float residue)
  if (d < -kneeDb || ratio === 1) return xG;
  if (kneeDb > 0 && Math.abs(d) <= kneeDb) {
    const t = xG - thresholdDb + kneeDb / 2;
    return xG + ((1 / ratio - 1) * t * t) / (2 * kneeDb);
  }
  return thresholdDb + (xG - thresholdDb) / ratio;
}

/** One-pole coefficient α = exp(−1/(τ·fs)), τ in ms. τ <= 0 (or NaN) gives 0: instant. */
export function timeCoef(timeMs: number, sampleRate: number): number {
  if (!(timeMs > 0)) return 0;
  return Math.exp(-1 / ((timeMs / 1000) * sampleRate));
}

/** One step of the smooth branching peak detector (see the header). */
export function smoothBranchingStep(
  prev: number,
  x: number,
  attackCoef: number,
  releaseCoef: number,
): number {
  const a = x > prev ? attackCoef : releaseCoef;
  return a * prev + (1 - a) * x;
}

/** One step of a one-pole mean-square integrator: ms[n] = α·ms[n−1] + (1−α)·x²[n]. */
export function meanSquareStep(prev: number, x2: number, coef: number): number {
  return coef * prev + (1 - coef) * x2;
}

/** Amplitude -> dBFS, floored at LEVEL_FLOOR_DB (silence and NaN never give -Infinity). */
export function levelDb(amplitude: number): number {
  return Math.max(LEVEL_FLOOR_DB, gainToDb(amplitude)); // gainToDb(<= 0 or NaN) = -Infinity
}

/** Lookahead in whole samples; shared by the worklet and the node factory (latency). */
export function lookaheadSamples(
  lookaheadMs: number,
  sampleRate: number,
): number {
  const ms = Number.isFinite(lookaheadMs)
    ? Math.min(MAX_LOOKAHEAD_MS, Math.max(0, lookaheadMs))
    : 0;
  return Math.round((ms * sampleRate) / 1000);
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && !Number.isNaN(v) ? v : fallback;
}

/** Returns a copy of `base` with valid fields of `patch` applied and everything clamped. */
export function sanitizeParams(
  base: CompressorParams,
  patch: Partial<CompressorParams>,
): CompressorParams {
  const p = { ...base };
  if (patch.thresholdDb !== undefined)
    p.thresholdDb = Math.min(
      0,
      Math.max(-100, finiteOr(patch.thresholdDb, p.thresholdDb)),
    );
  if (patch.ratio !== undefined)
    p.ratio = Math.max(1, finiteOr(patch.ratio, 1)); // Infinity allowed
  if (patch.kneeDb !== undefined)
    p.kneeDb = Math.min(48, Math.max(0, finiteOr(patch.kneeDb, 0)));
  if (patch.attackMs !== undefined)
    p.attackMs = Math.min(2000, Math.max(0, finiteOr(patch.attackMs, 0)));
  if (patch.releaseMs !== undefined)
    p.releaseMs = Math.min(10000, Math.max(0, finiteOr(patch.releaseMs, 0)));
  if (patch.makeupDb !== undefined) {
    const m = finiteOr(patch.makeupDb, p.makeupDb);
    p.makeupDb = Number.isFinite(m) ? Math.min(40, Math.max(-40, m)) : 0;
  }
  if (patch.detection === 'peak' || patch.detection === 'rms')
    p.detection = patch.detection;
  if (patch.rmsMs !== undefined)
    p.rmsMs = Math.min(2000, Math.max(0, finiteOr(patch.rmsMs, 0)));
  if (typeof patch.sidechain === 'boolean') p.sidechain = patch.sidechain;
  return p;
}

export class Compressor {
  readonly sampleRate: number;
  /** Audio-path delay in samples (the lookahead). */
  readonly latencySamples: number;
  /** Gain reduction applied to the most recent sample, dB (<= 0). Makeup not included. */
  gainReductionDb = 0;
  /** Detector level xG of the most recent sample, dBFS (peak or RMS). */
  detectorLevelDb = LEVEL_FLOOR_DB;
  /** Whether the external sidechain drove detection in the last processed block. */
  sidechainActive = false;

  private p: CompressorParams;
  private attackCoef = 0;
  private releaseCoef = 0;
  private rmsCoef = 0;
  private readonly makeupCoef: number;
  private makeupDb: number;
  private yL = 0;
  private ms: number[] = [];
  private delay: Float32Array[] = [];
  private delayPos = 0;
  // meter accumulators (reset by takeMeter)
  private mInPeak = 0;
  private mOutPeak = 0;
  private mMinGr = 0;

  constructor(options: CompressorOptions) {
    const { sampleRate } = options;
    if (!(sampleRate > 0))
      throw new Error('Compressor: sampleRate must be positive');
    this.sampleRate = sampleRate;
    this.latencySamples = lookaheadSamples(
      options.lookaheadMs ?? 0,
      sampleRate,
    );
    this.makeupCoef = timeCoef(MAKEUP_SMOOTH_MS, sampleRate);
    this.p = sanitizeParams({ ...DEFAULT_COMPRESSOR_PARAMS }, options);
    this.makeupDb = this.p.makeupDb; // start settled so static tests are exact
    this.updateCoefs();
  }

  /** Current (sanitised) parameters. */
  get params(): Readonly<CompressorParams> {
    return this.p;
  }

  setParams(patch: Partial<CompressorParams>): void {
    this.p = sanitizeParams(this.p, patch);
    this.updateCoefs();
  }

  private updateCoefs() {
    this.attackCoef = timeCoef(this.p.attackMs, this.sampleRate);
    this.releaseCoef = timeCoef(this.p.releaseMs, this.sampleRate);
    this.rmsCoef = timeCoef(this.p.rmsMs, this.sampleRate);
  }

  private ensureChannels(count: number) {
    while (this.delay.length < count)
      this.delay.push(new Float32Array(Math.max(1, this.latencySamples)));
  }

  /** Returns the meter values accumulated since the previous call and resets them. */
  takeMeter(): CompressorMeter {
    const m: CompressorMeter = {
      gainReductionDb: this.mMinGr,
      inputPeakDb: levelDb(this.mInPeak),
      outputPeakDb: levelDb(this.mOutPeak),
      sidechainActive: this.sidechainActive,
    };
    this.mInPeak = 0;
    this.mOutPeak = 0;
    this.mMinGr = 0;
    return m;
  }

  /**
   * Processes `frames` samples. `main` may have fewer channels than `outputs` (missing
   * channels are silence, e.g. a disconnected input). `sidechain` with zero channels
   * means "not connected". All output channels share one gain (stereo link).
   * `grOut`, if given, receives the per-sample gain reduction in dB (for tests/plots).
   */
  process(
    main: readonly Float32Array[],
    sidechain: readonly Float32Array[],
    outputs: Float32Array[],
    frames: number,
    grOut?: Float64Array,
  ): void {
    const chOut = outputs.length;
    this.ensureChannels(chOut);
    const useSc = this.p.sidechain && sidechain.length > 0;
    this.sidechainActive = useSc;
    const det = useSc ? sidechain : main;
    const detCh = useSc ? det.length : chOut;
    while (this.ms.length < detCh) this.ms.push(0);
    const { thresholdDb: T, ratio: R, kneeDb: W, makeupDb } = this.p;
    const rms = this.p.detection === 'rms';
    const L = this.latencySamples;

    for (let i = 0; i < frames; i++) {
      // 1. level detection (stereo-linked: max over channels)
      let xG: number;
      if (rms) {
        let maxMs = 0;
        for (let c = 0; c < detCh; c++) {
          const v = c < det.length ? det[c][i] : 0;
          const x = Number.isFinite(v) ? v : 0;
          const m = meanSquareStep(this.ms[c], x * x, this.rmsCoef);
          this.ms[c] = m;
          if (m > maxMs) maxMs = m;
        }
        xG = maxMs > FLOOR_MS ? 10 * Math.log10(maxMs) : LEVEL_FLOOR_DB;
      } else {
        let peak = 0;
        for (let c = 0; c < detCh; c++) {
          const a = c < det.length ? Math.abs(det[c][i]) : 0;
          if (a > peak && a !== Infinity) peak = a; // NaN fails a > peak
        }
        xG = levelDb(peak);
      }
      this.detectorLevelDb = xG;

      // 2. static curve, 3. log-domain smoothing of the gain reduction
      const xL = Math.max(0, xG - gainComputerDb(xG, T, R, W));
      this.yL = smoothBranchingStep(
        this.yL,
        xL,
        this.attackCoef,
        this.releaseCoef,
      );
      const gr = 0 - this.yL; // 0 - 0 is +0, so "no reduction" reads as exactly 0

      // 4. makeup (dezippered) and linear gain
      this.makeupDb = makeupDb + (this.makeupDb - makeupDb) * this.makeupCoef;
      const gainDb = gr + this.makeupDb;
      const g = gainDb === 0 ? 1 : dbToGain(gainDb);

      // 5. lookahead delay on the audio path only, then gain
      const pos = this.delayPos;
      for (let c = 0; c < chOut; c++) {
        const v = c < main.length ? main[c][i] : 0;
        const x = Number.isFinite(v) ? v : 0;
        const ax = Math.abs(x);
        if (ax > this.mInPeak) this.mInPeak = ax;
        let delayed = x;
        if (L > 0) {
          const line = this.delay[c];
          delayed = line[pos];
          line[pos] = x;
        }
        const y = delayed * g;
        const ay = Math.abs(y);
        if (ay > this.mOutPeak) this.mOutPeak = ay;
        outputs[c][i] = y;
      }
      if (L > 0) this.delayPos = pos + 1 === L ? 0 : pos + 1;

      this.gainReductionDb = gr;
      if (gr < this.mMinGr) this.mMinGr = gr;
      if (grOut) grOut[i] = gr;
    }
  }
}
