/**
 * The resampled-growl source: one bar of the 14.2 "Talking growl" bounced offline on the real
 * bass cores (bouncePass1 in src/components/bass/resample.ts), then served to the audio engine as
 * a one-stem set through an in-memory WAV, so it plays on the engine's stem bus exactly like Song
 * A's synths stem: the A/B, the loudness match and the glitch transport all work the same.
 *
 * Fixed and independent of matched-bypass trims: the bounce renders a fixed preset with matching
 * off (no bypass trims at all), keeps the second bar so the release tail wraps, crossfades the
 * loop point and normalises the peak to −3 dBFS. It is 140 bpm and loads alone, never with Song B.
 */

import type { StemInfo } from '../../audio/manifest';
import { PASS1_PRESETS, bouncePass1 } from '../bass/resample';
import { GROWL_FILE, GROWL_STEM_ID } from './model';

export const GROWL_SAMPLE_RATE = 44100;
export const GROWL_BPM = 140;
/** The 14.2 preset that is bounced: the talking growl. */
export const GROWL_PRESET_ID = 'bounce-talk';

let cache: Float32Array | null = null;

/** One bar (75600 samples at 44.1 kHz), mono, peak −3 dBFS. Rendered once, then cached. */
export function renderGrowlLoop(): Float32Array {
  if (!cache) {
    const p = PASS1_PRESETS.find((x) => x.id === GROWL_PRESET_ID);
    if (!p) throw new Error(`growl preset ${GROWL_PRESET_ID} is missing`);
    cache = bouncePass1({ ...p.settings, matching: false }, GROWL_SAMPLE_RATE);
  }
  return cache;
}

/** Manifest entry of the growl bounce (song A's tempo, so the engine's song guard applies). */
export function growlStemInfo(lengthSamples: number): StemInfo {
  return {
    id: GROWL_STEM_ID,
    file: GROWL_FILE,
    // Not from Song A: synthesised at Song A's tempo and loaded on its own, so it is tagged A for
    // the song guard, which then refuses to mix it with anything from Song B.
    song: 'A',
    bpm: GROWL_BPM,
    bars: 1,
    barsConfirmed: true,
    lengthSamples,
    sampleRate: GROWL_SAMPLE_RATE,
    channels: 1,
    dryWet: 'dry',
    peakDbfs: -3,
    gainDb: 0,
    sourceSong: 'Bounced in the browser from the bass chain',
  };
}

/** 16-bit PCM WAV (little endian, plain rounding), interleaved channels. */
export function encodeWav16(
  channels: readonly Float32Array[],
  sampleRate: number,
): ArrayBuffer {
  const nc = channels.length;
  const n = channels[0]?.length ?? 0;
  const dataBytes = n * nc * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, nc, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * nc * 2, true);
  dv.setUint16(32, nc * 2, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, dataBytes, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < nc; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i] || 0));
      dv.setInt16(o, Math.round(v * 32767), true);
      o += 2;
    }
  return buf;
}

/**
 * A fetch that serves the growl bounce for its own file name and passes every other URL on.
 * The engine's injectable `fetch` option uses it, so loadStems() needs no special path.
 */
export function growlAwareFetch(
  base: typeof fetch,
  render: () => Float32Array = renderGrowlLoop,
): typeof fetch {
  let wav: ArrayBuffer | null = null;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.endsWith(`/${GROWL_FILE}`) || url === GROWL_FILE) {
      wav ??= encodeWav16([render()], GROWL_SAMPLE_RATE);
      return new Response(wav.slice(0), {
        status: 200,
        headers: { 'Content-Type': 'audio/wav' },
      });
    }
    return base(input, init);
  }) as typeof fetch;
}
