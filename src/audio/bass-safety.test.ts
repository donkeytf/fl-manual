// Safety check for the bass sound-design demo presets (spec.md section 5: no demo may exceed
// the −1 dBFS ceiling), modelled on vocal-chain-safety.test.ts.
//
// Each preset is rendered OFFLINE through the same cores the worklets run (bass-render.ts):
// FM operator pair -> distortion -> formant -> comb -> low-pass -> level -> BrickwallLimiter,
// in 128-sample blocks, at four bass notes and with the note held then released. The output
// sample peak must be <= −1 dBFS. No preset may lean on the limiter by more than
// MAX_LIMITER_GR_DB: the sound must be the preset, not the safety limiter. Every preset's
// pre-limiter peak and limiter gain reduction is logged.
import { describe, expect, it } from 'vitest';
import {
  type BassChainParams,
  DEFAULT_BASS_CHAIN,
  sanitizeBassChain,
} from './bass-chain-core';
import type { CombMode } from './bass-comb-core';
import type { DistortionMode } from './bass-distortion-core';
import { BASS_PRESETS, BASS_PRESET_IDS, bassPreset } from './bass-presets';
import {
  type BassEffectStageId,
  measureStageTrimDb,
  renderBassChain,
} from './bass-render';
import { SAFETY_CEILING_DB } from './limiter-core';
import { midiToHz } from './synth-core';

const FS = 44100;
const MAX_LIMITER_GR_DB = 6;
const EPS_DB = 1e-6;
/** E1, A1, E2, A2: the range a bass growl lives in. */
const NOTES = [28, 33, 40, 45].map((m) => midiToHz(m));

describe('bass presets', () => {
  it('are the five demo presets, in order', () => {
    expect(BASS_PRESET_IDS).toEqual([
      'sine',
      'fm-growl',
      'folded-growl',
      'talking-growl',
      'comb-metallic',
    ]);
    expect(BASS_PRESETS.map((p) => p.id)).toEqual(BASS_PRESET_IDS);
  });

  it('are already sanitised (applying a preset never relies on clamping)', () => {
    for (const p of BASS_PRESETS)
      expect(sanitizeBassChain(p.chain)).toEqual(p.chain);
  });

  it('"sine" is the bare carrier: FM bypassed and every effect bypassed', () => {
    const s = bassPreset('sine').chain;
    expect(s.bypass).toEqual({
      fm: true,
      distortion: true,
      formant: true,
      comb: true,
      filter: true,
    });
  });

  it('each growl preset switches on the block it is named after', () => {
    expect(bassPreset('fm-growl').chain.bypass.fm).toBe(false);
    expect(bassPreset('folded-growl').chain.bypass.distortion).toBe(false);
    expect(['sineFold', 'triangleFold']).toContain(
      bassPreset('folded-growl').chain.distortion.mode,
    );
    const talk = bassPreset('talking-growl').chain;
    expect(talk.bypass.formant).toBe(false);
    expect(talk.formant.lfoDepth).toBeGreaterThan(0);
    expect(bassPreset('comb-metallic').chain.bypass.comb).toBe(false);
  });
});

describe('bass preset safety: offline render through the limiter', () => {
  const rows: string[] = [];
  const cases = BASS_PRESETS.flatMap((p) =>
    NOTES.map((hz) => [`${p.id} @ ${hz.toFixed(1)} Hz`, p.id, hz] as const),
  );

  it.each(cases)(
    '%s stays at or under −1 dBFS, limiter GR ≤ 6 dB',
    (name, id, hz) => {
      const r = renderBassChain({
        sampleRate: FS,
        chain: bassPreset(id).chain,
        noteHz: hz,
        holdSeconds: 2,
        tailSeconds: 1,
      });
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
      expect(r.nonFiniteSamples).toBe(0);
      expect(Number.isFinite(r.preLimiterPeakDb)).toBe(true);
      expect(r.preLimiterPeakDb).toBeGreaterThan(-30); // audible, not silent
      expect(-r.limiterGrDb, `${name}: limiter GR`).toBeLessThanOrEqual(
        MAX_LIMITER_GR_DB,
      );
      rows.push(
        `${name.padEnd(28)} pre-limiter ${r.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  limiter ${r.limiterGrDb.toFixed(1).padStart(5)} dB  out ${r.outputPeakDb.toFixed(2).padStart(6)} dBFS`,
      );
    },
  );

  // Every block on at its most extreme settings, in several flavours, at 44.1 and 48 kHz.
  const extreme = (
    mode: DistortionMode,
    comb: CombMode,
    feedback: number,
  ): BassChainParams =>
    sanitizeBassChain({
      ...DEFAULT_BASS_CHAIN,
      levelDb: 12,
      bypass: {
        fm: false,
        distortion: false,
        formant: false,
        comb: false,
        filter: false,
      },
      fm: { ...DEFAULT_BASS_CHAIN.fm, index: 99, feedback: 99, levelDb: 99 },
      distortion: {
        ...DEFAULT_BASS_CHAIN.distortion,
        mode,
        driveDb: 99,
        bias: 0.9,
        folds: 99,
        bits: 1,
        downsampleHz: 2000,
        outputDb: 99,
      },
      formant: {
        ...DEFAULT_BASS_CHAIN.formant,
        outputDb: 99,
        lfoRateHz: 99,
        lfoDepth: 1,
      },
      comb: {
        ...DEFAULT_BASS_CHAIN.comb,
        mode: comb,
        feedback,
        damping: 0,
        outputDb: 99,
      },
      filter: { cutoffHz: 2000, resonance: 1 },
    });
  const worst = [44100, 48000].flatMap((fs) =>
    (
      [
        ['hard', 'feedback', 1],
        ['triangleFold', 'feedback', -1],
        ['sineFold', 'feedforward', 1],
        ['crush', 'feedforward', -1],
        ['soft', 'feedback', -1],
      ] as const
    ).map(
      ([mode, comb, g]) =>
        [
          `${mode} + ${comb} comb g ${g > 0 ? '+' : '−'} @ ${fs} Hz`,
          mode,
          comb,
          g,
          fs,
        ] as const,
    ),
  );

  it.each(worst)(
    'worst case %s: finite before the limiter, capped at −1 dBFS after it',
    (_name, mode, comb, g, fs) => {
      const r = renderBassChain({
        sampleRate: fs,
        chain: extreme(mode, comb, g),
        noteHz: 55,
        holdSeconds: 1,
        tailSeconds: 0.5,
      });
      // the limiter maps NaN/∞ to silence, so check the pre-limiter signal itself
      expect(r.nonFiniteSamples).toBe(0);
      expect(Number.isFinite(r.preLimiterPeakDb)).toBe(true);
      expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
    },
  );

  // Matched bypass: a bypassed stage plays its input at the measured trim (up to ±24 dB). For
  // every stage a preset switches on, measure the trim the graph would settle on (A1, 3 s), then
  // render that stage bypassed with the trim at every note.
  const EFFECTS: BassEffectStageId[] = [
    'distortion',
    'formant',
    'comb',
    'filter',
  ];
  const trimmed = BASS_PRESETS.flatMap((p) =>
    EFFECTS.filter((id) => !p.chain.bypass[id]).map((id) => {
      const trimDb = measureStageTrimDb(
        {
          sampleRate: FS,
          chain: p.chain,
          noteHz: midiToHz(33),
          holdSeconds: 3,
          tailSeconds: 0.5,
        },
        id,
      );
      return [`${p.id}, ${id} bypassed (matched)`, p.id, id, trimDb] as const;
    }),
  );
  const trimRows: string[] = [];

  it.each(trimmed)(
    '%s: ≤ −1 dBFS, limiter GR ≤ 6 dB',
    (name, presetId, id, trimDb) => {
      expect(trimDb, `${name}: trim measured`).not.toBeNull();
      const chain = bassPreset(presetId).chain;
      for (const hz of NOTES) {
        const r = renderBassChain({
          sampleRate: FS,
          chain: { ...chain, bypass: { ...chain.bypass, [id]: true } },
          noteHz: hz,
          holdSeconds: 2,
          tailSeconds: 1,
          bypassTrimsDb: { [id]: trimDb! },
        });
        expect(r.nonFiniteSamples).toBe(0);
        expect(r.outputPeakDb).toBeLessThanOrEqual(SAFETY_CEILING_DB + EPS_DB);
        expect(
          -r.limiterGrDb,
          `${name} @ ${hz.toFixed(1)} Hz: limiter GR`,
        ).toBeLessThanOrEqual(MAX_LIMITER_GR_DB);
        trimRows.push(
          `${`${name} @ ${hz.toFixed(1)} Hz`.padEnd(50)} trim ${trimDb!.toFixed(1).padStart(6)} dB  pre-limiter ${r.preLimiterPeakDb.toFixed(1).padStart(6)} dBFS  limiter ${r.limiterGrDb.toFixed(1).padStart(5)} dB`,
        );
      }
    },
  );

  it('logs the matched-bypass renders', () => {
    console.log(
      `bass presets, matched bypass (offline render):\n${trimRows.join('\n')}`,
    );
    expect(trimRows.length).toBe(trimmed.length * NOTES.length);
  });

  it('logs every preset', () => {
    console.log(`bass presets (offline render):\n${rows.join('\n')}`);
    expect(rows.length).toBe(cases.length);
  });
});
