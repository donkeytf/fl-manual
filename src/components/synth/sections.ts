/**
 * Which controls and plots each synthesis-lesson demo shows, and the settings it starts from.
 * One idea per section; the playground shows everything.
 */

import type { SynthParams } from '../../audio/synth-params';

export const SECTION_IDS = [
  'oscillators',
  'pitch',
  'unison',
  'wavetables',
  'filter',
  'envelopes',
  'lfo',
  'playground',
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export const CONTROL_IDS = [
  'waveSource',
  'waveform',
  'harmonics',
  'wavetable',
  'wavetablePosition',
  'octave',
  'semitones',
  'fineCents',
  'unisonVoices',
  'unisonDetuneCents',
  'unisonWidth',
  'cutoffHz',
  'resonance',
  'keytrack',
  'filterEnvAmountOct',
  'ampEnv',
  'filterEnv',
  'envCurve',
  'lfoShape',
  'lfoTarget',
  'lfoDepth',
  'lfoSync',
  'lfoRateHz',
  'lfoDivision',
  'bpm',
  'polyphony',
  'levelDb',
] as const;
export type ControlId = (typeof CONTROL_IDS)[number];

export type PlotId =
  'wave' | 'spectrum' | 'pitch' | 'unison' | 'envelope' | 'lfo';

export interface SectionConfig {
  id: SectionId;
  /** Accessible name of the demo. */
  label: string;
  controls: readonly ControlId[];
  plots: readonly PlotId[];
  initial: Partial<SynthParams>;
}

const plainSaw: Partial<SynthParams> = {
  waveSource: 'basic',
  waveform: 'saw',
};

export const SECTIONS: Readonly<Record<SectionId, SectionConfig>> = {
  oscillators: {
    id: 'oscillators',
    label: 'Oscillator and waveform demo',
    controls: ['waveform', 'harmonics'],
    plots: ['wave', 'spectrum'],
    initial: { ...plainSaw, harmonics: 256 },
  },
  pitch: {
    id: 'pitch',
    label: 'Pitch and detune demo',
    controls: ['octave', 'semitones', 'fineCents'],
    plots: ['pitch'],
    initial: { ...plainSaw },
  },
  unison: {
    id: 'unison',
    label: 'Unison demo',
    controls: ['unisonVoices', 'unisonDetuneCents', 'unisonWidth'],
    plots: ['unison'],
    initial: {
      ...plainSaw,
      unisonVoices: 5,
      unisonDetuneCents: 25,
      unisonWidth: 0.8,
      polyphony: 6,
    },
  },
  wavetables: {
    id: 'wavetables',
    label: 'Wavetable demo',
    controls: ['wavetable', 'wavetablePosition'],
    plots: ['wave', 'spectrum'],
    initial: {
      waveSource: 'table',
      wavetable: 'basic-shapes',
      wavetablePosition: 0,
    },
  },
  filter: {
    id: 'filter',
    label: 'Filter demo',
    controls: ['cutoffHz', 'resonance', 'keytrack'],
    plots: ['spectrum'],
    initial: { ...plainSaw, cutoffHz: 1200, resonance: 0.3, keytrack: 0 },
  },
  envelopes: {
    id: 'envelopes',
    label: 'Envelope demo',
    controls: ['ampEnv', 'filterEnv', 'filterEnvAmountOct', 'envCurve'],
    plots: ['envelope'],
    initial: {
      ...plainSaw,
      cutoffHz: 400,
      resonance: 0.25,
      filterEnvAmountOct: 3,
      ampEnv: {
        attack: 0.01,
        decay: 0.3,
        sustain: 0.6,
        release: 0.4,
        curve: 'exponential',
      },
      filterEnv: {
        attack: 0.005,
        decay: 0.35,
        sustain: 0.1,
        release: 0.3,
        curve: 'exponential',
      },
    },
  },
  lfo: {
    id: 'lfo',
    label: 'LFO demo',
    controls: [
      'lfoShape',
      'lfoTarget',
      'lfoDepth',
      'lfoSync',
      'lfoRateHz',
      'lfoDivision',
      'bpm',
    ],
    plots: ['lfo'],
    initial: {
      ...plainSaw,
      cutoffHz: 1500,
      resonance: 0.3,
      lfoTarget: 'filter',
      lfoDepth: 0.4,
      lfoShape: 'sine',
      lfoRateHz: 2,
      lfoSync: false,
      bpm: 140,
      lfoDivision: '1/8',
    },
  },
  playground: {
    id: 'playground',
    label: 'Synth playground',
    controls: CONTROL_IDS,
    plots: ['wave', 'spectrum', 'unison', 'envelope', 'lfo'],
    initial: {
      ...plainSaw,
      unisonVoices: 3,
      unisonDetuneCents: 15,
      cutoffHz: 2500,
      resonance: 0.2,
      keytrack: 0.5,
      filterEnvAmountOct: 1.5,
    },
  },
};
