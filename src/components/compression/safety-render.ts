/**
 * Offline (pure JS) render of a compression demo's signal chain, used by
 * compression-safety.test.ts to prove that every preset stays under the -1 dBFS ceiling.
 *
 * The order is the one the engine and the session build (see session.ts and
 * src/audio/engine.ts):
 *
 *   stem gain -> bus -+-> compressor (+ makeup) -> wet (mix) -+-> + dry (1-mix, delayed) -> [+ key stem]
 *                     +-> dry delay ------------------------+
 *   -> loudness-match gain (B path only, when matching is on) -> BrickwallLimiter -> master (<= 0 dB)
 *
 * The compressor and the limiter are the real cores (compressor-core.ts, limiter-core.ts),
 * not copies. Two things are approximations of the browser: the loudness match uses one
 * static gain from the plain RMS of both paths (the engine uses a K-weighted, smoothed
 * estimate, clamped to the same +/-24 dB), and the master volume is taken as 0 dB, its
 * loudest possible setting.
 *
 * Scope: this models ONE stem (or a main/sidechain-source pair), not several stems summed
 * on the bus.
 *
 * Gains mirror session.ts: a plain demo plays the engine stem, which carries its manifest
 * gainDb (`stemGainDb`). A sidechain demo (session `ownSources`) plays its own main and
 * second source at unity gain, skipping per-stem gain, so callers pass `stemGainDb: 0` for
 * those and `keyGainDb` defaults to 0 (unity).
 */

import { Compressor } from '../../audio/compressor-core';
import { dbToGain, gainToDb } from '../../audio/db';
import { BrickwallLimiter, SAFETY_CEILING_DB } from '../../audio/limiter-core';
import { matchGainDb, meanSquare } from '../../audio/loudness';
import { type DemoSettings, compressorParams } from './model';

export const BLOCK = 128;

export type Channels = Float32Array[];

/** Peak of a set of channels as a linear amplitude. */
export function peakOf(chs: readonly Float32Array[]): number {
  let p = 0;
  for (const ch of chs)
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > p) p = a;
    }
  return p;
}

function rmsOf(chs: readonly Float32Array[]): number {
  let ms = 0;
  for (const ch of chs) ms += meanSquare(ch);
  return Math.sqrt(ms / chs.length);
}

// ---------------------------------------------------------------------------
// Test signals
// ---------------------------------------------------------------------------

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x80000000 - 1; // -1..1
  };
}

/**
 * Worst-case stand-in for a stem when the real WAV is not available (CI): a 140 bpm
 * pattern of full-scale noise bursts (the attack of a hit, starting from near silence),
 * a full-scale low square wave (a sustained note) and a quiet bed, scaled so the sample
 * peak is exactly `peakDbfs` (the level the manifest reports for the real stem).
 * Stereo, deterministic.
 */
export function syntheticStem(
  peakDbfs: number,
  sampleRate: number,
  seconds = 3,
  seed = 1,
): Channels {
  const n = Math.round(seconds * sampleRate);
  const beat = Math.round((60 / 140) * sampleRate);
  const burst = Math.round(0.03 * sampleRate);
  const note = Math.round(0.15 * sampleRate);
  const peak = dbToGain(peakDbfs);
  const out: Channels = [new Float32Array(n), new Float32Array(n)];
  for (let c = 0; c < 2; c++) {
    const rnd = lcg(seed * 7919 + c);
    for (let i = 0; i < n; i++) {
      const t = i % beat;
      let v: number;
      if (t < burst) v = rnd();
      else if (t < burst + note)
        v = Math.sin((2 * Math.PI * 55 * i) / sampleRate) >= 0 ? 1 : -1;
      else v = 0.01 * Math.sin((2 * Math.PI * 110 * i) / sampleRate);
      out[c][i] = v * peak;
    }
  }
  return out;
}

/** Decodes a 16-bit PCM WAV (what scripts/prep-stems.mjs writes) into float channels. */
export function parseWav16(bytes: Uint8Array): {
  sampleRate: number;
  channels: Channels;
} {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) =>
    String.fromCharCode(
      dv.getUint8(o),
      dv.getUint8(o + 1),
      dv.getUint8(o + 2),
      dv.getUint8(o + 3),
    );
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let pos = 12;
  let nch = 0;
  let sampleRate = 0;
  let bits = 0;
  while (pos + 8 <= bytes.length) {
    const id = tag(pos);
    const size = dv.getUint32(pos + 4, true);
    const start = pos + 8;
    if (id === 'fmt ') {
      nch = dv.getUint16(start + 2, true);
      sampleRate = dv.getUint32(start + 4, true);
      bits = dv.getUint16(start + 14, true);
    } else if (id === 'data') {
      if (bits !== 16 || nch < 1) throw new Error('need 16-bit PCM');
      const frames = Math.floor(
        Math.min(size, bytes.length - start) / (nch * 2),
      );
      const channels: Channels = Array.from(
        { length: nch },
        () => new Float32Array(frames),
      );
      for (let i = 0; i < frames; i++)
        for (let c = 0; c < nch; c++)
          channels[c][i] = dv.getInt16(start + (i * nch + c) * 2, true) / 32768;
      return { sampleRate, channels };
    }
    pos = start + size + (size % 2);
  }
  throw new Error('WAV has no data chunk');
}

// ---------------------------------------------------------------------------
// Chain
// ---------------------------------------------------------------------------

export interface RenderInput {
  sampleRate: number;
  settings: DemoSettings;
  /** Compressed stem (the bus). */
  main: Channels;
  /** Sidechain key stem: heard un-compressed and drives the detector. Same length as main. */
  key?: Channels;
  /** Stem gain (manifest gainDb plus any mixer gain), applied before the bus. */
  stemGainDb?: number;
  /** Gain on the sidechain source, dB. Default 0: own sources play at unity (see the header). */
  keyGainDb?: number;
  /**
   * Force the loudness-match gain (dB) regardless of `settings.matching`, to prove the
   * limiter holds at the worst case the engine could apply (+24 dB, its clamp).
   */
  matchOverrideDb?: number;
}

export interface RenderResult {
  /** Sample peak after the limiter at master 0 dB, linear. */
  outputPeak: number;
  outputPeakDb: number;
  /** Peak that reached the limiter on the processed (B) path, dBFS. */
  preLimiterPeakDb: number;
  /** Same for the bypassed (A) path, dBFS. */
  bypassPreLimiterPeakDb: number;
  /** Deepest limiter gain reduction, dB (<= 0). */
  limiterGrDb: number;
  /** Largest |y| before the limiter's last-resort clamp; it should equal the ceiling. */
  limiterPreClampPeakDb: number;
  /** Loudness-match gain applied to B, dB (0 when matching is off). */
  matchGainDb: number;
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

export function renderChain(input: RenderInput): RenderResult {
  const { sampleRate, settings } = input;
  const n = input.main[0].length;
  const g = dbToGain(input.stemGainDb ?? 0);
  const gk = dbToGain(input.keyGainDb ?? 0);
  const scale = (chs: Channels, gain: number) =>
    chs.map((c) => Float32Array.from(c, (v) => v * gain));
  const main = scale(input.main, g);
  const key = input.key ? scale(input.key, gk) : undefined;

  const comp = new Compressor({
    sampleRate,
    ...compressorParams(settings),
    lookaheadMs: settings.lookaheadMs,
  });
  const lat = comp.latencySamples;
  const wetCh: Channels = main.map(() => new Float32Array(n));
  comp.process(main, key ?? [], wetCh, n);

  const mix = settings.mix;
  const b: Channels = main.map((m, c) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dry = i >= lat ? m[i - lat] : 0;
      out[i] = mix * wetCh[c][i] + (1 - mix) * dry;
    }
    if (key) for (let i = 0; i < n; i++) out[i] += key[c % key.length][i];
    return out;
  });

  // A path: the engine bus (main, plus the key when the demo has one) straight to the limiter
  const a: Channels = main.map((m, c) => {
    const out = Float32Array.from(m);
    if (key) for (let i = 0; i < n; i++) out[i] += key[c % key.length][i];
    return out;
  });

  let matchDb = 0;
  if (input.matchOverrideDb !== undefined || settings.matching) {
    if (input.matchOverrideDb !== undefined) matchDb = input.matchOverrideDb;
    else {
      const m = matchGainDb(rmsOf(a), rmsOf(b));
      if (m !== null) matchDb = m;
    }
    const mg = dbToGain(matchDb);
    for (const ch of b) for (let i = 0; i < n; i++) ch[i] *= mg;
  }

  const preB = peakOf(b);
  const preA = peakOf(a);
  const rb = runLimiter(sampleRate, b);
  const ra = runLimiter(sampleRate, a);
  const outputPeak = Math.max(peakOf(rb.out), peakOf(ra.out));
  return {
    outputPeak,
    outputPeakDb: gainToDb(outputPeak),
    preLimiterPeakDb: gainToDb(preB),
    bypassPreLimiterPeakDb: gainToDb(preA),
    limiterGrDb: Math.min(rb.minGr, ra.minGr),
    limiterPreClampPeakDb: gainToDb(Math.max(rb.preClamp, ra.preClamp)),
    matchGainDb: matchDb,
  };
}

/** The ceiling as a linear amplitude: output samples must not exceed this. */
export const CEILING_LINEAR = dbToGain(SAFETY_CEILING_DB);
