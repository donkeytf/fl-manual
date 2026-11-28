// Tests for scripts/prep-stems.mjs (node:test, no dependencies).
// Synthetic WAVs only; the owner's real stems are never touched here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  parseWav,
  encodeWav,
  barLengthSamples,
  processStem,
  prepStems,
  wavToFlac,
  validateManifest,
  SONG_BPM,
  seamStep,
  seamLimit,
  SEAM_MAX_STEP,
  SEAM_CROSSFADE_MAX,
} from './prep-stems.mjs';

const SR = 44100;

// ---- independent WAV writer (does not use encodeWav, so parse/encode are tested separately) ----
function makeWavBuffer(channels, sampleRate = SR) {
  const n = channels[0].length;
  const nch = channels.length;
  const buf = Buffer.alloc(44 + n * nch * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * nch * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(nch, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * nch * 2, 28);
  buf.writeUInt16LE(nch * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * nch * 2, 40);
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

const stereo = (fn, n) => {
  const l = new Float64Array(n);
  const r = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = fn(i, 0);
    r[i] = fn(i, 1);
  }
  return [l, r];
};

const energy = (a, from, to) => {
  let e = 0;
  for (let i = from; i < to; i++) e += a[i] * a[i];
  return e;
};

const maxAbs = (chs) =>
  Math.max(...chs.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
const toDb = (x) => 20 * Math.log10(x);

// Runs a stem through processStem using an in-memory WAV roundtrip.
function run(stem, channels, opts = {}) {
  const wav = parseWav(makeWavBuffer(channels));
  return processStem(stem, wav, opts);
}

const baseStem = (over) => ({
  id: 't',
  file: 't.wav',
  song: 'A',
  bpm: 140,
  bars: 1,
  dryWet: 'dry',
  sourceSong: 'Song A',
  wrapTail: true,
  ...over,
});

// ------------------------------------------------------------------ WAV io
test('parseWav / encodeWav round-trip 16-bit stereo exactly', () => {
  const ch = stereo((i, c) => Math.sin(i * 0.01 * (c + 1)) * 0.5, 1000);
  const wav = parseWav(makeWavBuffer(ch));
  assert.equal(wav.sampleRate, SR);
  assert.equal(wav.channels.length, 2);
  assert.equal(wav.channels[0].length, 1000);
  const again = parseWav(encodeWav({ sampleRate: SR, channels: wav.channels }));
  for (let c = 0; c < 2; c++)
    assert.deepEqual(
      Array.from(again.channels[c]),
      Array.from(wav.channels[c]),
    );
});

test('parseWav rejects non-16-bit and non-WAV input', () => {
  assert.throws(
    () => parseWav(Buffer.from('not a wav file at all, definitely not')),
    /RIFF|WAV/,
  );
  const b = makeWavBuffer([new Float64Array(10)]);
  b.writeUInt16LE(24, 34);
  assert.throws(() => parseWav(b), /16-bit/);
});

// ------------------------------------------------------------------ exact length
test('barLengthSamples is exact: 140 bpm bar = 75600, 150 bpm bar = 70560', () => {
  assert.equal(barLengthSamples(140, 1, SR), 75600);
  assert.equal(barLengthSamples(150, 1, SR), 70560);
  assert.equal(barLengthSamples(140, 8, SR), 604800);
  assert.equal(barLengthSamples(150, 8, SR), 564480);
});

test('barLengthSamples refuses non-integer sample counts instead of rounding', () => {
  // 128 bpm, 1 bar @ 44.1k = 82687.5 samples
  assert.throws(() => barLengthSamples(128, 1, SR), /integer/);
});

for (const [bpm, bars] of [
  [140, 1],
  [140, 2],
  [150, 1],
  [150, 2],
]) {
  test(`output length is exactly bars*4*60/bpm*sr (${bars} bar(s) @ ${bpm} bpm), source longer than loop`, () => {
    const expected = (bars * 4 * 60 * SR) / bpm;
    const n = expected + 12345; // ringing tail past the boundary
    const ch = stereo((i) => 0.1 * Math.sin(i * 0.05), n);
    const { channels, report } = run(baseStem({ bpm, bars }), ch);
    assert.equal(channels[0].length, expected);
    assert.equal(channels[1].length, expected);
    assert.equal(report.lengthSamples, expected);
  });
}

test('source shorter than the loop is zero-padded to the exact length', () => {
  const expected = barLengthSamples(150, 1, SR);
  const ch = stereo((i) => (i < 100 ? 0.2 : 0), 1000);
  const { channels } = run(
    baseStem({ bpm: 150, bars: 1, wrapTail: false }),
    ch,
  );
  assert.equal(channels[0].length, expected);
});

// ------------------------------------------------------------------ repeat
test('repeat: 1-bar kick (with 184 stray samples) is trimmed to one bar then repeated to 8 bars', () => {
  const bar = 70560;
  const src = stereo(
    (i) => (i < 200 ? 0.5 * Math.exp(-i / 60) : i >= bar ? 1e-4 : 0),
    bar + 184,
  );
  const stem = baseStem({
    bpm: 150,
    bars: 8,
    song: 'B',
    repeat: { unitBars: 1 },
    wrapTail: false,
  });
  const { channels, report } = run(stem, src);
  assert.equal(channels[0].length, 564480);
  assert.equal(report.lengthSamples, 564480);
  // every bar identical (no 184-sample drift per repeat) and starts with the hit
  for (let b = 1; b < 8; b++) {
    for (let i = 0; i < bar; i += 97)
      assert.equal(
        channels[0][b * bar + i],
        channels[0][i],
        `bar ${b} sample ${i}`,
      );
    assert.equal(channels[0][b * bar], channels[0][0]);
  }
  assert.ok(Math.abs(channels[0][0]) > 0.1);
});

test('repeat requires bars to be a multiple of the unit', () => {
  const stem = baseStem({ bpm: 150, bars: 7, repeat: { unitBars: 2 } });
  assert.throws(
    () =>
      run(
        stem,
        stereo(() => 0, 200000),
      ),
    /multiple/,
  );
});

// ------------------------------------------------------------------ level
test('loud stem is attenuated so peak <= target (-3 dBFS default); gain recorded', () => {
  const n = barLengthSamples(140, 1, SR);
  const ch = stereo((i) => 0.9 * Math.sin(i * 0.02), n);
  const { channels, report } = run(baseStem({ wrapTail: false }), ch);
  const out = parseWav(encodeWav({ sampleRate: SR, channels }));
  const peakDb = toDb(maxAbs(out.channels));
  assert.ok(peakDb <= -3 + 1e-9, `peak ${peakDb} dBFS`);
  assert.ok(peakDb > -3.01, 'should land at the target, not far below it');
  assert.ok(report.gainDb < 0);
  assert.ok(Math.abs(report.peakDbfs - peakDb) < 1e-6);
});

test('target is configurable', () => {
  const n = barLengthSamples(140, 1, SR);
  const ch = stereo((i) => 0.9 * Math.sin(i * 0.02), n);
  const { channels } = run(baseStem({ wrapTail: false }), ch, {
    targetPeakDbfs: -12,
  });
  const out = parseWav(encodeWav({ sampleRate: SR, channels }));
  assert.ok(toDb(maxAbs(out.channels)) <= -12 + 1e-9);
});

test('quiet stem is never boosted (gain 0 dB, samples unchanged)', () => {
  const n = barLengthSamples(140, 1, SR);
  const quiet = stereo((i) => 0.002 * Math.sin(i * 0.02), n); // ~ -54 dBFS peak
  const { channels, report } = run(baseStem({ wrapTail: false }), quiet);
  assert.equal(report.gainDb, 0);
  const input = parseWav(makeWavBuffer(quiet));
  assert.deepEqual(Array.from(channels[0]), Array.from(input.channels[0]));
});

// ------------------------------------------------------------------ tail wrap
test('tail wrap: energy of the post-boundary tail appears at the loop start; total energy preserved', () => {
  const N = barLengthSamples(140, 1, SR);
  const T = 20000;
  // silent first T samples, content until 1000 samples before the end, tail fades in from 0: no overlap, continuous seam
  const body = (i) => (i >= T && i < N - 1000 ? 0.05 * Math.sin(i * 0.03) : 0);
  const tail = (j) =>
    0.05 * Math.sin(j * 0.02) * Math.sin((Math.PI * j) / T) ** 2; // 0 at j=0 and j=T
  const ch = stereo((i) => (i < N ? body(i) : tail(i - N)), N + T);
  const q = parseWav(makeWavBuffer(ch)).channels[0]; // energies of what is actually on disk (16-bit)
  const srcTailEnergy = energy(q, N, N + T);
  const srcHeadEnergy = energy(q, 0, N);
  assert.ok(srcTailEnergy > 0);

  const { channels } = run(baseStem({ bars: 1 }), ch);
  const inHead = energy(channels[0], 0, T);
  assert.ok(
    Math.abs(inHead - srcTailEnergy) / srcTailEnergy < 1e-9,
    'tail energy lands in the loop start',
  );
  const total = energy(channels[0], 0, N);
  assert.ok(
    Math.abs(total - (srcHeadEnergy + srcTailEnergy)) / total < 1e-9,
    'no energy lost',
  );
});

test('wrapTail=false discards the tail', () => {
  const N = barLengthSamples(140, 1, SR);
  const ch = stereo((i) => (i < N ? 0 : 0.05 * Math.sin(i * 0.02)), N + 5000);
  const { channels } = run(baseStem({ wrapTail: false }), ch);
  assert.equal(energy(channels[0], 0, N), 0);
});

test('tail longer than the loop wraps modulo loop length', () => {
  const N = barLengthSamples(150, 1, SR);
  const ch = stereo((i) => (i >= N ? 0.01 : 0), 2 * N + 1000);
  const { channels } = run(baseStem({ bpm: 150, bars: 1, song: 'B' }), ch);
  // samples 0..999 get two contributions (2N+.. wraps twice), the rest one
  assert.ok(Math.abs(channels[0][500] - 0.02) < 1e-4);
  assert.ok(Math.abs(channels[0][5000] - 0.01) < 1e-4);
});

// ------------------------------------------------------------------ seam
test('SEAM_MAX_STEP is a small fraction of full scale (documented threshold)', () => {
  assert.ok(SEAM_MAX_STEP > 0 && SEAM_MAX_STEP <= 0.01);
  assert.ok(SEAM_CROSSFADE_MAX <= 64);
});

test('seam: a continuous ringing signal wraps with a step below the threshold and no crossfade needed', () => {
  const N = barLengthSamples(140, 1, SR);
  const T = 30000;
  // one continuous low tone that decays after the boundary (natural ring-out)
  const f = 0.01; // rad/sample, low and smooth
  const ch = stereo(
    (i) => (i < N ? 0.5 : 0.5 * Math.exp(-(i - N) / 4000)) * Math.sin(f * i),
    N + T,
  );
  const { channels, report } = run(baseStem({ bars: 1 }), ch);
  const wrapped = channels.map((c) => c);
  assert.ok(
    seamStep(wrapped) <= seamLimit(wrapped),
    `seam step ${seamStep(wrapped)}`,
  );
  assert.ok(seamLimit(wrapped) < 0.02, 'tolerance only relaxed by local slope');
  assert.equal(report.seamCrossfaded, false);
});

test('seam: a hard discontinuity (sawtooth) is repaired by a <=64-sample equal-power ramp; the rest is untouched', () => {
  const N = barLengthSamples(150, 1, SR);
  const saw = stereo((i) => (0.4 * i) / N, N); // last = 0.4, first = 0 -> step 0.4
  const input = parseWav(makeWavBuffer(saw));
  const stem = baseStem({ bpm: 150, bars: 1, song: 'B', wrapTail: false });
  const { channels, report } = processStem(stem, input, {});
  assert.equal(report.seamCrossfaded, true);
  assert.equal(
    seamLimit(parseWav(makeWavBuffer(saw)).channels),
    SEAM_MAX_STEP,
    'sawtooth is locally smooth, so only the floor applies',
  );
  assert.ok(
    seamStep(channels) <= SEAM_MAX_STEP,
    `seam step ${seamStep(channels)}`,
  );
  // gain is 0 dB here (0.4 peak < -3 dBFS target? 0.4 = -7.96 dBFS, so no gain)
  assert.equal(report.gainDb, 0);
  const touched = SEAM_CROSSFADE_MAX;
  for (let i = 0; i < N - touched; i++)
    assert.equal(channels[0][i], input.channels[0][i]);
  // start of the loop (transient position) is never modified
  assert.equal(channels[0][0], input.channels[0][0]);
});

// ------------------------------------------------------------------ manifest
const goodEntry = (over = {}) => ({
  id: 'bass_140',
  file: 'bass_140.wav',
  song: 'A',
  bpm: 140,
  bars: 8,
  barsConfirmed: true,
  lengthSamples: 604800,
  sampleRate: 44100,
  channels: 2,
  dryWet: 'unknown',
  sourceSong: 'Song A',
  peakDbfs: -3,
  gainDb: -2.5,
  ...over,
});
const manifestOf = (...stems) => ({ version: 1, stems });

test('validateManifest accepts a well-formed manifest', () => {
  const r = validateManifest(
    manifestOf(
      goodEntry(),
      goodEntry({
        id: 'voc',
        file: 'voc.wav',
        song: 'B',
        bpm: 150,
        lengthSamples: 564480,
        sourceSong: 'Song B',
        dryWet: 'wet',
        barsConfirmed: false,
      }),
    ),
  );
  assert.deepEqual(r.errors, []);
  assert.equal(r.valid, true);
});

test('validateManifest rejects: missing field, bad song, bad dryWet, wrong length, non-finite numbers', () => {
  const bad = (entry, re) => {
    const r = validateManifest(manifestOf(entry));
    assert.equal(r.valid, false);
    assert.match(r.errors.join('\n'), re);
  };
  const { gainDb: _gainDb, ...noGain } = goodEntry();
  bad(noGain, /gainDb/);
  bad(goodEntry({ song: 'C' }), /song/);
  bad(goodEntry({ dryWet: 'damp' }), /dryWet/);
  bad(goodEntry({ lengthSamples: 604799 }), /lengthSamples/);
  bad(goodEntry({ peakDbfs: NaN }), /peakDbfs/);
  bad(goodEntry({ barsConfirmed: 'yes' }), /barsConfirmed/);
  bad(goodEntry({ bars: 0 }), /bars/);
});

test('validateManifest rejects non-objects, duplicate ids, and mixing tempos within one song', () => {
  assert.equal(validateManifest(null).valid, false);
  assert.equal(validateManifest({ stems: 'x' }).valid, false);
  const dup = validateManifest(manifestOf(goodEntry(), goodEntry()));
  assert.match(dup.errors.join('\n'), /duplicate/i);
  // Song A stem at 150 bpm would mean A and B were mixed up
  const mixed = validateManifest(
    manifestOf(
      goodEntry(),
      goodEntry({ id: 'x', file: 'x.wav', bpm: 150, lengthSamples: 564480 }),
    ),
  );
  assert.equal(mixed.valid, false);
  assert.match(mixed.errors.join('\n'), /song A/i);
});

test('song tempos are pinned: A=140, B=150; a Song A stem at 150 bpm is rejected', () => {
  assert.deepEqual({ ...SONG_BPM }, { A: 140, B: 150 });
  // every stem at the wrong tempo, so the old self-consistency check alone would pass
  const wrong = validateManifest(
    manifestOf(goodEntry({ bpm: 150, lengthSamples: 564480 })),
  );
  assert.equal(wrong.valid, false);
  assert.match(wrong.errors.join('\n'), /pinned to 140 bpm/);
  assert.throws(
    () =>
      prepStems({
        inputDir: tmpdir(),
        outDir: join(tmpdir(), 'never-written'),
        config: {
          stems: [
            {
              id: 'a150',
              file: 'x.wav',
              song: 'A',
              bpm: 150,
              bars: 8,
              dryWet: 'dry',
              sourceSong: 'Song A',
            },
          ],
        },
      }),
    /pinned to 140 bpm/,
  );
});

// ------------------------------------------------------------------ end to end
test('prepStems: writes loops + manifest that validates; vocals flagged barsConfirmed=false; song kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-stems-'));
  const inDir = join(dir, 'in');
  const outDir = join(dir, 'out', 'audio');
  mkdirSync(inDir, { recursive: true });

  const bass = stereo((i) => 0.8 * Math.sin(i * 0.01), 604800 + 40000);
  const kick = stereo((i) => (i % 70560 < 100 ? 0.7 : 0), 70744);
  writeFileSync(join(inDir, 'bass.wav'), makeWavBuffer(bass));
  writeFileSync(join(inDir, 'kick.wav'), makeWavBuffer(kick));

  const config = {
    targetPeakDbfs: -3,
    stems: [
      {
        id: 'bass',
        file: 'bass.wav',
        song: 'A',
        bpm: 140,
        bars: 8,
        dryWet: 'unknown',
        sourceSong: 'Song A',
        wrapTail: true,
      },
      {
        id: 'kick150',
        file: 'kick.wav',
        song: 'B',
        bpm: 150,
        bars: 8,
        dryWet: 'dry',
        sourceSong: 'Song B',
        wrapTail: false,
        repeat: { unitBars: 1 },
      },
      {
        id: 'voc',
        file: 'bass.wav',
        song: 'B',
        bpm: 150,
        bars: 8,
        barsConfirmed: false,
        dryWet: 'wet',
        sourceSong: 'Song B',
        wrapTail: true,
      },
    ],
  };
  const manifest = prepStems({
    inputDir: inDir,
    outDir,
    config,
    format: 'wav',
  });

  assert.equal(validateManifest(manifest).valid, true);
  assert.ok(existsSync(join(outDir, 'manifest.json')));
  const onDisk = JSON.parse(
    readFileSync(join(outDir, 'manifest.json'), 'utf8'),
  );
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(manifest)));

  const byId = Object.fromEntries(manifest.stems.map((s) => [s.id, s]));
  assert.equal(byId.bass.lengthSamples, 604800);
  assert.equal(byId.kick150.lengthSamples, 564480);
  assert.equal(byId.voc.barsConfirmed, false);
  assert.equal(byId.bass.barsConfirmed, true);
  assert.equal(byId.bass.song, 'A');
  assert.equal(byId.kick150.song, 'B');
  for (const s of manifest.stems) {
    const wav = parseWav(readFileSync(join(outDir, s.file)));
    assert.equal(wav.channels[0].length, s.lengthSamples);
    assert.equal(wav.sampleRate, s.sampleRate);
    assert.ok(toDb(maxAbs(wav.channels)) <= -3 + 1e-6);
  }
});

test('prepStems: missing input file fails loudly; unknown input does not write a manifest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prep-stems-'));
  const outDir = join(dir, 'out');
  const config = {
    stems: [
      {
        id: 'a',
        file: 'nope.wav',
        song: 'A',
        bpm: 140,
        bars: 1,
        dryWet: 'dry',
        sourceSong: 'Song A',
        wrapTail: false,
      },
    ],
  };
  assert.throws(
    () => prepStems({ inputDir: dir, outDir, config }),
    /nope\.wav/,
  );
  assert.equal(existsSync(join(outDir, 'manifest.json')), false);
});

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;

test(
  'wavToFlac: lossless, same frame count',
  { skip: !HAS_FFMPEG && 'ffmpeg not installed' },
  () => {
    const ch = stereo((i) => 0.5 * Math.sin(i * 0.02), 5000);
    const wavBytes = encodeWav({ sampleRate: SR, channels: ch });
    const flac = wavToFlac(wavBytes);
    assert.equal(flac.subarray(0, 4).toString('latin1'), 'fLaC');
    const back = spawnSync(
      'ffmpeg',
      ['-v', 'error', '-i', 'pipe:0', '-f', 'wav', 'pipe:1'],
      { input: flac, maxBuffer: 1 << 26 },
    );
    const wav = parseWav(back.stdout);
    assert.equal(wav.channels[0].length, 5000);
    const orig = parseWav(wavBytes);
    assert.deepEqual(Array.from(wav.channels[1]), Array.from(orig.channels[1]));
  },
);
