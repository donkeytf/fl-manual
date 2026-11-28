/**
 * Convolution maths for the handbook's convolution lesson (concepts/convolution).
 *
 * Pure functions only: no Web Audio, no DOM. The lesson demos build synthetic impulse responses (IRs)
 * with these generators, so no external IR files are needed, and the same functions are unit-tested.
 *
 * Conventions: IRs and signals are `Float32Array`s of samples; sample 0 is the first sample in time.
 * Generated IRs are NOT normalised; call `normalizeEnergy` or `normalizePeak` on them.
 */

/** Direct convolution costs N*M multiply-adds; beyond this it stops being a teaching tool. */
const DIRECT_LIMIT = 40_000_000;

/**
 * Direct-form convolution: y[n] = sum_k x[k] * h[n - k]. Output length is N + M - 1.
 *
 * "Every input sample triggers a copy of h, scaled by that sample and delayed to that sample's position;
 * y is the sum of all copies." That is exactly the loop below. Accumulates in double precision.
 * Throws for sizes beyond a few thousand samples each (use FFT convolution in real code).
 */
export function convolveDirect(
  x: ArrayLike<number>,
  h: ArrayLike<number>,
): Float32Array {
  const n = x.length;
  const m = h.length;
  if (n === 0 || m === 0) return new Float32Array(0);
  if (n * m > DIRECT_LIMIT)
    throw new RangeError(
      `convolveDirect is a teaching tool for small sizes (got ${n} x ${m}); real convolvers use FFTs`,
    );
  const acc = new Float64Array(n + m - 1);
  for (let k = 0; k < n; k++) {
    const xk = x[k];
    if (xk === 0) continue;
    for (let j = 0; j < m; j++) acc[k + j] += xk * h[j];
  }
  return Float32Array.from(acc);
}

/** The identity IR: a single sample of 1. Convolving with it returns the input unchanged. */
export function impulseIr(): Float32Array {
  return Float32Array.of(1);
}

/** An impulse `delaySamples` late: convolving with it delays the signal and scales it by `gain`. */
export function delayedImpulseIr(delaySamples: number, gain = 1): Float32Array {
  if (!Number.isInteger(delaySamples) || delaySamples < 0)
    throw new RangeError('delaySamples must be a non-negative integer');
  const h = new Float32Array(delaySamples + 1);
  h[delaySamples] = gain;
  return h;
}

export interface EchoOptions {
  delaySamples: number;
  /** Number of repeats after the direct sound (0 = identity). */
  repeats: number;
  /** Gain of each repeat relative to the one before it (0..1 decays). */
  feedback: number;
}

/** Direct sound plus `repeats` echoes, each `delaySamples` after the last and `feedback` times quieter. */
export function echoIr(opts: EchoOptions): Float32Array {
  const { delaySamples, repeats, feedback } = opts;
  if (!Number.isInteger(delaySamples) || delaySamples < 1)
    throw new RangeError('delaySamples must be a positive integer');
  if (!Number.isInteger(repeats) || repeats < 0)
    throw new RangeError('repeats must be a non-negative integer');
  const h = new Float32Array(delaySamples * repeats + 1);
  let g = 1;
  for (let r = 0; r <= repeats; r++) {
    h[r * delaySamples] = g;
    g *= feedback;
  }
  return h;
}

/** Small seeded PRNG (mulberry32) so generated IRs are the same every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal noise from a uniform generator (Box-Muller). */
function gaussian(rand: () => number): () => number {
  return () => {
    const u = Math.max(rand(), 1e-12);
    const v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
}

export interface Rt60TailOptions {
  sampleRate: number;
  /** Time for the tail to fall by 60 dB, in seconds. */
  rt60Seconds: number;
  /** Silence before the tail starts, in seconds. Default 0. */
  preDelaySeconds?: number;
  /** Total IR length in seconds. Default: pre-delay + RT60 (the tail ends where it is 60 dB down). */
  lengthSeconds?: number;
  /** 0..0.99: one-pole low-pass on the noise, a darker tail the higher it is. Default 0 (white). */
  damping?: number;
  seed?: number;
}

/**
 * A reverb tail: Gaussian noise under an exponential envelope. After the pre-delay the amplitude
 * envelope is 10^(-3 t / RT60), which is -60 dB at t = RT60. Amplitude at the start of the tail is 1
 * (noise standard deviation 1) before the optional damping filter.
 */
export function rt60TailIr(opts: Rt60TailOptions): Float32Array {
  const { sampleRate, rt60Seconds } = opts;
  if (!(rt60Seconds > 0)) throw new RangeError('rt60Seconds must be positive');
  const pre = Math.round((opts.preDelaySeconds ?? 0) * sampleRate);
  const length = Math.round(
    (opts.lengthSeconds ?? (opts.preDelaySeconds ?? 0) + rt60Seconds) *
      sampleRate,
  );
  const damping = Math.min(0.99, Math.max(0, opts.damping ?? 0));
  const noise = gaussian(mulberry32(opts.seed ?? 1));
  const h = new Float32Array(Math.max(0, length));
  let lp = 0;
  const perSample = -3 / (rt60Seconds * sampleRate); // log10 of envelope per sample
  for (let i = pre; i < h.length; i++) {
    lp = (1 - damping) * noise() + damping * lp;
    h[i] = lp * 10 ** (perSample * (i - pre));
  }
  return h;
}

/**
 * Teaching pattern for a small room's early reflections: (time in ms, gain). Made up for the lesson,
 * not measured from any real room. Alternating signs, falling level, irregular spacing.
 */
const EARLY_REFLECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [5.3, -0.62],
  [8.9, 0.55],
  [13.7, -0.48],
  [19.1, 0.42],
  [24.6, -0.36],
  [31.3, 0.31],
  [38.9, -0.26],
  [47.7, 0.21],
  [57.2, -0.17],
  [68.4, 0.13],
];

export interface EarlyReflectionsOptions {
  sampleRate: number;
  /** Delay before the direct sound, in seconds. Default 0. */
  preDelaySeconds?: number;
  /** Stretches the reflection times: 1 = the base pattern (last reflection at 68.4 ms). Default 1. */
  roomSize?: number;
}

/** The direct sound followed by a fixed pattern of discrete early reflections. */
export function earlyReflectionsIr(
  opts: EarlyReflectionsOptions,
): Float32Array {
  const { sampleRate } = opts;
  const room = Math.max(0.05, opts.roomSize ?? 1);
  const pre = Math.round((opts.preDelaySeconds ?? 0) * sampleRate);
  const at = (ms: number) =>
    pre + Math.round(((ms * room) / 1000) * sampleRate);
  const last = EARLY_REFLECTIONS[EARLY_REFLECTIONS.length - 1][0];
  const h = new Float32Array(at(last) + 1);
  for (const [ms, g] of EARLY_REFLECTIONS) h[at(ms)] += g;
  return h;
}

/**
 * Shortens an IR to `lengthSamples` with a raised-cosine fade over its last `fadeSamples`, so the cut does
 * not click. Returns a copy; an IR already shorter than `lengthSamples` is copied unchanged.
 */
export function truncateIr(
  ir: ArrayLike<number>,
  lengthSamples: number,
  fadeSamples = 0,
): Float32Array {
  const len = Math.max(1, Math.min(ir.length, Math.floor(lengthSamples)));
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = ir[i];
  if (len < ir.length) {
    const fade = Math.min(len, Math.max(0, Math.floor(fadeSamples)));
    for (let i = 0; i < fade; i++) {
      const g = 0.5 * (1 + Math.cos((Math.PI * (i + 1)) / (fade + 1)));
      out[len - fade + i] *= g;
    }
  }
  return out;
}

/** Sample-by-sample sum of IRs, padded with zeros to the longest. */
export function sumIrs(...irs: ArrayLike<number>[]): Float32Array {
  const out = new Float32Array(irs.reduce((m, a) => Math.max(m, a.length), 0));
  for (const a of irs) for (let i = 0; i < a.length; i++) out[i] += a[i];
  return out;
}

/** The IR played backwards (a "reverse reverb": the tail swells into the hit). */
export function reverseIr(ir: ArrayLike<number>): Float32Array {
  const out = new Float32Array(ir.length);
  for (let i = 0; i < ir.length; i++) out[i] = ir[ir.length - 1 - i];
  return out;
}

export function irPeak(ir: ArrayLike<number>): number {
  let p = 0;
  for (let i = 0; i < ir.length; i++) p = Math.max(p, Math.abs(ir[i]));
  return p;
}

/** Sum of squares. */
export function irEnergy(ir: ArrayLike<number>): number {
  let e = 0;
  for (let i = 0; i < ir.length; i++) e += ir[i] * ir[i];
  return e;
}

export function irDurationSeconds(
  ir: ArrayLike<number>,
  sampleRate: number,
): number {
  return ir.length / sampleRate;
}

function scaled(ir: ArrayLike<number>, k: number): Float32Array {
  const out = new Float32Array(ir.length);
  for (let i = 0; i < ir.length; i++) out[i] = ir[i] * k;
  return out;
}

/**
 * Scales the IR so its largest sample is `targetPeak` (never above it, even after float32 rounding).
 * A silent IR is returned unchanged. Returns a copy.
 */
export function normalizePeak(
  ir: ArrayLike<number>,
  targetPeak = 1,
): Float32Array {
  if (!(targetPeak > 0)) throw new RangeError('targetPeak must be positive');
  const p = irPeak(ir);
  if (p === 0) return scaled(ir, 1);
  // The extra factor absorbs float32 rounding so the result cannot land above the target.
  return scaled(ir, (targetPeak / p) * (1 - 2 ** -23));
}

/**
 * Scales the IR to the given energy (sum of squares). With energy 1, noise-like input comes out at about
 * the same level it went in, whatever the IR length. Returns a copy.
 */
export function normalizeEnergy(
  ir: ArrayLike<number>,
  targetEnergy = 1,
): Float32Array {
  if (!(targetEnergy > 0))
    throw new RangeError('targetEnergy must be positive');
  const e = irEnergy(ir);
  if (e === 0) return scaled(ir, 1);
  return scaled(ir, Math.sqrt(targetEnergy / e));
}

/**
 * Wet/dry mix: `dry * (1 - mix) + wet * mix`, `mix` clamped to 0..1. The output is as long as the longer
 * input (the wet signal is longer: N + M - 1). The demo does the same with two gain nodes.
 */
export function mixWetDry(
  dry: ArrayLike<number>,
  wet: ArrayLike<number>,
  mix: number,
): Float32Array {
  const m = Math.min(1, Math.max(0, mix));
  const out = new Float32Array(Math.max(dry.length, wet.length));
  for (let i = 0; i < out.length; i++)
    out[i] =
      (i < dry.length ? dry[i] : 0) * (1 - m) +
      (i < wet.length ? wet[i] : 0) * m;
  return out;
}

/**
 * Estimates RT60 from an IR with Schroeder backward integration: the energy decay curve is fitted
 * between -5 dB and -35 dB and extrapolated to -60 dB. Returns NaN if the IR never decays that far.
 */
export function estimateRt60(
  ir: ArrayLike<number>,
  sampleRate: number,
): number {
  const n = ir.length;
  if (n === 0) return NaN;
  const edc = new Float64Array(n);
  let acc = 0;
  for (let i = n - 1; i >= 0; i--) {
    acc += ir[i] * ir[i];
    edc[i] = acc;
  }
  if (!(edc[0] > 0)) return NaN;
  const db = (i: number) => 10 * Math.log10(edc[i] / edc[0]);
  let a = -1;
  let b = -1;
  for (let i = 0; i < n; i++) {
    const v = db(i);
    if (a < 0 && v <= -5) a = i;
    if (v <= -35) {
      b = i;
      break;
    }
  }
  if (a < 0 || b <= a) return NaN;
  // Least-squares line through (t, dB) for a..b.
  let st = 0;
  let sy = 0;
  let stt = 0;
  let sty = 0;
  const cnt = b - a + 1;
  for (let i = a; i <= b; i++) {
    const t = i / sampleRate;
    const y = db(i);
    st += t;
    sy += y;
    stt += t * t;
    sty += t * y;
  }
  const slope = (cnt * sty - st * sy) / (cnt * stt - st * st); // dB per second
  return slope < 0 ? -60 / slope : NaN;
}

/**
 * Turns hand-drawn tap heights (each -1..1) into an IR: tap i becomes one impulse at i * span / taps.
 * Trailing zero taps are trimmed. An all-zero drawing gives the identity IR, so the sound passes through.
 */
export function drawnTapsToIr(
  taps: ArrayLike<number>,
  spanSeconds: number,
  sampleRate: number,
): Float32Array {
  let last = -1;
  for (let i = 0; i < taps.length; i++) if (taps[i] !== 0) last = i;
  if (last < 0) return impulseIr();
  const spacing = Math.max(
    1,
    Math.round((spanSeconds * sampleRate) / taps.length),
  );
  const h = new Float32Array(last * spacing + 1);
  for (let i = 0; i <= last; i++) h[i * spacing] = taps[i];
  return h;
}

/** Maps a pointer position on a tap editor canvas to a tap column and a height in -1..1. */
export function tapIndexFromPointer(
  x: number,
  y: number,
  width: number,
  height: number,
  taps: number,
): { index: number; value: number } {
  const index = Math.min(taps - 1, Math.max(0, Math.floor((x / width) * taps)));
  const value = Math.min(1, Math.max(-1, 1 - (2 * y) / height));
  return { index, value };
}

/** Multiply-adds per second a direct-form convolver needs: every output sample touches every IR tap. */
export function directMacsPerSecond(
  irLengthSamples: number,
  sampleRate: number,
): number {
  return irLengthSamples * sampleRate;
}
