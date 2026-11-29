/**
 * Demo presets for the bass sound-design chain (the growl builder in lesson 14.2). Each is a full,
 * sanitised BassChainParams. Levels are set so the offline render (bass-safety.test.ts) peaks a
 * little under the −1 dBFS ceiling at bass notes E1–A2, with no more than 6 dB of limiter gain
 * reduction: what you hear is the preset, not the safety limiter.
 *
 * The talking growl's vowel LFO is a quarter note at Song A's 140 bpm (2.33 Hz).
 */

import {
  type BassChainParams,
  DEFAULT_BASS_CHAIN,
  sanitizeBassChain,
} from './bass-chain-core';
import { syncedRateHz } from './synth-core';

export type BassPresetId =
  'sine' | 'fm-growl' | 'folded-growl' | 'talking-growl' | 'comb-metallic';

export interface BassPreset {
  id: BassPresetId;
  label: string;
  /** One line on what the preset demonstrates. */
  description: string;
  chain: BassChainParams;
}

export const BASS_PRESET_IDS: readonly BassPresetId[] = [
  'sine',
  'fm-growl',
  'folded-growl',
  'talking-growl',
  'comb-metallic',
];

const SONG_A_BPM = 140;
const d = DEFAULT_BASS_CHAIN;
const ON = false;
const OFF = true;
const AMP = {
  attack: 0.005,
  decay: 0,
  sustain: 1,
  release: 0.08,
  curve: 'linear' as const,
};

function preset(
  id: BassPresetId,
  label: string,
  description: string,
  chain: Partial<BassChainParams>,
): BassPreset {
  return Object.freeze({
    id,
    label,
    description,
    chain: sanitizeBassChain(chain),
  });
}

export const BASS_PRESETS: readonly BassPreset[] = Object.freeze([
  preset('sine', 'Sine', 'The bare carrier: one partial, nothing else.', {
    fm: { ...d.fm, ampEnv: AMP, levelDb: -3 },
    bypass: { fm: OFF, distortion: OFF, formant: OFF, comb: OFF, filter: OFF },
    levelDb: 0,
  }),
  preset(
    'fm-growl',
    'FM growl',
    'Ratio 1 phase modulation with feedback; the index envelope makes each note bark, then settle.',
    {
      fm: {
        ...d.fm,
        ratio: 1,
        index: 2.5,
        feedback: 0.5,
        indexEnv: {
          attack: 0.005,
          decay: 0.35,
          sustain: 0.4,
          release: 0.2,
          curve: 'exponential',
          amount: 4,
        },
        ampEnv: AMP,
        levelDb: -6,
      },
      distortion: { ...d.distortion, mode: 'soft', driveDb: 6, outputDb: -3 },
      filter: { cutoffHz: 2500, resonance: 0.25 },
      bypass: { fm: ON, distortion: ON, formant: OFF, comb: OFF, filter: ON },
      levelDb: 0,
    },
  ),
  preset(
    'folded-growl',
    'Folded growl',
    'A plain sine through a wavefolder: the fold count adds the upper harmonics, a little bias adds even ones.',
    {
      fm: { ...d.fm, ampEnv: AMP, levelDb: -3 },
      distortion: {
        ...d.distortion,
        mode: 'sineFold',
        driveDb: 0,
        folds: 2,
        bias: 0.15,
        outputDb: -4,
      },
      filter: { cutoffHz: 3500, resonance: 0.2 },
      bypass: { fm: OFF, distortion: ON, formant: OFF, comb: OFF, filter: ON },
      levelDb: -1.5,
    },
  ),
  preset(
    'talking-growl',
    'Talking growl',
    'An FM growl, driven, then a formant filter morphing u -> a -> u once per beat ("wow").',
    {
      fm: {
        ...d.fm,
        ratio: 2,
        index: 3,
        feedback: 0.3,
        indexEnv: { ...d.fm.indexEnv, amount: 0 },
        ampEnv: AMP,
        levelDb: -6,
      },
      distortion: { ...d.distortion, mode: 'soft', driveDb: 12, outputDb: 0 },
      formant: {
        ...d.formant,
        vowel: 4,
        vowelB: 0,
        morph: 0,
        lfoRateHz: syncedRateHz(SONG_A_BPM, '1/4'),
        lfoDepth: 1,
        count: 3,
        mix: 1,
        outputDb: 1,
      },
      filter: { cutoffHz: 5000, resonance: 0 },
      bypass: { fm: ON, distortion: ON, formant: ON, comb: OFF, filter: ON },
      levelDb: -1.5,
    },
  ),
  preset(
    'comb-metallic',
    'Comb metallic',
    'A bright FM tone through a resonant feedback comb: a fixed metallic pitch rings over every note.',
    {
      fm: {
        ...d.fm,
        ratio: 1,
        index: 2,
        feedback: 0.2,
        ampEnv: AMP,
        levelDb: -6,
      },
      distortion: { ...d.distortion, mode: 'soft', driveDb: 6, outputDb: 0 },
      comb: {
        mode: 'feedback',
        frequencyHz: 330,
        feedback: 0.85,
        damping: 0.25,
        mix: 0.8,
        outputDb: 6,
      },
      filter: { cutoffHz: 6000, resonance: 0 },
      bypass: { fm: ON, distortion: ON, formant: OFF, comb: ON, filter: ON },
      levelDb: -1.5,
    },
  ),
]);

export function bassPreset(id: BassPresetId): BassPreset {
  const p = BASS_PRESETS.find((x) => x.id === id);
  if (!p) throw new RangeError(`unknown bass preset ${String(id)}`);
  return p;
}
