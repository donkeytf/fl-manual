// Safety check for every multiband demo preset (spec.md section 5: "Break it" presets must
// not exceed the −1 dBFS ceiling) and the song rule (section 6: Song A only here).
//
// Every preset of every demo, plus each demo's initial settings, is rendered OFFLINE through
// the real LR4 band split (bands-core), compressor core per band, solo/mute mask, loudness
// match and limiter core, in the order the session builds (see safety-render.ts). The
// output sample peak must be <= −1 dBFS.
//
// Two input sources:
//  - synthetic (always runs): full-scale noise bursts and square waves scaled to each
//    stem's manifest peak, summed for the three-stem mix, for every source the demo offers;
//  - real (only when public/audio/*.flac exist and ffmpeg is on PATH): the owner's Song A
//    loops, for each preset's effective source.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Manifest } from '../../audio/manifest';
import { dbToGain } from '../../audio/db';
import {
  CEILING_LINEAR,
  type Channels,
  parseWav16,
  syntheticStem,
} from '../compression/safety-render';
import { DEMO_CONFIGS, type DemoId } from './demos';
import {
  MB_STEMS,
  type MbSettings,
  type SourceId,
  applyPatch,
  defaultSettings,
  sourceStems,
} from './model';
import { processBands } from '../../audio/bands-core';
import { processMultiband, renderMultiband, sumStems } from './safety-render';

const root = resolve(__dirname, '../../..');
const audioDir = resolve(root, 'public/audio');
const manifest = JSON.parse(
  readFileSync(resolve(audioDir, 'manifest.json'), 'utf8'),
) as Manifest;
const stemInfo = (id: string) => {
  const s = manifest.stems.find((x) => x.id === id);
  if (!s) throw new Error(`stem ${id} missing from the manifest`);
  return s;
};
const songOf = (id: string) => stemInfo(id).song;

const SECONDS = 2;
/** Length of the real loops decoded for the checks below, s. */
const REAL_SECONDS = 14; // the whole 8-bar loop (13.7 s)

interface Case {
  name: string;
  breakIt: boolean;
  settings: MbSettings;
  effective: SourceId;
  sources: SourceId[];
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const demo of Object.keys(DEMO_CONFIGS) as DemoId[]) {
    const cfg = DEMO_CONFIGS[demo];
    const base = applyPatch(defaultSettings(), cfg.initial);
    out.push({
      name: `${demo} / (initial)`,
      breakIt: false,
      settings: base,
      effective: cfg.source,
      sources: cfg.sources,
    });
    for (const p of cfg.presets) {
      const sources = [
        ...new Set([...(p.source ? [p.source] : []), ...cfg.sources]),
      ];
      out.push({
        name: `${demo} / ${p.id}`,
        breakIt: p.kind === 'break-it',
        settings: applyPatch(base, p.patch),
        effective: p.source ?? cfg.source,
        sources,
      });
    }
  }
  return out;
}

const ALL = cases();

const synthCache = new Map<string, Channels>();
function synth(id: string): Channels {
  let c = synthCache.get(id);
  if (!c) {
    const info = stemInfo(id);
    c = syntheticStem(info.peakDbfs, info.sampleRate, SECONDS, id.length);
    synthCache.set(id, c);
  }
  return c;
}

function scaled(id: string, chs: Channels): Channels {
  const g = dbToGain(stemInfo(id).gainDb);
  return g === 1 ? chs : chs.map((c) => Float32Array.from(c, (v) => v * g));
}

function stemsFor(
  source: SourceId,
  load: (id: string) => Channels,
): Channels[] {
  return sourceStems(source, songOf).map((id) => scaled(id, load(id)));
}

describe('Song A only', () => {
  it('every stem the lesson can play is a Song A stem in the manifest', () => {
    for (const id of Object.keys(MB_STEMS)) {
      expect(songOf(id), id).toBe('A');
      expect(stemInfo(id).bpm).toBe(140);
    }
    for (const c of ALL)
      for (const s of c.sources)
        expect(() => sourceStems(s, songOf)).not.toThrow();
  });
});

describe('the offline chain itself', () => {
  it('with no compression and every band on, the split-and-sum keeps the level', () => {
    const sr = 44100;
    const n = sr;
    const sine = Float32Array.from(
      { length: n },
      (_, i) => Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.5,
    );
    const s = applyPatch(defaultSettings(), { everywhere: { ratio: 1 } });
    const y = processMultiband(sr, s, [sine, sine]);
    let peak = 0;
    for (let i = n / 2; i < n; i++) peak = Math.max(peak, Math.abs(y[0][i]));
    expect(20 * Math.log10(peak / 0.5)).toBeCloseTo(0, 1);
  });

  it('sums stems sample by sample', () => {
    const a: Channels = [Float32Array.of(0.1, 0.2), Float32Array.of(0, 0)];
    const b: Channels = [Float32Array.of(0.3, -0.2), Float32Array.of(1, 1)];
    const s = sumStems([a, b]);
    expect([...s[0]].map((v) => +v.toFixed(6))).toEqual([0.4, 0]);
    expect([...s[1]]).toEqual([1, 1]);
  });
});

describe('every preset stays at or under −1 dBFS (synthetic worst-case stems)', () => {
  it.each(ALL.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    for (const s of c.sources) {
      const r = renderMultiband({
        sampleRate: 44100,
        settings: c.settings,
        stems: stemsFor(s, synth),
      });
      expect(r.outputPeak, `${c.name} on ${s}`).toBeLessThanOrEqual(
        CEILING_LINEAR,
      );
      expect(r.limiterPreClampPeakDb).toBeLessThanOrEqual(-1 + 1e-6);
    }
  });

  it('survives the extreme corner (+24 dB makeup on every band, +24 dB match)', () => {
    const settings = applyPatch(defaultSettings(), {
      everywhere: { ratio: 1, makeupDb: 24 },
      matching: false,
    });
    for (const mode of ['multi', 'single'] as const) {
      const r = renderMultiband({
        sampleRate: 44100,
        settings: { ...settings, mode },
        stems: stemsFor('mix', synth),
        matchOverrideDb: 24,
      });
      expect(r.outputPeak).toBeLessThanOrEqual(CEILING_LINEAR);
      expect(r.preLimiterPeakDb).toBeGreaterThan(20); // the limiter is the only guard
    }
  });
});

const flacPath = (id: string) => resolve(audioDir, stemInfo(id).file);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const realAvailable =
  hasFfmpeg && Object.keys(MB_STEMS).every((id) => existsSync(flacPath(id)));
const realCache = new Map<string, Channels>();
function real(id: string): Channels {
  let c = realCache.get(id);
  if (!c) {
    const r = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        flacPath(id),
        '-t',
        String(REAL_SECONDS),
        '-c:a',
        'pcm_s16le',
        '-f',
        'wav',
        'pipe:1',
      ],
      { maxBuffer: 1 << 28 },
    );
    if (r.status !== 0) throw new Error(`ffmpeg failed on ${id}`);
    c = parseWav16(new Uint8Array(r.stdout)).channels;
    realCache.set(id, c);
  }
  return c;
}

describe.runIf(realAvailable)(
  'every preset stays at or under −1 dBFS (the real Song A loops)',
  () => {
    it.each(ALL.map((c) => [c.name, c] as const))('%s', (_n, c) => {
      const r = renderMultiband({
        sampleRate: 44100,
        settings: c.settings,
        // the first 4 s keep the preset sweep fast; the level check uses the whole loop
        stems: stemsFor(c.effective, (id) =>
          real(id).map((ch) => ch.subarray(0, 4 * 44100)),
        ),
      });
      expect(r.outputPeak, c.name).toBeLessThanOrEqual(CEILING_LINEAR);
    });
  },
);

describe.runIf(realAvailable)(
  'band peak levels quoted in the lesson (section 3 deep dive)',
  () => {
    it('the mix peaks near −3 dBFS in the low band and near −5 dBFS in the mid and high bands', () => {
      const mix = sumStems(stemsFor('mix', real));
      const peaks = [0, 0, 0];
      for (const ch of mix)
        processBands([150, 2500], 44100, ch).forEach((b, k) => {
          for (const v of b) peaks[k] = Math.max(peaks[k], Math.abs(v));
        });
      const db = peaks.map((p) => 20 * Math.log10(p));
      expect(db[0]).toBeGreaterThan(-4);
      expect(db[0]).toBeLessThan(-2);
      for (const k of [1, 2]) {
        expect(db[k], `band ${k}`).toBeGreaterThan(-6.5);
        expect(db[k], `band ${k}`).toBeLessThan(-4);
      }
    });
  },
);
