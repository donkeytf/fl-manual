// Safety check for every vocal chain demo preset (spec.md section 5: "Break it" presets must
// not exceed the −1 dBFS ceiling), mirroring the compression and multiband safety tests.
//
// Every preset of every demo, plus each demo's starting settings, is rendered OFFLINE
// through the real cores in the order the session builds them (safety-render.ts): the
// inserts in the preset's order, the ducked reverb and delay sends, the optional kick, the
// loudness match and the limiter. The output sample peak must be <= −1 dBFS.
//
// Inputs:
//  - synthetic (always runs, so CI covers it): full-scale noise bursts and square waves
//    scaled to the vocal's (and kick's) manifest peak;
//  - real (when public/audio/*.flac exist and ffmpeg is on PATH): Song B's dry lead vocal,
//    with and without Song B's kick for the demos that offer the backing.
//
// Each break-it preset's pre-limiter peak and limiter gain reduction is logged, and no
// preset may lean on the limiter by more than MAX_LIMITER_GR_DB on the real stems: the
// lesson's point must be what you hear, not the safety limiter.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Manifest } from '../../audio/manifest';
import { SAFETY_CEILING_DB } from '../../audio/limiter-core';
import {
  type Channels,
  parseWav16,
  syntheticStem,
} from '../compression/safety-render';
import { DEMO_CONFIGS, type DemoId, initialSettings } from './demos';
import {
  BACKING_STEM,
  type ChainSettings,
  VOCAL_STEM,
  applySettings,
  presetSettings,
} from './model';
import { renderVocalChain } from './safety-render';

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
const FS = 44100;
/** Most limiter gain reduction a preset may cause on the real stems, dB. */
const MAX_LIMITER_GR_DB = 6;
/** Float rounding allowance on the ceiling (the limiter's own tests are exact in float32). */
const EPS_DB = 1e-6;

interface Case {
  name: string;
  breakIt: boolean;
  settings: ChainSettings;
  backingOption: boolean;
}

const CASES: Case[] = (Object.keys(DEMO_CONFIGS) as DemoId[]).flatMap(
  (demo) => {
    const cfg = DEMO_CONFIGS[demo];
    const init = initialSettings(demo);
    return [
      {
        name: `${demo} / (initial)`,
        breakIt: false,
        settings: init,
        backingOption: cfg.backingOption,
      },
      ...cfg.presets.map((p) => ({
        name: `${demo} / ${p.id}`,
        breakIt: p.kind === 'break-it',
        settings: presetSettings(init, p),
        backingOption: cfg.backingOption,
      })),
    ];
  },
);

function variants(c: Case): [string, ChainSettings, boolean][] {
  const out: [string, ChainSettings, boolean][] = [
    [c.name, applySettings(c.settings, { backing: false }), false],
  ];
  if (c.backingOption)
    out.push([
      `${c.name} + kick`,
      applySettings(c.settings, { backing: true }),
      true,
    ]);
  return out;
}

const flacPath = (id: string) => resolve(audioDir, `${id}.flac`);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const realAvailable =
  hasFfmpeg &&
  [VOCAL_STEM, BACKING_STEM].every((id) => existsSync(flacPath(id)));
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
const synth = (id: string) =>
  syntheticStem(stemInfo(id).peakDbfs, FS, 3, id.length);

describe('vocal chain safety: the song rule', () => {
  it('the lesson stems are Song B, 44.1 kHz, the same length', () => {
    const v = stemInfo(VOCAL_STEM);
    const k = stemInfo(BACKING_STEM);
    expect([v.song, k.song]).toEqual(['B', 'B']);
    expect(v.lengthSamples).toBe(k.lengthSamples);
    expect(v.sampleRate).toBe(FS);
  });
});

describe('vocal chain safety: synthetic worst case (always runs)', () => {
  it.each(CASES.flatMap(variants).map((v) => [v[0], v]))(
    '%s stays at or under −1 dBFS',
    (_name, [, settings, kick]) => {
      const r = renderVocalChain({
        sampleRate: FS,
        settings,
        vocal: synth(VOCAL_STEM),
        kick: kick ? synth(BACKING_STEM) : undefined,
      });
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
    },
  );
});

describe.skipIf(!realAvailable)('vocal chain safety: real Song B stems', () => {
  const rows: string[] = [];
  it.each(CASES.flatMap(variants).map((v) => [v[0], v]))(
    '%s',
    (name, [, settings, kick]) => {
      const r = renderVocalChain({
        sampleRate: FS,
        settings,
        vocal: real(VOCAL_STEM),
        kick: kick ? real(BACKING_STEM) : undefined,
      });
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
      expect(Number.isFinite(r.preLimiterPeakDb)).toBe(true);
      expect(-r.limiterGrDb, `${name}: limiter GR`).toBeLessThanOrEqual(
        MAX_LIMITER_GR_DB,
      );
      const c = CASES.find((x) => name.startsWith(x.name));
      if (c?.breakIt)
        rows.push(
          `${name.padEnd(44)} pre-limiter ${r.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  limiter ${r.limiterGrDb.toFixed(1).padStart(5)} dB  match ${r.matchGainDb.toFixed(1).padStart(5)} dB`,
        );
    },
    60000,
  );
  it('logs the break-it presets', () => {
    console.log(
      `vocal chain break-it presets (real stems):\n${rows.join('\n')}`,
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
