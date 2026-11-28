/**
 * Split-band de-esser maths. Pure: no Web Audio. `vocal-deesser.ts` builds the same
 * topology from native nodes and the compressor worklet; `processDeEsser` runs it
 * offline (float64 filters, the real `Compressor` core) for the tests.
 *
 * ```text
 *            +-> LP4(low) ----------------------------------------------+
 * input -----+                                                          +-> output
 *            +-> HP4(low) -+-> compressor main (gain applied here) -----+
 *                          +-> LP4(high) -> compressor sidechain (detector)
 * ```
 *
 * - **Split:** a 2-band Linkwitz-Riley crossover at the detection band's low edge,
 *   reused from bands-core. LP4 + HP4 is an allpass (|H| = 1), so with no gain reduction
 *   the recombined output is flat; that guarantee is inherited, not re-derived.
 * - **Detector:** the high band (HP4 at `bandLowHz`) through LP4 at `bandHighHz`, so the
 *   compressor only hears the sibilance band (default 5–9 kHz). A 300 Hz tone is about
 *   97 dB down at the detector; a 7 kHz tone is about 2 dB down.
 * - **Gain reduction** is computed by the teaching compressor (compressor-core: static
 *   curve, log-domain branching detector) from the detector, and applied to the whole
 *   high band only. Everything below `bandLowHz` is never touched.
 * - **No lookahead:** the compressor delays only the band it processes, so any lookahead
 *   would misalign the two bands and break the flat sum. The de-esser has 0 latency.
 */

import {
  type Complex,
  type Stage,
  bandResponse,
  maxCrossoverHz,
  processBands,
  processBiquad,
  stageCoefficients,
  BUTTERWORTH_Q,
} from './bands-core';
import {
  Compressor,
  type CompressorParams,
  type DetectionMode,
  gainComputerDb,
} from './compressor-core';

export interface DeEsserParams {
  /** Threshold for the detector band level, dBFS. Default −30. */
  thresholdDb: number;
  /** Default 4. */
  ratio: number;
  /** Default 3 dB. */
  kneeDb: number;
  /** Default 0.5 ms (sibilants are short). */
  attackMs: number;
  /** Default 60 ms. */
  releaseMs: number;
  /** Detection band low edge = split frequency, Hz. Default 5000. */
  bandLowHz: number;
  /** Detection band high edge, Hz. Default 9000. */
  bandHighHz: number;
  /** Default 'rms' (with a short 2 ms window, it tracks sibilants without sine ripple). */
  detection: DetectionMode;
  /** RMS window, ms. Default 2. */
  rmsMs: number;
}

export const DEFAULT_DEESSER: Readonly<DeEsserParams> = {
  thresholdDb: -30,
  ratio: 4,
  kneeDb: 3,
  attackMs: 0.5,
  releaseMs: 60,
  bandLowHz: 5000,
  bandHighHz: 9000,
  detection: 'rms',
  rmsMs: 2,
};

export const MIN_BAND_LOW_HZ = 2000;
export const MAX_BAND_HIGH_HZ = 16000;
/** The detection band is at least a third of an octave wide. */
export const MIN_BAND_RATIO = 2 ** (1 / 3);

/**
 * Clamps the detection band: low ≥ 2 kHz, high ≥ low·2^(1/3), high ≤ min(16 kHz, 0.45·fs).
 * If low is too high to fit, it is pulled down to leave room. NaN keeps the defaults.
 */
export function clampDeesserBand(
  lowHz: number,
  highHz: number,
  sampleRate: number,
): { lowHz: number; highHz: number } {
  const top = Math.min(MAX_BAND_HIGH_HZ, maxCrossoverHz(sampleRate));
  const lo = Number.isNaN(lowHz) ? DEFAULT_DEESSER.bandLowHz : lowHz;
  const hi = Number.isNaN(highHz) ? DEFAULT_DEESSER.bandHighHz : highHz;
  const low = Math.min(top / MIN_BAND_RATIO, Math.max(MIN_BAND_LOW_HZ, lo));
  const high = Math.min(top, Math.max(low * MIN_BAND_RATIO, hi));
  return { lowHz: low, highHz: high };
}

/** Copy of `base` with the valid fields of `patch` applied (band clamped, see above). */
export function sanitizeDeesser(
  base: DeEsserParams,
  patch: Partial<DeEsserParams>,
  sampleRate: number,
): DeEsserParams {
  const p = { ...base };
  const num = (v: unknown) => typeof v === 'number' && !Number.isNaN(v);
  if (num(patch.thresholdDb))
    p.thresholdDb = Math.min(0, Math.max(-100, patch.thresholdDb!));
  if (num(patch.ratio)) p.ratio = Math.max(1, patch.ratio!);
  if (num(patch.kneeDb)) p.kneeDb = Math.min(24, Math.max(0, patch.kneeDb!));
  if (num(patch.attackMs))
    p.attackMs = Math.min(100, Math.max(0, patch.attackMs!));
  if (num(patch.releaseMs))
    p.releaseMs = Math.min(1000, Math.max(0, patch.releaseMs!));
  if (num(patch.rmsMs)) p.rmsMs = Math.min(50, Math.max(0, patch.rmsMs!));
  if (patch.detection === 'peak' || patch.detection === 'rms')
    p.detection = patch.detection;
  const band = clampDeesserBand(
    num(patch.bandLowHz) ? patch.bandLowHz! : p.bandLowHz,
    num(patch.bandHighHz) ? patch.bandHighHz! : p.bandHighHz,
    sampleRate,
  );
  p.bandLowHz = band.lowHz;
  p.bandHighHz = band.highHz;
  return p;
}

/** The split: one LR4 crossover at the detection band's low edge (2 bands). */
export function deesserCrossovers(p: DeEsserParams): number[] {
  return [p.bandLowHz];
}

/** The stages the node adds after the splitter's high band: LP4 at the high edge. */
export function deesserDetectorExtraStages(p: DeEsserParams): Stage[] {
  const lp: Stage = {
    type: 'lowpass',
    frequency: p.bandHighHz,
    q: BUTTERWORTH_Q,
    crossover: 1,
  };
  return [lp, { ...lp }];
}

/** Full detector path from the input: HP4 at the low edge, then LP4 at the high edge. */
export function deesserDetectorStages(p: DeEsserParams): Stage[] {
  const hp: Stage = {
    type: 'highpass',
    frequency: p.bandLowHz,
    q: BUTTERWORTH_Q,
    crossover: 0,
  };
  return [hp, { ...hp }, ...deesserDetectorExtraStages(p)];
}

/** Complex response of the detector (sidechain) filter at f. */
export function detectorResponse(
  p: DeEsserParams,
  f: number,
  sampleRate: number,
): Complex {
  return bandResponse(deesserDetectorStages(p), f, sampleRate);
}

/** Compressor settings for the de-esser's gain stage (no makeup, keyed from the detector). */
export function deesserCompressorParams(
  p: DeEsserParams,
): Partial<CompressorParams> {
  return {
    thresholdDb: p.thresholdDb,
    ratio: p.ratio,
    kneeDb: p.kneeDb,
    attackMs: p.attackMs,
    releaseMs: p.releaseMs,
    detection: p.detection,
    rmsMs: p.rmsMs,
    makeupDb: 0,
    sidechain: true,
  };
}

/**
 * Steady-state gain reduction (dB, ≤ 0) for a sine of `amplitude` (peak, linear) at
 * `freq`: the detector sees amplitude·|H_det(f)|; RMS detection reads it 3.01 dB lower
 * (a sine's RMS); the static curve gives the reduction. This is the band detection in
 * one formula: frequencies outside the band fall below threshold and get 0.
 */
export function predictedGainReductionDb(
  p: DeEsserParams,
  freq: number,
  amplitude: number,
  sampleRate: number,
): number {
  const h = detectorResponse(p, freq, sampleRate);
  const a = amplitude * Math.hypot(h.re, h.im);
  if (!(a > 0)) return 0;
  const xG =
    20 * Math.log10(a) + (p.detection === 'rms' ? 10 * Math.log10(0.5) : 0);
  const gr = gainComputerDb(xG, p.thresholdDb, p.ratio, p.kneeDb) - xG;
  return gr < 0 ? gr : 0;
}

export interface DeEsserResult {
  /** low + gain-reduced high. */
  output: Float64Array;
  /** Per-sample gain reduction applied to the high band, dB (≤ 0). */
  grDb: Float64Array;
  /** What the compressor's sidechain heard. */
  detector: Float64Array;
  low: Float64Array;
  high: Float64Array;
}

/** Runs the de-esser offline on a mono buffer (same topology as the node graph). */
export function processDeEsser(
  input: ArrayLike<number>,
  sampleRate: number,
  params: DeEsserParams,
): DeEsserResult {
  const p = sanitizeDeesser(DEFAULT_DEESSER, params, sampleRate);
  const [low, high] = processBands(deesserCrossovers(p), sampleRate, input);
  let det: Float64Array = high;
  for (const st of deesserDetectorExtraStages(p))
    det = processBiquad(stageCoefficients(st, sampleRate), det);
  const n = input.length;
  const comp = new Compressor({
    sampleRate,
    lookaheadMs: 0,
    ...deesserCompressorParams(p),
  });
  const out32 = new Float32Array(n);
  const grDb = new Float64Array(n);
  comp.process(
    [Float32Array.from(high)],
    [Float32Array.from(det)],
    [out32],
    n,
    grDb,
  );
  const output = new Float64Array(n);
  for (let i = 0; i < n; i++) output[i] = low[i] + out32[i];
  return { output, grDb, detector: det, low, high };
}
