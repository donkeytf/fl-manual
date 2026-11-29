/**
 * Buffers, interpolation, crossfades and the seeded random source for the glitch stages
 * (glitch-warp-core.ts, glitch-granular-core.ts). Pure.
 *
 * - CaptureRing: a stereo ring buffer indexed by ABSOLUTE frame (frame k lives in slot
 *   k mod capacity). The glitch stages record their input into it and read back from the past,
 *   so they never need audio from the future and add no latency.
 * - hermite4: 4-point, 3rd-order Hermite (Catmull-Rom) interpolation for fractional read
 *   positions (pitched stutters, tape-stop, pitched grains). Exact for quadratics.
 * - crossfadeWeight: a raised-cosine fade over FADE_SECONDS (2 ms), used at every slice edge.
 * - mulberry32: a small seeded PRNG, so grain clouds and shuffles are reproducible.
 */

/** Slice-edge crossfade length, s. */
export const FADE_SECONDS = 0.002;

export function fadeLength(sampleRate: number): number {
  return Math.max(1, Math.round(FADE_SECONDS * sampleRate));
}

/**
 * Weight of the incoming signal k samples into an X-sample crossfade: raised cosine,
 * 0.5 − 0.5·cos(π(k + 1)/(X + 1)), never exactly 0 or 1 inside the fade, 1 from k = X on.
 * Symmetric: w(k) + w(X − 1 − k) = 1, so two correlated reads keep their level.
 */
export function crossfadeWeight(k: number, X: number): number {
  if (k >= X) return 1;
  if (k < 0) return 0;
  return 0.5 - 0.5 * Math.cos((Math.PI * (k + 1)) / (X + 1));
}

/** mulberry32: 32-bit seeded PRNG, uniform in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 4-point Hermite (Catmull-Rom) between x0 (frac 0) and x1 (frac 1). */
export function hermite4(
  xm1: number,
  x0: number,
  x1: number,
  x2: number,
  frac: number,
): number {
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * frac + c2) * frac + c1) * frac + x0;
}

/** Something the stages can read samples from at fractional positions. */
export interface SampleSource {
  readonly channels: number;
  /** Sample at integer index (channel beyond the count reads channel 0). */
  sample(ch: number, idx: number): number;
  /** Cubic-interpolated read at a fractional position. */
  read(ch: number, pos: number): number;
}

function cubicRead(s: SampleSource, ch: number, pos: number): number {
  const i = Math.floor(pos);
  const f = pos - i;
  if (f === 0) return s.sample(ch, i);
  return hermite4(
    s.sample(ch, i - 1),
    s.sample(ch, i),
    s.sample(ch, i + 1),
    s.sample(ch, i + 2),
    f,
  );
}

/** Ring buffer indexed by absolute frame. */
export class CaptureRing implements SampleSource {
  readonly channels: number;
  readonly capacity: number;
  private readonly data: Float32Array[];
  private w = 0;

  constructor(channels: number, capacity: number) {
    this.channels = Math.max(1, channels);
    this.capacity = Math.max(4, Math.floor(capacity));
    this.data = Array.from(
      { length: this.channels },
      () => new Float32Array(this.capacity),
    );
  }

  /** Absolute index of the next frame to be written (= frames written since index 0). */
  get written(): number {
    return this.w;
  }

  /** Oldest absolute index still held. */
  get oldest(): number {
    return Math.max(0, this.w - this.capacity);
  }

  /** Moves the write head to absolute index `idx`; anything but a no-op clears the buffer. */
  seek(idx: number): void {
    if (idx === this.w) return;
    for (const d of this.data) d.fill(0);
    this.w = idx;
  }

  writeFrame(values: ArrayLike<number>): void {
    const slot = mod(this.w, this.capacity);
    for (let c = 0; c < this.channels; c++) {
      const v = values[c] ?? values[0] ?? 0;
      this.data[c][slot] = Number.isFinite(v) ? v : 0;
    }
    this.w++;
  }

  /** Writes frames `offset..offset+n` of the input channels (missing channels copy channel 0). */
  writeBlock(input: readonly Float32Array[], offset: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const slot = mod(this.w, this.capacity);
      for (let c = 0; c < this.channels; c++) {
        const src = input[c] ?? input[0];
        const v = src ? src[offset + i] : 0;
        this.data[c][slot] = Number.isFinite(v) ? v : 0;
      }
      this.w++;
    }
  }

  /** Sample at absolute index: 0 once overwritten (or never written), the newest sample for the future. */
  sample(ch: number, idx: number): number {
    if (this.w === 0) return 0;
    const i = idx >= this.w ? this.w - 1 : idx;
    if (i < this.w - this.capacity || i < 0) return 0;
    const d = this.data[ch < this.channels ? ch : 0];
    return d[mod(i, this.capacity)];
  }

  read(ch: number, pos: number): number {
    return cubicRead(this, ch, pos);
  }
}

/** A static buffer that loops (granular source mode, tests). */
export class LoopSource implements SampleSource {
  readonly channels: number;
  readonly length: number;
  private readonly data: readonly Float32Array[];

  constructor(data: readonly Float32Array[]) {
    this.data = data.length > 0 ? data : [new Float32Array(1)];
    this.channels = this.data.length;
    this.length = Math.max(1, this.data[0].length);
  }

  sample(ch: number, idx: number): number {
    const d = this.data[ch < this.channels ? ch : 0];
    return d[mod(idx, this.length)] ?? 0;
  }

  read(ch: number, pos: number): number {
    return cubicRead(this, ch, pos);
  }
}

export function mod(a: number, n: number): number {
  const r = a % n;
  return r < 0 ? r + n : r;
}
