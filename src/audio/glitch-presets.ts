/**
 * Demo presets for the glitch and granular chain (lesson 14.4), all at Song A's 140 bpm. Each is a
 * full, sanitised GlitchChainParams. Levels are set so the offline render of Song A's synths stem
 * (glitch-safety.test.ts) stays under the −1 dBFS ceiling with at most 6 dB of limiter gain
 * reduction: what you hear is the preset, not the safety limiter.
 *
 * Pattern text: one token per 1/16 step, `.` off, `s` stutter, `r` reverse, `t` tape stop,
 * `u` tape start, `x` shuffle, `f` granular freeze, optional `:division` (glitch-sequencer-core.ts).
 */

import {
  DEFAULT_GLITCH_CHAIN,
  type GlitchBypass,
  type GlitchChainParams,
  sanitizeGlitchChain,
} from './glitch-chain-core';
import { parsePattern } from './glitch-sequencer-core';

export type GlitchPresetId =
  | 'stutter-roll'
  | 'tape-stop'
  | 'shuffle'
  | 'granular-cloud'
  | 'frozen-grain-pad'
  | 'everything-glitch';

export interface GlitchPreset {
  id: GlitchPresetId;
  label: string;
  /** One line on what the preset demonstrates. */
  description: string;
  chain: GlitchChainParams;
}

export const GLITCH_PRESET_IDS: readonly GlitchPresetId[] = [
  'stutter-roll',
  'tape-stop',
  'shuffle',
  'granular-cloud',
  'frozen-grain-pad',
  'everything-glitch',
];

const d = DEFAULT_GLITCH_CHAIN;

function only(...on: (keyof GlitchBypass)[]): GlitchBypass {
  return {
    stutter: !on.includes('stutter'),
    reverse: !on.includes('reverse'),
    tape: !on.includes('tape'),
    shuffle: !on.includes('shuffle'),
    granular: !on.includes('granular'),
    crush: !on.includes('crush'),
  };
}

function preset(
  id: GlitchPresetId,
  label: string,
  description: string,
  chain: Partial<GlitchChainParams>,
): GlitchPreset {
  return Object.freeze({
    id,
    label,
    description,
    chain: sanitizeGlitchChain({ ...d, ...chain }),
  });
}

export const GLITCH_PRESETS: readonly GlitchPreset[] = Object.freeze([
  preset(
    'stutter-roll',
    'Stutter roll',
    'Beat 3 repeats a 1/16 slice, beat 4 rolls it at 1/32 then 1/64, rising a semitone per repeat.',
    {
      pattern: parsePattern(
        '. . . . . . . . s s s s s:1/32 s:1/32 s:1/64 s:1/64',
      ),
      stutter: { division: '1/16', repeats: 0, pitchStepSt: 1, decayDb: 0.5 },
      bypass: only('stutter'),
    },
  ),
  preset(
    'tape-stop',
    'Tape stop',
    'A tape start on the downbeat (1/8) and a tape stop over the last beat: pitch and speed glide to zero.',
    {
      pattern: parsePattern('u u . . . . . . . . . . t t t t'),
      tape: { curve: 1 },
      bypass: only('tape'),
    },
  ),
  preset(
    'shuffle',
    'Shuffle',
    'The bar cut into 8 slices and replayed in a seeded random order (seed 7): same order every time.',
    {
      pattern: parsePattern('x x x x x x x x x x x x x x x x'),
      shuffle: { slices: 8, order: 'random', seed: 7, reseedEachBar: false },
      bypass: only('shuffle'),
    },
  ),
  preset(
    'granular-cloud',
    'Granular cloud',
    'An always-on cloud: 90 ms Hann grains, 50 per second, sprayed ±120 ms, wide, half-speed scan, mixed under the dry synths.',
    {
      granular: {
        ...d.granular,
        mode: 'cloud',
        sizeMs: 90,
        density: 50,
        position: 0.1,
        scan: 0.5,
        sprayMs: 120,
        pitchSt: 0,
        pitchSpreadSt: 0.15,
        window: 'hann',
        stereoSpread: 0.8,
        jitter: 0.5,
        mix: 0.6,
        outputDb: 10,
      },
      bypass: only('granular'),
    },
  ),
  preset(
    'frozen-grain-pad',
    'Frozen grain pad',
    'Each bar the downbeat plays, then freezes into a pad of 150 ms Gaussian grains held until the next bar.',
    {
      pattern: parsePattern('f f f f f f f f f f f f f f f f'),
      granular: {
        ...d.granular,
        mode: 'steps',
        sizeMs: 150,
        density: 30,
        position: 0,
        sprayMs: 30,
        pitchSt: 0,
        pitchSpreadSt: 0,
        window: 'gaussian',
        stereoSpread: 0.6,
        jitter: 0.3,
        mix: 1,
        outputDb: 3,
      },
      bypass: only('granular'),
    },
  ),
  preset(
    'everything-glitch',
    'Everything glitch',
    'One bar of everything: a 1/32 stutter, reversed slices, a shuffle, a tape stop, a frozen grain tail, all bit-crushed to 8 bits at 11 kHz.',
    {
      pattern: parsePattern('s:1/32 s:1/32 . . r r x x x x . . t t f f'),
      stutter: { division: '1/16', repeats: 0, pitchStepSt: 0.5, decayDb: 1 },
      reverse: { division: '1/16' },
      tape: { curve: 1.5 },
      shuffle: { slices: 16, order: 'random', seed: 3, reseedEachBar: true },
      granular: {
        ...d.granular,
        mode: 'steps',
        sizeMs: 60,
        density: 60,
        sprayMs: 15,
        pitchSt: 12,
        pitchSpreadSt: 0,
        window: 'trapezoid',
        stereoSpread: 0.5,
        mix: 1,
        outputDb: 0,
      },
      crush: { bits: 8, downsampleHz: 11025 },
      bypass: only(
        'stutter',
        'reverse',
        'tape',
        'shuffle',
        'granular',
        'crush',
      ),
      levelDb: 0,
    },
  ),
]);

export function glitchPreset(id: GlitchPresetId): GlitchPreset {
  const p = GLITCH_PRESETS.find((x) => x.id === id);
  if (!p) throw new RangeError(`unknown glitch preset ${String(id)}`);
  return p;
}
