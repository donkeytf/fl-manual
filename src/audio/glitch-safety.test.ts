// Safety check for the glitch and granular demo presets (spec.md section 5: no demo may exceed
// the −1 dBFS ceiling), modelled on vocal-chain-safety.test.ts and bass-safety.test.ts.
//
// Each preset is rendered OFFLINE through the same cores the worklets run (glitch-render.ts):
// stutter -> reverse -> tape -> shuffle -> granular -> crush -> level -> BrickwallLimiter, in
// 128-sample blocks on the absolute frame clock.
//
// Inputs:
//  - synthetic (always runs, so CI covers it): full-scale noise bursts and square waves scaled to
//    the synths stem's manifest peak, at 140 bpm;
//  - real (when public/audio/synths_140_wet.flac exists and ffmpeg is on PATH): Song A's synths
//    stem, all 8 bars. Song A only: nothing from Song B is ever loaded here.
//
// The output sample peak must be ≤ −1 dBFS, and no preset may lean on the limiter by more than
// MAX_LIMITER_GR_DB on the real stem. Every preset's pre-limiter peak and limiter GR is logged.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Channels,
  parseWav16,
  syntheticStem,
} from '../components/compression/safety-render';
import { DEFAULT_GLITCH_CHAIN, sanitizeGlitchChain } from './glitch-chain-core';
import {
  GLITCH_PRESETS,
  GLITCH_PRESET_IDS,
  glitchPreset,
} from './glitch-presets';
import { renderGlitchChain } from './glitch-render';
import { parsePattern } from './glitch-sequencer-core';
import { SAFETY_CEILING_DB } from './limiter-core';
import type { Manifest } from './manifest';

const FS = 44100;
const MAX_LIMITER_GR_DB = 6;
const EPS_DB = 1e-6;
const STEM = 'synths_140_wet';

const audioDir = resolve(__dirname, '../../public/audio');
const manifest = JSON.parse(
  readFileSync(resolve(audioDir, 'manifest.json'), 'utf8'),
) as Manifest;
const stemInfo = manifest.stems.find((s) => s.id === STEM);
const flac = resolve(audioDir, `${STEM}.flac`);
const realAvailable =
  spawnSync('ffmpeg', ['-version']).status === 0 && existsSync(flac);

let realCache: Channels | null = null;
function realStem(): Channels {
  if (!realCache) {
    const r = spawnSync(
      'ffmpeg',
      ['-v', 'error', '-i', flac, '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'],
      { maxBuffer: 1 << 28 },
    );
    if (r.status !== 0) throw new Error(`ffmpeg failed on ${STEM}`);
    realCache = parseWav16(new Uint8Array(r.stdout)).channels;
  }
  return realCache;
}

describe('glitch presets', () => {
  it('are the six demo presets, in order', () => {
    expect(GLITCH_PRESET_IDS).toEqual([
      'stutter-roll',
      'tape-stop',
      'shuffle',
      'granular-cloud',
      'frozen-grain-pad',
      'everything-glitch',
    ]);
    expect(GLITCH_PRESETS.map((p) => p.id)).toEqual(GLITCH_PRESET_IDS);
  });

  it('are already sanitised, at 140 bpm', () => {
    for (const p of GLITCH_PRESETS) {
      expect(sanitizeGlitchChain(p.chain)).toEqual(p.chain);
      expect(p.chain.bpm).toBe(140);
    }
  });

  it('each switches on the stage it is named after', () => {
    expect(glitchPreset('stutter-roll').chain.bypass.stutter).toBe(false);
    expect(glitchPreset('tape-stop').chain.bypass.tape).toBe(false);
    expect(glitchPreset('shuffle').chain.bypass.shuffle).toBe(false);
    expect(glitchPreset('granular-cloud').chain.granular.mode).toBe('cloud');
    const pad = glitchPreset('frozen-grain-pad').chain;
    expect(pad.bypass.granular).toBe(false);
    expect(pad.pattern.every((s) => s.fx === 'freeze')).toBe(true);
    expect(
      Object.values(glitchPreset('everything-glitch').chain.bypass),
    ).toEqual([false, false, false, false, false, false]);
  });
});

describe('glitch safety: the song rule', () => {
  it('the material is Song A’s synths stem, 140 bpm, 8 bars at 44.1 kHz', () => {
    expect(stemInfo).toMatchObject({
      song: 'A',
      bpm: 140,
      bars: 8,
      sampleRate: FS,
      lengthSamples: 604800,
    });
  });
});

describe('glitch safety: synthetic worst case (always runs)', () => {
  const synth = syntheticStem(
    stemInfo?.peakDbfs ?? -6,
    FS,
    ((2 * 60) / 140) * 4,
    3,
  );

  it.each(GLITCH_PRESET_IDS)('%s stays at or under −1 dBFS', (id) => {
    const r = renderGlitchChain({
      sampleRate: FS,
      chain: glitchPreset(id).chain,
      input: synth,
      originFrame: 4410,
    });
    expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
  });

  it('worst case: every stage on, at its loudest settings, full-scale input, is capped at −1 dBFS', () => {
    const loud = syntheticStem(0, FS, ((2 * 60) / 140) * 4, 9);
    const r = renderGlitchChain({
      sampleRate: FS,
      chain: sanitizeGlitchChain({
        ...DEFAULT_GLITCH_CHAIN,
        levelDb: 99,
        pattern: parsePattern(
          's:1/64 s:1/64 r:1/64 r:1/64 x x t t u u f f s s f f',
        ),
        stutter: { division: '1/64', repeats: 0, pitchStepSt: 12, decayDb: 0 },
        granular: {
          ...DEFAULT_GLITCH_CHAIN.granular,
          mode: 'steps',
          sizeMs: 500,
          density: 400,
          sprayMs: 0,
          outputDb: 99,
        },
        crush: { bits: 1, downsampleHz: 50 },
        bypass: {
          stutter: false,
          reverse: false,
          tape: false,
          shuffle: false,
          granular: false,
          crush: false,
        },
      }),
      input: loud,
    });
    expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
  });
});

describe.skipIf(!realAvailable)(
  'glitch safety: real Song A synths stem',
  () => {
    const rows: string[] = [];
    it.each(GLITCH_PRESET_IDS)(
      '%s: ≤ −1 dBFS, limiter GR ≤ 6 dB',
      (id) => {
        const r = renderGlitchChain({
          sampleRate: FS,
          chain: glitchPreset(id).chain,
          input: realStem(),
        });
        expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
        expect(r.preLimiterPeakDb).toBeGreaterThan(-30); // audible
        expect(-r.limiterGrDb, `${id}: limiter GR`).toBeLessThanOrEqual(
          MAX_LIMITER_GR_DB,
        );
        rows.push(
          `${id.padEnd(20)} pre-limiter ${r.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  limiter ${r.limiterGrDb.toFixed(1).padStart(5)} dB  out ${r.outputPeakDb.toFixed(2).padStart(6)} dBFS  rms ${r.rmsDb.toFixed(1).padStart(6)} dBFS`,
        );
      },
      120000,
    );
    it('logs every preset', () => {
      const dry = renderGlitchChain({
        sampleRate: FS,
        chain: DEFAULT_GLITCH_CHAIN as never,
        input: realStem(),
      });
      console.log(
        `glitch presets (offline render, Song A synths stem, 8 bars):\n${`(dry)`.padEnd(20)} pre-limiter ${dry.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  rms ${dry.rmsDb.toFixed(1)} dBFS\n${rows.join('\n')}`,
      );
      expect(rows.length).toBe(GLITCH_PRESET_IDS.length);
    }, 60000);
  },
);
