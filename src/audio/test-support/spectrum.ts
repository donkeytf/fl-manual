/**
 * Test-only spectrum helpers for the bass sound-design DSP tests. Nothing in the site bundle
 * imports this file.
 */

/** Amplitude of the sinusoid at `hz` in `x` (single-bin DFT, exact when hz·n/fs is an integer). */
export function toneAmplitude(
  x: ArrayLike<number>,
  hz: number,
  sampleRate: number,
): number {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * hz) / sampleRate;
  for (let i = 0; i < x.length; i++) {
    re += x[i] * Math.cos(w * i);
    im -= x[i] * Math.sin(w * i);
  }
  return (2 * Math.hypot(re, im)) / x.length;
}

/** In-place radix-2 FFT (length must be a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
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
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const cr = Math.cos(ang * k);
        const ci = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/**
 * Blackman-Harris windowed magnitude spectrum of the first `n` samples (n a power of two),
 * normalised so a full-scale bin-centred sine reads 1. Index k = k·fs/n Hz.
 */
export function magnitudeSpectrum(
  x: ArrayLike<number>,
  n: number,
): Float64Array {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  let wsum = 0;
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const w =
      0.35875 -
      0.48829 * Math.cos(t) +
      0.14128 * Math.cos(2 * t) -
      0.01168 * Math.cos(3 * t);
    wsum += w;
    re[i] = (x[i] ?? 0) * w;
  }
  fft(re, im);
  const out = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++)
    out[k] = (2 * Math.hypot(re[k], im[k])) / wsum;
  return out;
}

/**
 * Largest spectrum magnitude (dB re the strongest bin) more than `guardBins` bins away from
 * every expected frequency, up to `maxHz` (default 20 kHz, the audible band: the anti-alias
 * filters deliberately let a little fold into 20–22 kHz). Measures aliasing: energy that is not
 * on the harmonic grid.
 */
export function strayLevelDb(
  spectrum: Float64Array,
  expectedHz: readonly number[],
  sampleRate: number,
  n: number,
  guardBins = 6,
  maxHz = 20000,
): number {
  const binHz = sampleRate / n;
  const top = Math.min(spectrum.length, Math.floor(maxHz / binHz) + 1);
  let peak = 0;
  for (const v of spectrum) peak = Math.max(peak, v);
  const near = new Uint8Array(spectrum.length);
  for (const hz of expectedHz) {
    const c = Math.round(hz / binHz);
    for (let k = c - guardBins; k <= c + guardBins; k++)
      if (k >= 0 && k < near.length) near[k] = 1;
  }
  let stray = 0;
  // skip DC and the lowest bins (window main lobe of any DC offset)
  for (let k = guardBins + 1; k < top; k++)
    if (!near[k]) stray = Math.max(stray, spectrum[k]);
  return 20 * Math.log10(Math.max(stray, 1e-20) / peak);
}

/** Bin-exact sine: `cycles` whole cycles in `n` samples. */
export function binSine(
  cycles: number,
  n: number,
  amplitude = 1,
): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++)
    x[i] = amplitude * Math.sin((2 * Math.PI * cycles * i) / n);
  return x;
}
