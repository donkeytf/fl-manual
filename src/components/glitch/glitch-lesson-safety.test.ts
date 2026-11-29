// Safety check for every glitch-lesson preset (spec.md section 5: no demo may exceed the −1 dBFS
// ceiling), modelled on vocal-chain-safety.test.ts.
//
// Every preset of every demo is rendered OFFLINE through the real cores in the order the session
// builds them (safety-render.ts): the 14.3 glitch chain, the placement stage in layer mode, the
// loudness-match gain the engine can settle on (worst case over measurement starts) and the real
// limiter, on both sources, with matching on and off. The output sample peak must be ≤ −1 dBFS.
//
// Sources:
//  - the resampled growl (always runs): one bar of the 14.2 talking growl, bounced offline on the
//    real bass cores with no matched-bypass trims, looped four times;
//  - synthetic (always runs, so CI covers the synths path): full-scale noise bursts and square
//    waves scaled to the synths stem's manifest peak;
//  - real (when public/audio/synths_140_wet.flac exists and ffmpeg is on PATH): Song A's synths
//    stem, all 8 bars. Song A only: nothing from Song B is ever loaded here.
//
// No preset may lean on the limiter by more than MAX_LIMITER_GR_DB on the real material.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SAFETY_CEILING_DB } from '../../audio/limiter-core';
import type { Manifest } from '../../audio/manifest';
import {
  type Channels,
  parseWav16,
  syntheticStem,
} from '../compression/safety-render';
import { DEMO_CONFIGS, DEMO_IDS, lessonPresets } from './demos';
import { renderGrowlLoop } from './growl-source';
import {
  type GlitchSettings,
  type LessonPreset,
  SYNTHS_STEM,
  type SourceId,
  presetSettings,
} from './model';
import { renderLesson, tile } from './safety-render';

const FS = 44100;
const MAX_LIMITER_GR_DB = 6;
const EPS_DB = 1e-6;

const audioDir = resolve(__dirname, '../../../public/audio');
const manifest = JSON.parse(
  readFileSync(resolve(audioDir, 'manifest.json'), 'utf8'),
) as Manifest;
const synthsInfo = manifest.stems.find((s) => s.id === SYNTHS_STEM);
const flac = resolve(audioDir, `${SYNTHS_STEM}.flac`);
const realAvailable =
  spawnSync('ffmpeg', ['-version']).status === 0 && existsSync(flac);

let realCache: Channels | null = null;
function realSynths(): Channels {
  if (!realCache) {
    const r = spawnSync(
      'ffmpeg',
      ['-v', 'error', '-i', flac, '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'],
      { maxBuffer: 1 << 28 },
    );
    if (r.status !== 0) throw new Error(`ffmpeg failed on ${SYNTHS_STEM}`);
    realCache = parseWav16(new Uint8Array(r.stdout)).channels;
  }
  return realCache;
}
let growlCache: Channels | null = null;
const growl = (): Channels => (growlCache ??= tile([renderGrowlLoop()], 4));
const synthetic = () => syntheticStem(synthsInfo?.peakDbfs ?? -6, FS, 6, 3);

const PRESETS = lessonPresets();

function settingsFor(
  p: LessonPreset,
  source: SourceId,
  matching: boolean,
): GlitchSettings {
  return { ...presetSettings(p, { source, matching }), source };
}

const CASES = PRESETS.flatMap((p) =>
  [true, false].map(
    (m) => [`${p.id} (matching ${m ? 'on' : 'off'})`, p, m] as const,
  ),
);

describe('glitch lesson presets', () => {
  it('the song rule: the synths source is Song A at 140 bpm, 44.1 kHz', () => {
    expect(synthsInfo?.song).toBe('A');
    expect(synthsInfo?.bpm).toBe(140);
    expect(synthsInfo?.sampleRate).toBe(FS);
  });

  it('every preset runs at 140 bpm, and ids are unique', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const p of PRESETS) expect(p.chain.bpm).toBe(140);
  });

  it('every demo has presets', () => {
    for (const id of DEMO_IDS)
      expect(DEMO_CONFIGS[id].presets.length).toBeGreaterThan(0);
  });
});

describe('glitch lesson safety: resampled growl (always runs)', () => {
  const rows: string[] = [];
  it.each(CASES)(
    '%s',
    (name, p, matching) => {
      const r = renderLesson({
        sampleRate: FS,
        settings: settingsFor(p, 'growl', matching),
        source: growl(),
      });
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
      expect(-r.limiterGrDb, `${name}: limiter GR`).toBeLessThanOrEqual(
        MAX_LIMITER_GR_DB,
      );
      rows.push(
        `${name.padEnd(44)} pre-limiter ${r.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  limiter ${r.limiterGrDb.toFixed(1).padStart(5)} dB  match ${r.matchGainDb.toFixed(1).padStart(5)} dB`,
      );
    },
    60000,
  );
  it('logs the renders', () => {
    console.log(`glitch lesson presets (resampled growl):\n${rows.join('\n')}`);
    expect(rows.length).toBe(CASES.length);
  });
});

describe('glitch lesson safety: synthetic worst case (always runs)', () => {
  it.each(CASES)(
    '%s stays at or under −1 dBFS',
    (_name, p, matching) => {
      const r = renderLesson({
        sampleRate: FS,
        settings: settingsFor(p, 'synths', matching),
        source: synthetic(),
      });
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
    },
    60000,
  );
});

describe.skipIf(!realAvailable)(
  'glitch lesson safety: real Song A synths stem',
  () => {
    const rows: string[] = [];
    it.each(CASES)(
      '%s',
      (name, p, matching) => {
        const r = renderLesson({
          sampleRate: FS,
          settings: settingsFor(p, 'synths', matching),
          source: realSynths(),
        });
        expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
        expect(-r.limiterGrDb, `${name}: limiter GR`).toBeLessThanOrEqual(
          MAX_LIMITER_GR_DB,
        );
        rows.push(
          `${name.padEnd(44)} pre-limiter ${r.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  limiter ${r.limiterGrDb.toFixed(1).padStart(5)} dB  match ${r.matchGainDb.toFixed(1).padStart(5)} dB`,
        );
      },
      120000,
    );
    it('logs the renders', () => {
      console.log(`glitch lesson presets (Song A synths):\n${rows.join('\n')}`);
      expect(rows.length).toBe(CASES.length);
    });
  },
);
