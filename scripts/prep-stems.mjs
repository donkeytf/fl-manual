#!/usr/bin/env node
// Stem prep: turns raw 16-bit PCM stems (data/audio, git-ignored) into exact-bar, seamless,
// level-safe web loops in public/audio/ plus public/audio/manifest.json. (spec.md section 6)
//
// Usage: node scripts/prep-stems.mjs [inputDir] [--out <dir>] [--config <file>] [--target <dBFS>] [--wav]
//
// Node built-ins only. No npm dependencies. Output is FLAC (lossless, so loops stay sample-exact and
// gapless; decodeAudioData reads it in Chrome, Firefox and Safari), which needs `ffmpeg` on PATH.
// Pass --wav to write plain 16-bit WAV instead (no ffmpeg needed; WAV files are git-ignored).
//
// Pipeline per stem:
//   1. decode 16-bit PCM
//   2. (abrupt-end guard) if the source runs past the loop end and is still loud at its last
//      sample, fade its last <=256 samples so the wrapped tail does not click where it was cut
//   3. trim to exactly bars*4*60/bpm*sr samples; zero-pad if shorter. Non-integer lengths are an error
//   4. wrap tail: samples after the loop end are summed into the loop start (modulo loop length)
//   5. seam check; if |last - first| is too large, ramp the final <=64 samples to the first sample
//   6. level: attenuate so the peak is <= target; never boost. Gain is recorded in dB.
//   7. repeat (optional): the first `unitBars` bars are tiled to `bars` bars
//
// Song A (140 bpm) and Song B (150 bpm) stems must never be mixed. Each manifest entry carries
// `song`, and validateManifest rejects a manifest where one song has more than one tempo.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BEATS_PER_BAR = 4;
export const DEFAULT_TARGET_DBFS = -3;
export const MANIFEST_VERSION = 1;

/**
 * Floor of the seam tolerance, as a fraction of full scale (1.0), on the step |last - first| of the
 * finished loop (per channel). 0.002 is about -54 dBFS: after normalisation to a -3 dBFS peak it is
 * ~51 dB below the loudest sample, under the audible threshold of a single-sample click under
 * programme material, so a quiet or smooth seam passes on this alone.
 *
 * Real material is not smooth: broadband stems move by 0.01 or more between adjacent samples
 * (measured on the owner's bass/synth/vocal stems), and a seam that is merely continuous with
 * that material is by construction not a click. So the tolerance is
 *   seamLimit = max(SEAM_MAX_STEP, 2 * largest adjacent-sample step within 64 samples of the seam)
 * and only a step beyond that (a cut waveform, a DC step) triggers the end ramp below.
 */
export const SEAM_MAX_STEP = 0.002;
/** Max number of samples the seam repair may touch (1.45 ms at 44.1 kHz). */
export const SEAM_CROSSFADE_MAX = 64;
/** Fade length used when a source is cut off while still loud past the loop end. */
export const ABRUPT_END_FADE = 256;
const ABRUPT_END_THRESHOLD = 10 ** (-60 / 20);

// ------------------------------------------------------------------ WAV io
/** Parse a 16-bit PCM WAV. Returns {sampleRate, channels: Float64Array[] in [-1, 1)}. */
export function parseWav(buf) {
  if (
    buf.length < 12 ||
    buf.toString('latin1', 0, 4) !== 'RIFF' ||
    buf.toString('latin1', 8, 12) !== 'WAVE'
  ) {
    throw new Error('not a RIFF/WAVE file');
  }
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('latin1', pos, pos + 4);
    let size = buf.readUInt32LE(pos + 4);
    const start = pos + 8;
    if (start + size > buf.length) size = buf.length - start; // truncated / streamed header
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(start),
        nch: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bits: buf.readUInt16LE(start + 14),
      };
    } else if (id === 'data') {
      data = { start, size };
      break;
    }
    pos = start + size + (size % 2);
  }
  if (!fmt) throw new Error('WAV has no fmt chunk');
  if (!data) throw new Error('WAV has no data chunk');
  if (fmt.format !== 1 && fmt.format !== 0xfffe)
    throw new Error(`unsupported WAV format tag ${fmt.format} (need PCM)`);
  if (fmt.bits !== 16)
    throw new Error(`only 16-bit PCM is supported, got ${fmt.bits}-bit`);
  const frames = Math.floor(data.size / (fmt.nch * 2));
  const channels = Array.from(
    { length: fmt.nch },
    () => new Float64Array(frames),
  );
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < fmt.nch; c++) {
      channels[c][i] =
        buf.readInt16LE(data.start + (i * fmt.nch + c) * 2) / 32768;
    }
  }
  return { sampleRate: fmt.sampleRate, channels };
}

/** Encode Float64Array channels to a 16-bit PCM WAV (round to nearest, clamp). */
export function encodeWav({ sampleRate, channels }) {
  const nch = channels.length;
  const n = channels[0].length;
  const dataBytes = n * nch * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'latin1');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(nch, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * nch * 2, 28);
  buf.writeUInt16LE(nch * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      const v = Math.max(
        -32768,
        Math.min(32767, Math.round(channels[c][i] * 32768)),
      );
      buf.writeInt16LE(v, 44 + (i * nch + c) * 2);
    }
  }
  return buf;
}

// ------------------------------------------------------------------ DSP helpers
/** Exact loop length in samples. Throws if bars*beats*60*sr/bpm is not an integer (never rounds silently). */
export function barLengthSamples(bpm, bars, sampleRate) {
  if (!(bpm > 0) || !(bars > 0) || !(sampleRate > 0))
    throw new Error('bpm, bars and sampleRate must be positive');
  const len = (bars * BEATS_PER_BAR * 60 * sampleRate) / bpm;
  if (!Number.isInteger(len)) {
    throw new Error(
      `loop length ${len} samples is not an integer (bars=${bars}, bpm=${bpm}, sr=${sampleRate})`,
    );
  }
  return len;
}

/** Largest per-channel step across the loop point, |last - first|, as a fraction of full scale. */
export function seamStep(channels) {
  let worst = 0;
  for (const ch of channels)
    worst = Math.max(worst, Math.abs(ch[ch.length - 1] - ch[0]));
  return worst;
}

/** Tolerated seam step for this loop (see SEAM_MAX_STEP). Same worst-channel convention as seamStep. */
export function seamLimit(channels) {
  let limit = SEAM_MAX_STEP;
  for (const ch of channels) {
    const n = ch.length;
    const span = Math.min(64, n - 1);
    let local = 0;
    for (let k = 1; k <= span; k++) {
      local = Math.max(
        local,
        Math.abs(ch[n - k] - ch[n - k - 1]),
        Math.abs(ch[k] - ch[k - 1]),
      );
    }
    limit = Math.max(limit, 2 * local);
  }
  return limit;
}

function maxAbsOf(channels) {
  let m = 0;
  for (const ch of channels)
    for (let i = 0; i < ch.length; i++) m = Math.max(m, Math.abs(ch[i]));
  return m;
}

/** Trim/zero-pad one channel to `n`, wrap what lies past `n` into the start (if wrapTail). */
function fitChannel(src, n, wrapTail) {
  const out = new Float64Array(n);
  const keep = Math.min(src.length, n);
  out.set(src.subarray(0, keep));
  if (wrapTail && src.length > n) {
    for (let i = n; i < src.length; i++) out[(i - n) % n] += src[i];
  }
  return out;
}

/** Cut-off guard: fade the last samples of a source that ends while still loud. Returns a copy. */
function fadeAbruptEnd(src) {
  const out = Float64Array.from(src);
  const len = Math.min(ABRUPT_END_FADE, out.length);
  for (let j = 0; j < len; j++) {
    const t = (j + 1) / len; // 0 -> 1
    out[out.length - len + j] *= Math.cos((t * Math.PI) / 2); // equal-power fade-out, ends at 0
  }
  return out;
}

/**
 * Equal-power ramp of the last `fadeLen` samples toward the loop's first sample, so that the
 * last-to-first step becomes 0. Only the final `fadeLen` samples change; the loop start is untouched.
 */
function repairSeam(chs, fadeLen) {
  for (const ch of chs) {
    const n = ch.length;
    const target = ch[0];
    for (let j = 0; j < fadeLen; j++) {
      const t = (j + 1) / fadeLen; // reaches 1 on the final sample
      const w = (t * Math.PI) / 2;
      ch[n - fadeLen + j] =
        ch[n - fadeLen + j] * Math.cos(w) + target * Math.sin(w);
    }
  }
}

/**
 * Process one stem.
 * @param stem  config entry (id, song, bpm, bars, wrapTail, repeat?)
 * @param wav   {sampleRate, channels}
 * @param opts  {targetPeakDbfs}
 * @returns {{channels: Float64Array[], report: object}}
 */
export function processStem(stem, wav, opts = {}) {
  const target = opts.targetPeakDbfs ?? DEFAULT_TARGET_DBFS;
  const sr = wav.sampleRate;
  const unitBars = stem.repeat ? stem.repeat.unitBars : stem.bars;
  if (stem.repeat) {
    if (
      !Number.isInteger(unitBars) ||
      unitBars < 1 ||
      stem.bars % unitBars !== 0
    ) {
      throw new Error(
        `${stem.id}: bars (${stem.bars}) must be a multiple of repeat.unitBars (${unitBars})`,
      );
    }
  }
  const unitLen = barLengthSamples(stem.bpm, unitBars, sr);
  const totalLen = barLengthSamples(stem.bpm, stem.bars, sr);

  let chans = wav.channels.map((c) => {
    const src =
      stem.wrapTail &&
      c.length > unitLen &&
      Math.abs(c[c.length - 1]) > ABRUPT_END_THRESHOLD
        ? fadeAbruptEnd(c)
        : c;
    return fitChannel(src, unitLen, Boolean(stem.wrapTail));
  });

  let seamCrossfaded = false;
  if (seamStep(chans) > seamLimit(chans)) {
    repairSeam(chans, Math.min(SEAM_CROSSFADE_MAX, unitLen));
    seamCrossfaded = true;
  }

  // Level: attenuate only. targetInt is the largest 16-bit value allowed at the target.
  const targetInt = Math.floor(32768 * 10 ** (target / 20));
  const peak = maxAbsOf(chans) * 32768;
  let gain = 1;
  if (peak > targetInt) gain = targetInt / peak;
  if (gain !== 1) chans = chans.map((c) => c.map((v) => v * gain));
  const gainDb = gain === 1 ? 0 : 20 * Math.log10(gain);

  if (unitLen !== totalLen) {
    chans = chans.map((c) => {
      const out = new Float64Array(totalLen);
      for (let b = 0; b < totalLen / unitLen; b++) out.set(c, b * unitLen);
      return out;
    });
  }

  const peakInt = Math.round(maxAbsOf(chans) * 32768);
  return {
    channels: chans,
    report: {
      lengthSamples: totalLen,
      sampleRate: sr,
      channels: chans.length,
      gainDb,
      peakDbfs: peakInt > 0 ? 20 * Math.log10(peakInt / 32768) : -Infinity,
      seamCrossfaded,
      sourceSamples: wav.channels[0].length,
    },
  };
}

// ------------------------------------------------------------------ manifest
/** Pinned tempo per song (owner-confirmed). Not derived from the config, so a config that
 *  labels every stem with the wrong song/tempo pair cannot validate itself. */
export const SONG_BPM = Object.freeze({ A: 140, B: 150 });
const SONGS = new Set(Object.keys(SONG_BPM));
const DRY_WET = new Set(['dry', 'wet', 'unknown']);

/** Validate a manifest object. Returns {valid, errors[]}. Never throws. */
export function validateManifest(obj) {
  const errors = [];
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return { valid: false, errors: ['manifest must be an object'] };
  }
  if (!Array.isArray(obj.stems))
    return { valid: false, errors: ['manifest.stems must be an array'] };

  const ids = new Set();
  const songBpm = new Map();
  obj.stems.forEach((s, i) => {
    const where = `stems[${i}]${s && typeof s.id === 'string' ? ` (${s.id})` : ''}`;
    const err = (m) => errors.push(`${where}: ${m}`);
    if (s === null || typeof s !== 'object') return err('must be an object');
    const str = (k) => {
      if (typeof s[k] !== 'string' || s[k] === '')
        err(`${k} must be a non-empty string`);
    };
    const num = (k, pred, what) => {
      if (typeof s[k] !== 'number' || !Number.isFinite(s[k]) || !pred(s[k]))
        err(`${k} must be ${what}`);
    };
    str('id');
    str('file');
    str('sourceSong');
    if (!SONGS.has(s.song))
      err(`song must be "A" or "B", got ${JSON.stringify(s.song)}`);
    if (!DRY_WET.has(s.dryWet))
      err(`dryWet must be dry|wet|unknown, got ${JSON.stringify(s.dryWet)}`);
    if (typeof s.barsConfirmed !== 'boolean')
      err('barsConfirmed must be a boolean');
    num('bpm', (v) => v > 0, 'a positive number');
    num('bars', (v) => Number.isInteger(v) && v > 0, 'a positive integer');
    num(
      'lengthSamples',
      (v) => Number.isInteger(v) && v > 0,
      'a positive integer',
    );
    num(
      'sampleRate',
      (v) => Number.isInteger(v) && v > 0,
      'a positive integer',
    );
    num('channels', (v) => Number.isInteger(v) && v > 0, 'a positive integer');
    num('peakDbfs', () => true, 'a finite number');
    num('gainDb', () => true, 'a finite number');
    if (s.seamCrossfaded !== undefined && typeof s.seamCrossfaded !== 'boolean')
      err('seamCrossfaded must be a boolean');

    if (typeof s.id === 'string') {
      if (ids.has(s.id)) err(`duplicate id "${s.id}"`);
      ids.add(s.id);
    }
    if (
      typeof s.bpm === 'number' &&
      typeof s.bars === 'number' &&
      typeof s.sampleRate === 'number' &&
      s.bpm > 0 &&
      s.bars > 0 &&
      s.sampleRate > 0 &&
      typeof s.lengthSamples === 'number'
    ) {
      const expected = (s.bars * BEATS_PER_BAR * 60 * s.sampleRate) / s.bpm;
      if (s.lengthSamples !== expected)
        err(
          `lengthSamples ${s.lengthSamples} != bars*4*60/bpm*sampleRate (${expected})`,
        );
    }
    if (SONGS.has(s.song) && typeof s.bpm === 'number') {
      if (s.bpm !== SONG_BPM[s.song])
        err(
          `song ${s.song} is pinned to ${SONG_BPM[s.song]} bpm but this stem is ${s.bpm} bpm (Song A and Song B stems must not be mixed)`,
        );
      if (songBpm.has(s.song) && songBpm.get(s.song) !== s.bpm) {
        err(
          `song ${s.song} already has tempo ${songBpm.get(s.song)} bpm but this stem is ${s.bpm} bpm (Song A and Song B stems must not be mixed)`,
        );
      } else songBpm.set(s.song, s.bpm);
    }
  });
  return { valid: errors.length === 0, errors };
}

// ------------------------------------------------------------------ driver
/** Encodes 16-bit PCM WAV bytes to FLAC with ffmpeg (lossless, compression level 8). */
export function wavToFlac(wavBytes) {
  const r = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      'pipe:0',
      '-c:a',
      'flac',
      '-compression_level',
      '8',
    ].concat(['-f', 'flac', 'pipe:1']),
    { input: wavBytes, maxBuffer: 1 << 28 },
  );
  if (r.error)
    throw new Error(
      `ffmpeg is required for FLAC output (or pass --wav): ${r.error.message}`,
    );
  if (r.status !== 0)
    throw new Error(`ffmpeg failed: ${String(r.stderr).trim()}`);
  return r.stdout;
}

/**
 * Run the whole prep. Throws before writing anything if an input is missing/invalid or the
 * manifest does not validate.
 */
export function prepStems({ inputDir, outDir, config, format = 'flac' }) {
  if (format !== 'flac' && format !== 'wav')
    throw new Error(`format must be "flac" or "wav", got ${format}`);
  const target = config.targetPeakDbfs ?? DEFAULT_TARGET_DBFS;
  for (const stem of config.stems) {
    if (SONGS.has(stem.song) && stem.bpm !== SONG_BPM[stem.song])
      throw new Error(
        `${stem.id}: song ${stem.song} is pinned to ${SONG_BPM[stem.song]} bpm but config says ${stem.bpm} bpm`,
      );
  }
  const results = [];
  for (const stem of config.stems) {
    const path = join(inputDir, stem.file);
    let buf;
    try {
      buf = readFileSync(path);
    } catch (e) {
      throw new Error(
        `${stem.id}: cannot read ${stem.file} in ${inputDir}: ${e.message}`,
      );
    }
    const wav = parseWav(buf);
    const { channels, report } = processStem(stem, wav, {
      targetPeakDbfs: target,
    });
    results.push({
      stem,
      wavBytes: encodeWav({ sampleRate: wav.sampleRate, channels }),
      report,
    });
  }

  const manifest = {
    version: MANIFEST_VERSION,
    targetPeakDbfs: target,
    stems: results.map(({ stem, report }) => ({
      id: stem.id,
      file: `${stem.id}.${format}`,
      song: stem.song,
      bpm: stem.bpm,
      bars: stem.bars,
      barsConfirmed: stem.barsConfirmed !== false,
      lengthSamples: report.lengthSamples,
      sampleRate: report.sampleRate,
      channels: report.channels,
      dryWet: stem.dryWet,
      sourceSong: stem.sourceSong,
      peakDbfs: Math.round(report.peakDbfs * 100) / 100,
      gainDb: Math.round(report.gainDb * 100) / 100,
      seamCrossfaded: report.seamCrossfaded,
    })),
  };
  const check = validateManifest(manifest);
  if (!check.valid)
    throw new Error(`manifest invalid:\n  ${check.errors.join('\n  ')}`);

  mkdirSync(outDir, { recursive: true });
  for (const { stem, wavBytes } of results)
    writeFileSync(
      join(outDir, `${stem.id}.${format}`),
      format === 'flac' ? wavToFlac(wavBytes) : wavBytes,
    );
  writeFileSync(
    join(outDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

// ------------------------------------------------------------------ CLI
function main(argv) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let inputDir = join(root, 'data', 'audio');
  let outDir = join(root, 'public', 'audio');
  let configPath = join(root, 'scripts', 'stems.config.json');
  let target;
  let format = 'flac';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') outDir = resolve(argv[++i]);
    else if (a === '--config') configPath = resolve(argv[++i]);
    else if (a === '--target') target = Number(argv[++i]);
    else if (a === '--wav') format = 'wav';
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else inputDir = resolve(a);
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  if (target !== undefined) {
    if (!Number.isFinite(target) || target > 0)
      throw new Error('--target must be a finite dBFS value <= 0');
    config.targetPeakDbfs = target;
  }
  const manifest = prepStems({ inputDir, outDir, config, format });
  console.log(
    `wrote ${manifest.stems.length} loops + manifest.json to ${outDir}`,
  );
  for (const s of manifest.stems) {
    console.log(
      `${s.id.padEnd(28)} song ${s.song} ${s.bpm}bpm ${s.bars}bars ${String(s.lengthSamples).padStart(7)} samples ` +
        `peak ${s.peakDbfs} dBFS gain ${s.gainDb} dB${s.seamCrossfaded ? ' seam-ramped' : ''}${s.barsConfirmed ? '' : ' bars-unconfirmed'}`,
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`prep-stems: ${e.message}`);
    process.exit(1);
  }
}
