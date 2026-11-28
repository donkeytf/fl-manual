/**
 * The synthesis concepts every synth tool guide must map (src/content/docs/tool-guides/vital.mdx
 * and serum-2.mdx). Each guide has one "Concept map" table row per entry, in this order, with the
 * concept name in the first cell. synth-guides.test.ts checks this.
 */

/** Location cell for a concept the guide's manual does not cover. No row may read "pending". */
export const NOT_IN_MANUAL = 'not in manual';

export interface GuideConcept {
  /** First cell of the table row. */
  name: string;
  /** Heading anchor in /concepts/synthesis/. */
  anchor: string;
}

const S1 = '1-oscillators-and-waveforms-a-note-is-a-stack-of-harmonics';
const S2 = '2-pitch-and-detune-semitones-octaves-and-cents';
const S3 = '3-unison-many-detuned-copies-make-one-wide-note';
const S4 = '4-wavetables-moving-between-waveforms';
const S5 = '5-the-filter-cutoff-resonance-and-keytracking';
const S6 = '6-envelopes-giving-each-note-a-shape-over-time';
const S7 = '7-lfos-and-modulation-movement-on-repeat';
const S8 = '8-playground-everything-at-once';

export const SYNTH_GUIDE_CONCEPTS: readonly GuideConcept[] = [
  { name: 'Oscillators and waveform choice', anchor: S1 },
  { name: 'Wavetable position', anchor: S4 },
  { name: 'Octave', anchor: S2 },
  { name: 'Semitones (coarse tune)', anchor: S2 },
  { name: 'Fine tune (cents)', anchor: S2 },
  { name: 'Unison voices', anchor: S3 },
  { name: 'Unison detune', anchor: S3 },
  { name: 'Unison stereo width', anchor: S3 },
  { name: 'Filter type (low-pass)', anchor: S5 },
  { name: 'Filter cutoff', anchor: S5 },
  { name: 'Filter resonance', anchor: S5 },
  { name: 'Filter keytracking', anchor: S5 },
  { name: 'Amp envelope (ADSR)', anchor: S6 },
  { name: 'Filter envelope and amount', anchor: S6 },
  { name: 'Envelope curve shape', anchor: S6 },
  { name: 'LFO shape', anchor: S7 },
  { name: 'LFO rate and tempo sync', anchor: S7 },
  { name: 'Modulation routing', anchor: S7 },
  { name: 'Polyphony and voice stealing', anchor: S8 },
];
