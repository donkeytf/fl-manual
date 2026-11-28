/**
 * The EQ lesson's single-idea demos (src/content/docs/concepts/eq.mdx). Each is a configured
 * EqDemo. Song A stems (140 bpm) and Song B stems (150 bpm) are never combined in one demo.
 */

import type { JSX } from 'preact';
import type { GraphBand } from '../../audio/eq-graph';
import { EqDemo } from './EqDemo';

const peak = (
  id: string,
  frequency: number,
  gainDb: number,
  q = 1,
): GraphBand => ({ id, type: 'peaking', frequency, gainDb, q });

const SONG_A_MIX = ['drums_140', 'bass_140', 'synths_140_wet'];

/** Rough, overlapping regions; where an instrument sits depends on the sound. */
export const FREQUENCY_REGIONS = [
  { from: 20, to: 60, label: 'Sub' },
  { from: 60, to: 250, label: 'Bass' },
  { from: 250, to: 500, label: 'Low mids' },
  { from: 500, to: 2000, label: 'Mids' },
  { from: 2000, to: 6000, label: 'Upper mids' },
  { from: 6000, to: 20000, label: 'Air' },
];

export function FrequencyDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-frequency"
      label="Sweepable boost over the Song A mix, with frequency regions and a live spectrum"
      song="A"
      stems={SONG_A_MIX}
      bands={[peak('sweep', 1000, 12, 4)]}
      controls={[{ band: 'sweep', show: ['frequency', 'gainDb'] }]}
      regions={FREQUENCY_REGIONS}
      analyser
      presets={[
        { label: 'Sub 40 Hz', bands: [peak('sweep', 40, 12, 4)] },
        { label: 'Bass 100 Hz', bands: [peak('sweep', 100, 12, 4)] },
        { label: 'Low mids 350 Hz', bands: [peak('sweep', 350, 12, 4)] },
        { label: 'Mids 1 kHz', bands: [peak('sweep', 1000, 12, 4)] },
        { label: 'Upper mids 3.5 kHz', bands: [peak('sweep', 3500, 12, 4)] },
        { label: 'Air 12 kHz', bands: [peak('sweep', 12000, 12, 4)] },
      ]}
    />
  );
}

export function GainDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-gain"
      label="One bell band on the Song A synths: change its gain"
      song="A"
      stems={['synths_140_wet']}
      bands={[peak('bell', 2500, 6, 1)]}
      controls={[{ band: 'bell', show: ['gainDb'], gainRange: 18 }]}
      presets={[
        { label: '+3 dB', bands: [peak('bell', 2500, 3)] },
        { label: '+6 dB', bands: [peak('bell', 2500, 6)] },
        { label: '+12 dB', bands: [peak('bell', 2500, 12)] },
        { label: '−6 dB', bands: [peak('bell', 2500, -6)] },
        { label: '−12 dB', bands: [peak('bell', 2500, -12)] },
      ]}
    />
  );
}

export function QDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-q"
      label="One bell band on the Song A drums: change its Q"
      song="A"
      stems={['drums_140']}
      bands={[peak('bell', 1000, 9, 1.4)]}
      controls={[{ band: 'bell', show: ['q', 'gainDb', 'frequency'] }]}
      presets={[
        { label: 'Wide (Q 0.5)', bands: [peak('bell', 1000, 9, 0.5)] },
        { label: 'One octave (Q 1.4)', bands: [peak('bell', 1000, 9, 1.41)] },
        { label: 'Narrow (Q 4)', bands: [peak('bell', 1000, 9, 4)] },
        { label: 'Surgical (Q 12)', bands: [peak('bell', 1000, 9, 12)] },
      ]}
    />
  );
}

const typeBand = (b: Partial<GraphBand>): GraphBand => ({
  id: 'f',
  type: 'highpass',
  frequency: 120,
  q: Math.SQRT1_2,
  gainDb: 0,
  slope: 12,
  ...b,
});

export function FilterTypesDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-types"
      label="One filter of any type on the Song A mix"
      song="A"
      stems={SONG_A_MIX}
      bands={[typeBand({})]}
      controls={[
        { band: 'f', show: ['type', 'frequency', 'gainDb', 'q', 'slope'] },
      ]}
      presets={[
        { label: 'High-pass 120 Hz, 12 dB/oct', bands: [typeBand({})] },
        {
          label: 'High-pass 120 Hz, 48 dB/oct',
          bands: [typeBand({ slope: 48 })],
        },
        {
          label: 'Low-pass 2 kHz',
          bands: [typeBand({ type: 'lowpass', frequency: 2000 })],
        },
        {
          label: 'Low shelf +6 dB at 150 Hz',
          bands: [typeBand({ type: 'lowshelf', frequency: 150, gainDb: 6 })],
        },
        {
          label: 'High shelf −6 dB at 6 kHz',
          bands: [typeBand({ type: 'highshelf', frequency: 6000, gainDb: -6 })],
        },
        {
          label: 'Bell −8 dB at 400 Hz',
          bands: [
            typeBand({ type: 'peaking', frequency: 400, gainDb: -8, q: 1.4 }),
          ],
        },
        {
          label: 'Notch 1 kHz',
          bands: [typeBand({ type: 'notch', frequency: 1000, q: 4 })],
        },
        {
          label: 'Band-pass 1.5 kHz ("telephone")',
          bands: [typeBand({ type: 'bandpass', frequency: 1500, q: 1 })],
        },
      ]}
    />
  );
}

const tilt = (low: number, mid: number, high: number): GraphBand[] => [
  { id: 'low', type: 'lowshelf', frequency: 120, q: Math.SQRT1_2, gainDb: low },
  peak('mid', 900, mid, 0.5),
  {
    id: 'high',
    type: 'highshelf',
    frequency: 6000,
    q: Math.SQRT1_2,
    gainDb: high,
  },
];

export function LoudnessTrapDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-loudness"
      label="Boosting the ends versus cutting the middle, on the Song A mix"
      song="A"
      stems={SONG_A_MIX}
      bands={tilt(4, 0, 4)}
      controls={[
        {
          band: 'low',
          show: ['gainDb'],
          title: 'Low shelf 120 Hz',
          gainRange: 12,
        },
        {
          band: 'mid',
          show: ['gainDb'],
          title: 'Wide bell 900 Hz',
          gainRange: 12,
        },
        {
          band: 'high',
          show: ['gainDb'],
          title: 'High shelf 6 kHz',
          gainRange: 12,
        },
      ]}
      presets={[
        { label: 'Boost the ends (+4 / +4)', bands: tilt(4, 0, 4) },
        { label: 'Cut the middle (−4)', bands: tilt(0, -4, 0) },
        { label: 'Flat', bands: tilt(0, 0, 0) },
      ]}
      allowMatchToggle
      range={12}
    />
  );
}

const vocal = (searchGain: number, searchQ: number, f = 3000): GraphBand[] => [
  {
    id: 'hp',
    type: 'highpass',
    frequency: 90,
    q: Math.SQRT1_2,
    gainDb: 0,
    slope: 12,
  },
  peak('search', f, searchGain, searchQ),
];

export function VocalCleanupDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-vocal"
      label="High-pass and a search-and-cut bell on the Song B dry lead vocal"
      song="B"
      stems={['vocals_lead_150_dry']}
      bands={vocal(0, 4)}
      controls={[
        {
          band: 'hp',
          show: ['frequency', 'slope'],
          title: 'High-pass',
          freqRange: [20, 400],
        },
        {
          band: 'search',
          show: ['frequency', 'gainDb', 'q'],
          title: 'Search bell',
        },
      ]}
      analyser
      presets={[
        { label: '1. Search: narrow +10 dB boost', bands: vocal(10, 6) },
        { label: '2. Cut what you found: −5 dB', bands: vocal(-5, 6) },
        { label: 'Flat (high-pass only)', bands: vocal(0, 4) },
      ]}
    />
  );
}

const dynBand = (dynamic: boolean, gainDb = 0): GraphBand => ({
  ...peak('harsh', 6000, gainDb, 3),
  dynamic: dynamic
    ? { thresholdDb: -42, ratio: 4, rangeDb: 9, attackMs: 2, releaseMs: 80 }
    : null,
});

export function DynamicEqDemo(): JSX.Element {
  return (
    <EqDemo
      id="eq-dynamic"
      label="A dynamic bell on the Song B dry lead vocal: the dashed line is its static setting, the solid line moves with the cut"
      song="B"
      stems={['vocals_lead_150_dry']}
      bands={[dynBand(true)]}
      controls={[
        { band: 'harsh', show: ['frequency', 'q', 'gainDb', 'dynamic'] },
      ]}
      dynamicBand="harsh"
      range={18}
      presets={[
        { label: 'Dynamic: cut only when loud', bands: [dynBand(true)] },
        { label: 'Static: always −6 dB', bands: [dynBand(false, -6)] },
      ]}
    />
  );
}
