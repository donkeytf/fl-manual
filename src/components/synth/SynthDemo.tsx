import type { JSX } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import { NOTE_DIVISIONS, type AdsrParams } from '../../audio/synth-core';
import {
  sanitizeSynthParams,
  type LfoTarget,
  type SynthParams,
} from '../../audio/synth-params';
import { AudioError } from '../ui/AudioError';
import { Slider } from '../ui/Slider';
import { StableText } from '../ui/StableText';
import { LevelMeter } from '../ui/LevelMeter';
import { Keyboard } from './Keyboard';
import {
  EnvelopePlot,
  LfoPlot,
  PitchReadout,
  SpectrumPlot,
  UnisonPlot,
  WavePlot,
} from './plots';
import { SECTIONS, type ControlId, type SectionId } from './sections';
import { getPageSession, type SessionSnapshot } from './synth-session';
import './synth.css';

export interface SynthDemoProps {
  section: SectionId;
}

const MINUS = '−';
const signed = (v: number, unit: string, decimals = 0) =>
  `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(decimals)} ${unit}`;

const LFO_TARGET_LABELS: Record<LfoTarget, string> = {
  off: 'Off',
  pitch: 'Pitch (vibrato)',
  filter: 'Filter cutoff',
  amp: 'Volume (tremolo)',
};

function Select<T extends string>(props: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}): JSX.Element {
  const id = useId();
  return (
    <div class="fl-ui synth-select">
      <label for={id} class="fl-label">
        {props.label}
      </label>
      <select
        id={id}
        value={props.value}
        onChange={(e) =>
          props.onChange((e.target as HTMLSelectElement).value as T)
        }
      >
        {props.options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

function EnvelopeControls(props: {
  legend: string;
  env: AdsrParams;
  onChange: (env: AdsrParams) => void;
}): JSX.Element {
  const { env } = props;
  const set = (patch: Partial<AdsrParams>) =>
    props.onChange({ ...env, ...patch });
  return (
    <fieldset class="synth-env">
      <legend>{props.legend}</legend>
      <Slider
        label="Attack"
        value={Math.max(1, env.attack * 1000)}
        min={1}
        max={5000}
        scale="log"
        unit="ms"
        defaultValue={5}
        onChange={(v) => set({ attack: v / 1000 })}
      />
      <Slider
        label="Decay"
        value={Math.max(1, env.decay * 1000)}
        min={1}
        max={5000}
        scale="log"
        unit="ms"
        defaultValue={300}
        onChange={(v) => set({ decay: v / 1000 })}
      />
      <Slider
        label="Sustain"
        value={env.sustain}
        min={0}
        max={1}
        step={0.01}
        unit="pct"
        defaultValue={0.8}
        onChange={(v) => set({ sustain: v })}
      />
      <Slider
        label="Release"
        value={Math.max(5, env.release * 1000)}
        min={5}
        max={5000}
        scale="log"
        unit="ms"
        defaultValue={300}
        onChange={(v) => set({ release: v / 1000 })}
      />
    </fieldset>
  );
}

function Control(props: {
  id: ControlId;
  p: SynthParams;
  set: (patch: Partial<SynthParams>) => void;
}): JSX.Element | null {
  const { id, p, set } = props;
  switch (id) {
    case 'waveSource':
      return (
        <Select
          label="Oscillator"
          value={p.waveSource}
          options={[
            ['basic', 'Plain waveform'],
            ['table', 'Wavetable'],
          ]}
          onChange={(v) => set({ waveSource: v })}
        />
      );
    case 'waveform':
      return (
        <Select
          label="Waveform"
          value={p.waveform}
          options={[
            ['sine', 'Sine'],
            ['triangle', 'Triangle'],
            ['square', 'Square'],
            ['saw', 'Saw'],
          ]}
          onChange={(v) => set({ waveform: v, waveSource: 'basic' })}
        />
      );
    case 'harmonics':
      return (
        <Slider
          label="Harmonics kept"
          value={p.harmonics}
          min={1}
          max={256}
          scale="log"
          defaultValue={256}
          format={(v) => `${Math.round(v)}`}
          onChange={(v) =>
            set({ harmonics: Math.round(v), waveSource: 'basic' })
          }
        />
      );
    case 'wavetable':
      return (
        <Select
          label="Wavetable"
          value={p.wavetable}
          options={[
            ['basic-shapes', 'Basic shapes (sine → saw)'],
            ['pulse-width', 'Pulse width (50 % → 5 %)'],
          ]}
          onChange={(v) => set({ wavetable: v, waveSource: 'table' })}
        />
      );
    case 'wavetablePosition':
      return (
        <Slider
          label="Wavetable position"
          value={p.wavetablePosition}
          min={0}
          max={1}
          step={0.005}
          unit="pct"
          defaultValue={0}
          onChange={(v) => set({ wavetablePosition: v, waveSource: 'table' })}
        />
      );
    case 'octave':
      return (
        <Slider
          label="Octave"
          value={p.octave}
          min={-3}
          max={3}
          step={1}
          defaultValue={0}
          format={(v) => signed(v, 'oct')}
          onChange={(v) => set({ octave: v })}
        />
      );
    case 'semitones':
      return (
        <Slider
          label="Semitones"
          value={p.semitones}
          min={-12}
          max={12}
          step={1}
          defaultValue={0}
          format={(v) => signed(v, 'st')}
          onChange={(v) => set({ semitones: v })}
        />
      );
    case 'fineCents':
      return (
        <Slider
          label="Fine"
          value={p.fineCents}
          min={-100}
          max={100}
          step={1}
          defaultValue={0}
          format={(v) => signed(v, 'cents')}
          onChange={(v) => set({ fineCents: v })}
        />
      );
    case 'unisonVoices':
      return (
        <Slider
          label="Unison voices"
          value={p.unisonVoices}
          min={1}
          max={7}
          step={1}
          defaultValue={1}
          onChange={(v) => set({ unisonVoices: v })}
        />
      );
    case 'unisonDetuneCents':
      return (
        <Slider
          label="Unison detune"
          value={p.unisonDetuneCents}
          min={0}
          max={100}
          step={1}
          defaultValue={20}
          format={(v) => `${v.toFixed(0)} cents`}
          onChange={(v) => set({ unisonDetuneCents: v })}
        />
      );
    case 'unisonWidth':
      return (
        <Slider
          label="Stereo width"
          value={p.unisonWidth}
          min={0}
          max={1}
          step={0.01}
          unit="pct"
          defaultValue={0.8}
          onChange={(v) => set({ unisonWidth: v })}
        />
      );
    case 'cutoffHz':
      return (
        <Slider
          label="Cutoff"
          value={p.cutoffHz}
          min={20}
          max={20000}
          scale="log"
          unit="hz"
          defaultValue={20000}
          onChange={(v) => set({ cutoffHz: v })}
        />
      );
    case 'resonance':
      return (
        <Slider
          label="Resonance"
          value={p.resonance}
          min={0}
          max={1}
          step={0.01}
          unit="pct"
          defaultValue={0}
          onChange={(v) => set({ resonance: v })}
        />
      );
    case 'keytrack':
      return (
        <Slider
          label="Keytracking"
          value={p.keytrack}
          min={0}
          max={1}
          step={0.01}
          unit="pct"
          defaultValue={0}
          onChange={(v) => set({ keytrack: v })}
        />
      );
    case 'filterEnvAmountOct':
      return (
        <Slider
          label="Filter envelope amount"
          value={p.filterEnvAmountOct}
          min={-4}
          max={6}
          step={0.1}
          defaultValue={0}
          format={(v) => signed(v, 'oct', 1)}
          onChange={(v) => set({ filterEnvAmountOct: v })}
        />
      );
    case 'ampEnv':
      return (
        <EnvelopeControls
          legend="Amp envelope"
          env={p.ampEnv}
          onChange={(ampEnv) => set({ ampEnv })}
        />
      );
    case 'filterEnv':
      return (
        <EnvelopeControls
          legend="Filter envelope"
          env={p.filterEnv}
          onChange={(filterEnv) => set({ filterEnv })}
        />
      );
    case 'envCurve':
      return (
        <Select
          label="Envelope curves"
          value={p.ampEnv.curve}
          options={[
            ['exponential', 'Exponential'],
            ['linear', 'Linear'],
          ]}
          onChange={(curve) =>
            set({
              ampEnv: { ...p.ampEnv, curve },
              filterEnv: { ...p.filterEnv, curve },
            })
          }
        />
      );
    case 'lfoShape':
      return (
        <Select
          label="LFO shape"
          value={p.lfoShape}
          options={[
            ['sine', 'Sine'],
            ['triangle', 'Triangle'],
            ['saw', 'Saw'],
            ['square', 'Square'],
          ]}
          onChange={(v) => set({ lfoShape: v })}
        />
      );
    case 'lfoTarget':
      return (
        <Select
          label="LFO target"
          value={p.lfoTarget}
          options={Object.entries(LFO_TARGET_LABELS) as [LfoTarget, string][]}
          onChange={(v) => set({ lfoTarget: v })}
        />
      );
    case 'lfoDepth':
      return (
        <Slider
          label="LFO depth"
          value={p.lfoDepth}
          min={0}
          max={1}
          step={0.01}
          unit="pct"
          defaultValue={0}
          onChange={(v) => set({ lfoDepth: v })}
        />
      );
    case 'lfoSync':
      return (
        <label class="fl-ui synth-check">
          <input
            type="checkbox"
            checked={p.lfoSync}
            onChange={(e) =>
              set({ lfoSync: (e.target as HTMLInputElement).checked })
            }
          />{' '}
          Sync LFO to tempo
        </label>
      );
    case 'lfoRateHz':
      return (
        <Slider
          label="LFO rate (free)"
          value={p.lfoRateHz}
          min={0.05}
          max={20}
          scale="log"
          unit="hz"
          decimals={2}
          defaultValue={5}
          disabled={p.lfoSync}
          onChange={(v) => set({ lfoRateHz: v })}
        />
      );
    case 'lfoDivision':
      return (
        <Select
          label="LFO note length (sync)"
          value={p.lfoDivision}
          options={Object.keys(NOTE_DIVISIONS).map((d) => [d, d] as const)}
          onChange={(v) => set({ lfoDivision: v, lfoSync: true })}
        />
      );
    case 'bpm':
      return (
        <Slider
          label="Tempo"
          value={p.bpm}
          min={40}
          max={240}
          step={1}
          defaultValue={140}
          format={(v) => `${v.toFixed(0)} bpm`}
          onChange={(v) => set({ bpm: v })}
        />
      );
    case 'polyphony':
      return (
        <Slider
          label="Polyphony"
          value={p.polyphony}
          min={1}
          max={16}
          step={1}
          defaultValue={8}
          format={(v) => `${v.toFixed(0)} voices`}
          onChange={(v) => set({ polyphony: v })}
        />
      );
    case 'levelDb':
      return (
        <Slider
          label="Synth level"
          value={p.levelDb}
          min={-36}
          max={-6}
          step={0.5}
          unit="db"
          defaultValue={-12}
          onChange={(v) => set({ levelDb: v })}
        />
      );
  }
}

const START_SIZERS = ['Audio on', 'Start audio'] as const;

function statusText(s: SessionSnapshot, mine: boolean): string {
  switch (s.status) {
    case 'off':
      return 'Audio is off. Press Start audio or play a key.';
    case 'starting':
      return 'Starting audio…';
    case 'error':
      return 'Audio could not start.';
    case 'on':
      return mine
        ? 'Audio on: this demo is playing.'
        : 'Audio on, but another demo on this page has the synth. Play a key here to take it over.';
  }
}

/** One synthesis-lesson demo: controls for one idea, plots, keyboard, master volume and meter. */
export function SynthDemo(props: SynthDemoProps): JSX.Element {
  const config = SECTIONS[props.section];
  const id = `${config.id}-${useId()}`;
  const [params, setParams] = useState<SynthParams>(() =>
    sanitizeSynthParams(config.initial),
  );
  const [held, setHeld] = useState<ReadonlySet<number>>(new Set());
  const [snap, setSnap] = useState<SessionSnapshot>(
    () => getPageSession().snapshot,
  );

  useEffect(() => {
    const s = getPageSession();
    setSnap(s.snapshot);
    return s.subscribe(() => setSnap(s.snapshot));
  }, []);

  useEffect(() => {
    if (snap.owner !== id && held.size > 0) setHeld(new Set());
  }, [snap.owner]);

  const set = (patch: Partial<SynthParams>) => {
    const next = sanitizeSynthParams(patch, params);
    setParams(next);
    getPageSession().update(id, next);
  };

  const noteOn = (note: number) => {
    setHeld((h) => new Set(h).add(note));
    void getPageSession().noteOn(id, params, note);
  };
  const noteOff = (note: number) => {
    setHeld((h) => {
      const n = new Set(h);
      n.delete(note);
      return n;
    });
    getPageSession().noteOff(id, note);
  };

  const mine = snap.owner === id;
  const showFilter = config.controls.includes('cutoffHz');

  return (
    <section class="synth-demo not-content" aria-label={config.label}>
      <div class="synth-bar">
        <button
          type="button"
          class="synth-start"
          onClick={() => void getPageSession().claim(id, params)}
        >
          <StableText
            text={snap.status === 'on' && mine ? 'Audio on' : 'Start audio'}
            sizers={START_SIZERS}
          />
        </button>
        <button type="button" onClick={() => getPageSession().allNotesOff()}>
          All notes off
        </button>
        <Slider
          label="Master volume"
          value={snap.masterDb}
          min={-60}
          max={0}
          step={0.5}
          unit="db"
          defaultValue={-12}
          onChange={(v) => getPageSession().setMasterDb(v)}
        />
        <LevelMeter
          label="Output"
          getLevels={() => getPageSession().getLevels()}
        />
      </div>
      <p class="synth-status" role="status">
        {statusText(snap, mine)}
      </p>
      {snap.status === 'error' && (
        <AudioError
          title="Audio could not start"
          message={snap.error ?? 'unknown error'}
        />
      )}
      <div class="synth-controls">
        {config.controls.map((c) => (
          <Control key={c} id={c} p={params} set={set} />
        ))}
      </div>
      <div class="synth-plots">
        {config.plots.map((plot) => {
          switch (plot) {
            case 'wave':
              return <WavePlot key={plot} params={params} />;
            case 'spectrum':
              return (
                <SpectrumPlot
                  key={plot}
                  params={params}
                  showFilter={showFilter}
                />
              );
            case 'pitch':
              return (
                <PitchReadout
                  key={plot}
                  params={params}
                  notes={[...held].sort((a, b) => a - b)}
                />
              );
            case 'unison':
              return <UnisonPlot key={plot} params={params} />;
            case 'envelope':
              return (
                <EnvelopePlot
                  key={plot}
                  amp={params.ampEnv}
                  filter={params.filterEnv}
                  filterAmountOct={params.filterEnvAmountOct}
                />
              );
            case 'lfo':
              return <LfoPlot key={plot} params={params} />;
          }
        })}
      </div>
      <Keyboard
        label={`${config.label}: keyboard`}
        onNoteOn={noteOn}
        onNoteOff={noteOff}
        activeNotes={held}
      />
    </section>
  );
}

export default SynthDemo;
