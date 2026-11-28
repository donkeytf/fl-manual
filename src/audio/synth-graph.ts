/**
 * The teaching synth as a graph of native Web Audio nodes. All maths comes from synth-core.ts;
 * this file only creates nodes and schedules AudioParams.
 *
 *   per voice:  N × (OscillatorNode[PeriodicWave] -> StereoPanner) -> unison mix (1/√N)
 *               -> BiquadFilter (lowpass) -> amp envelope gain -> velocity gain ─┐
 *   shared:     voices -> tremolo gain -> output gain (levelDb) -> output         │
 *               LFO OscillatorNode -> depth gains -> osc.detune / filter.detune / tremolo.gain
 *
 * The synth is a sound source. attachSynthToEngine() plugs it into the engine's processor slot
 * so it plays through the safety limiter and the master volume.
 */

import { dbToGain } from './db';
import type { AudioEngine, AudioProcessor } from './engine';
import {
  ENV_IDLE,
  VoiceAllocator,
  basicShapesTable,
  centsToRatio,
  clampCutoff,
  envAmountCents,
  envBreakpoints,
  envLevel,
  envNoteOff,
  envNoteOn,
  keytrackedCutoff,
  maxHarmonic,
  midiToHz,
  morphPartials,
  pulseWidthTable,
  qToDb,
  resonanceToQ,
  syncedRateHz,
  truncatePartials,
  unisonSpread,
  waveformPartials,
  type AdsrParams,
  type Breakpoint,
  type EnvState,
  type Partials,
  type Wavetable,
} from './synth-core';
import {
  LFO_PITCH_MAX_CENTS,
  MAX_HARMONICS_CONTROL,
  lfoDepthAmounts,
  sanitizeSynthParams,
  type SynthParams,
  type WavetableId,
} from './synth-params';

/** Events are scheduled this far ahead of currentTime so they are never in the past. */
const AHEAD_SEC = 0.005;
/** Fade used when a voice is stolen. */
const STEAL_FADE_SEC = 0.005;
/** Shortest attack and release the graph uses (shorter ones click). */
const MIN_ATTACK_SEC = 0.002;
const MIN_RELEASE_SEC = 0.005;
/** Smoothing for live parameter changes. */
const PARAM_TAU = 0.01;

export interface SynthOptions {
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  /** Random source in [0, 1) for the unison start phases. Default Math.random. */
  random?: () => number;
}

/**
 * Longest delay, s, applied to a unison oscillator's start to randomise its phase.
 * OscillatorNode has no phase parameter, so a start-time offset of fraction f of one period
 * is a start phase of f. Capped so low notes do not audibly lag (below ~125 Hz the phase
 * spread is partial, which still breaks the worst-case alignment).
 */
export const UNISON_PHASE_MAX_SEC = 0.008;

export interface VoiceNodes {
  note: number;
  /** Sounding note after octave and semitone transpose. */
  pitchNote: number;
  oscs: OscillatorNode[];
  panners: StereoPannerNode[];
  mix: GainNode;
  filter: BiquadFilterNode;
  amp: GainNode;
  vel: GainNode;
  unison: number;
  waveKey: string;
  ampEnv: EnvState;
  filterEnv: EnvState;
  timer: unknown;
}

export interface Synth {
  readonly output: GainNode;
  readonly params: Readonly<SynthParams>;
  /** Notes whose keys are down, ascending. */
  readonly activeNotes: number[];
  setParams(patch: Partial<SynthParams>): void;
  noteOn(note: number, velocity?: number): void;
  noteOff(note: number): void;
  allNotesOff(): void;
  /** Cuts every voice immediately (short fade) and stops the LFO. */
  dispose(): void;
  /** For tests and plots. */
  debugVoices(): readonly (VoiceNodes | null)[];
  debugLfo(): {
    osc: OscillatorNode;
    pitch: GainNode;
    filter: GainNode;
    amp: GainNode;
  };
}

function effectiveEnv(p: AdsrParams): AdsrParams {
  return {
    ...p,
    attack: Math.max(MIN_ATTACK_SEC, p.attack),
    release: Math.max(MIN_RELEASE_SEC, p.release),
  };
}

function schedule(
  param: AudioParam,
  pts: Breakpoint[],
  scale: number,
  t: number,
) {
  param.cancelScheduledValues(t);
  param.setValueAtTime(pts[0].value * scale, t);
  for (let i = 1; i < pts.length; i++) {
    param.linearRampToValueAtTime(pts[i].value * scale, pts[i].time);
  }
}

function toFloat32(p: Partials) {
  return { real: Float32Array.from(p.real), imag: Float32Array.from(p.imag) };
}

export function createSynth(
  ctx: BaseAudioContext,
  initial: Partial<SynthParams> = {},
  options: SynthOptions = {},
): Synth {
  let params = sanitizeSynthParams(initial);
  let allocator = new VoiceAllocator(params.polyphony);
  let voices: (VoiceNodes | null)[] = new Array(params.polyphony).fill(null);
  const later = (fn: () => void, ms: number) =>
    (options.setTimeout ?? globalThis.setTimeout)(fn, ms);
  const cancel = (id: unknown) => {
    if (id !== null && id !== undefined)
      (options.clearTimeout ?? globalThis.clearTimeout)(id as number);
  };

  const output = ctx.createGain();
  output.gain.value = dbToGain(params.levelDb);
  const tremolo = ctx.createGain();
  tremolo.connect(output);

  const lfo = ctx.createOscillator();
  const lfoPitch = ctx.createGain();
  const lfoFilter = ctx.createGain();
  const lfoAmp = ctx.createGain();
  lfo.connect(lfoPitch);
  lfo.connect(lfoFilter);
  lfo.connect(lfoAmp);
  lfoAmp.connect(tremolo.gain);

  const tables = new Map<WavetableId, Wavetable>();
  const table = (id: WavetableId) => {
    let t = tables.get(id);
    if (!t) {
      t =
        id === 'pulse-width'
          ? pulseWidthTable(MAX_HARMONICS_CONTROL, 16)
          : basicShapesTable(MAX_HARMONICS_CONTROL);
      tables.set(id, t);
    }
    return t;
  };
  const waveCache = new Map<string, PeriodicWave>();

  /** Harmonic count that stays below Nyquist even at the top of the pitch modulation range. */
  function harmonicCount(pitchNote: number): number {
    const headroomCents =
      Math.abs(params.fineCents) +
      params.unisonDetuneCents / 2 +
      LFO_PITCH_MAX_CENTS;
    const top = midiToHz(pitchNote) * centsToRatio(headroomCents);
    const cap =
      params.waveSource === 'basic' ? params.harmonics : MAX_HARMONICS_CONTROL;
    return Math.max(
      1,
      Math.min(cap, maxHarmonic(top, ctx.sampleRate, MAX_HARMONICS_CONTROL)),
    );
  }

  function waveKeyFor(pitchNote: number): string {
    const n = harmonicCount(pitchNote);
    return params.waveSource === 'basic'
      ? `b|${params.waveform}|${n}`
      : `t|${params.wavetable}|${Math.round(params.wavetablePosition * 512)}|${n}`;
  }

  function waveFor(key: string): PeriodicWave {
    let w = waveCache.get(key);
    if (w) return w;
    const parts = key.split('|');
    const n = Number(parts[parts.length - 1]);
    const partials =
      parts[0] === 'b'
        ? waveformPartials(parts[1] as SynthParams['waveform'], n)
        : truncatePartials(
            morphPartials(
              table(parts[1] as WavetableId).frames,
              Number(parts[2]) / 512,
            ),
            n,
          );
    const { real, imag } = toFloat32(partials);
    w = ctx.createPeriodicWave(real, imag);
    if (waveCache.size > 256) waveCache.clear();
    waveCache.set(key, w);
    return w;
  }

  const pitchNoteOf = (note: number) =>
    note + 12 * params.octave + params.semitones;

  function applyVoiceParams(v: VoiceNodes, t: number, smooth: boolean) {
    const set = (p: AudioParam, value: number) => {
      if (smooth) p.setTargetAtTime(value, t, PARAM_TAU);
      else p.value = value;
    };
    v.pitchNote = pitchNoteOf(v.note);
    const spread = unisonSpread(
      v.unison,
      params.unisonDetuneCents,
      params.unisonWidth,
    );
    const hz = midiToHz(v.pitchNote);
    const key = waveKeyFor(v.pitchNote);
    const changedWave = key !== v.waveKey;
    v.waveKey = key;
    v.oscs.forEach((o, i) => {
      set(o.frequency, hz);
      set(o.detune, params.fineCents + spread[i].cents);
      if (changedWave || !smooth) o.setPeriodicWave(waveFor(key));
    });
    v.panners.forEach((p, i) => set(p.pan, spread[i].pan));
    v.filter.type = 'lowpass';
    set(
      v.filter.frequency,
      clampCutoff(
        keytrackedCutoff(params.cutoffHz, params.keytrack, v.pitchNote),
        ctx.sampleRate,
      ),
    );
    set(v.filter.Q, qToDb(resonanceToQ(params.resonance)));
  }

  function buildVoice(note: number, velocity: number, t: number): VoiceNodes {
    const unison = params.unisonVoices;
    const spread = unisonSpread(unison, 0, 0);
    const mix = ctx.createGain();
    mix.gain.value = spread[0].gain;
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    amp.gain.value = 0;
    const vel = ctx.createGain();
    vel.gain.value = Math.min(1, Math.max(0, velocity));
    const oscs: OscillatorNode[] = [];
    const panners: StereoPannerNode[] = [];
    for (let i = 0; i < unison; i++) {
      const o = ctx.createOscillator();
      const p = ctx.createStereoPanner();
      o.connect(p);
      p.connect(mix);
      lfoPitch.connect(o.detune);
      oscs.push(o);
      panners.push(p);
    }
    mix.connect(filter);
    filter.connect(amp);
    amp.connect(vel);
    vel.connect(tremolo);
    lfoFilter.connect(filter.detune);
    const v: VoiceNodes = {
      note,
      pitchNote: pitchNoteOf(note),
      oscs,
      panners,
      mix,
      filter,
      amp,
      vel,
      unison,
      waveKey: '',
      ampEnv: ENV_IDLE,
      filterEnv: ENV_IDLE,
      timer: null,
    };
    applyVoiceParams(v, t, false);
    // Unison oscillators all starting in phase add coherently at onset (+8 dB at 7 voices:
    // 20*log10(7) against the 10*log10(7) the 1/sqrt(N) mix assumes). Randomise each start
    // phase by offsetting its start time by a random fraction of one period (capped).
    const periodSec = Math.min(
      UNISON_PHASE_MAX_SEC,
      1 / Math.max(1, midiToHz(v.pitchNote)),
    );
    const rnd = options.random ?? Math.random;
    oscs.forEach((o, i) => o.start(t + (i === 0 ? 0 : rnd() * periodSec)));
    return v;
  }

  function disconnectVoice(v: VoiceNodes) {
    for (const o of v.oscs) {
      try {
        lfoPitch.disconnect(o.detune);
      } catch {
        /* already disconnected */
      }
      o.disconnect();
    }
    try {
      lfoFilter.disconnect(v.filter.detune);
    } catch {
      /* already disconnected */
    }
    for (const p of v.panners) p.disconnect();
    v.mix.disconnect();
    v.filter.disconnect();
    v.amp.disconnect();
    v.vel.disconnect();
  }

  /** Fast fade and stop: used for stolen voices and dispose(). */
  function cutVoice(v: VoiceNodes, t: number) {
    cancel(v.timer);
    v.timer = null;
    const level = envLevel(effectiveEnv(params.ampEnv), v.ampEnv, t);
    v.amp.gain.cancelScheduledValues(t);
    v.amp.gain.setValueAtTime(level, t);
    v.amp.gain.linearRampToValueAtTime(0, t + STEAL_FADE_SEC);
    for (const o of v.oscs) o.stop(t + 2 * STEAL_FADE_SEC);
    later(() => disconnectVoice(v), 100);
  }

  function triggerEnvelopes(v: VoiceNodes, t: number) {
    const ae = effectiveEnv(params.ampEnv);
    const fe = effectiveEnv(params.filterEnv);
    v.ampEnv = envNoteOn(ae, v.ampEnv, t);
    v.filterEnv = envNoteOn(fe, v.filterEnv, t);
    schedule(v.amp.gain, envBreakpoints(ae, v.ampEnv), 1, t);
    schedule(
      v.filter.detune,
      envBreakpoints(fe, v.filterEnv),
      envAmountCents(params.filterEnvAmountOct, 1),
      t,
    );
  }

  function applyLfo(smooth: boolean) {
    const t = ctx.currentTime;
    const set = (p: AudioParam, value: number) => {
      if (smooth) p.setTargetAtTime(value, t, PARAM_TAU);
      else p.value = value;
    };
    lfo.type = params.lfoShape === 'saw' ? 'sawtooth' : params.lfoShape;
    const rate = params.lfoSync
      ? syncedRateHz(params.bpm, params.lfoDivision)
      : params.lfoRateHz;
    set(lfo.frequency, rate);
    const a = lfoDepthAmounts(params.lfoTarget, params.lfoDepth);
    // gains are set directly (no ramp) so switching targets never leaves a stray depth behind
    lfoPitch.gain.value = a.pitchCents;
    lfoFilter.gain.value = a.filterCents;
    lfoAmp.gain.value = a.amp;
    set(tremolo.gain, 1 - a.amp);
  }

  applyLfo(false);
  lfo.start();

  const synth: Synth = {
    output,
    get params() {
      return params;
    },
    get activeNotes() {
      return allocator.voices
        .filter((s) => s.state === 'held' && s.note !== null)
        .map((s) => s.note as number)
        .sort((a, b) => a - b);
    },

    setParams(patch) {
      const prev = params;
      params = sanitizeSynthParams(patch, prev);
      const t = ctx.currentTime;
      if (params.polyphony !== prev.polyphony) {
        voices.forEach((v) => v && cutVoice(v, t + AHEAD_SEC));
        allocator = new VoiceAllocator(params.polyphony);
        voices = new Array(params.polyphony).fill(null);
      }
      output.gain.setTargetAtTime(dbToGain(params.levelDb), t, PARAM_TAU);
      for (const v of voices) if (v) applyVoiceParams(v, t, true);
      applyLfo(true);
    },

    noteOn(note, velocity = 1) {
      const t = ctx.currentTime + AHEAD_SEC;
      const a = allocator.noteOn(note);
      const existing = voices[a.voice];
      if (a.retrigger && existing && existing.note === note) {
        cancel(existing.timer);
        existing.timer = null;
        triggerEnvelopes(existing, t);
        return;
      }
      if (existing) cutVoice(existing, t);
      const v = buildVoice(note, velocity, t);
      voices[a.voice] = v;
      triggerEnvelopes(v, t);
    },

    noteOff(note) {
      const i = allocator.noteOff(note);
      if (i === null) return;
      const v = voices[i];
      if (!v) return;
      const t = ctx.currentTime + AHEAD_SEC;
      const ae = effectiveEnv(params.ampEnv);
      const fe = effectiveEnv(params.filterEnv);
      v.ampEnv = envNoteOff(ae, v.ampEnv, t);
      v.filterEnv = envNoteOff(fe, v.filterEnv, t);
      schedule(v.amp.gain, envBreakpoints(ae, v.ampEnv), 1, t);
      schedule(
        v.filter.detune,
        envBreakpoints(fe, v.filterEnv),
        envAmountCents(params.filterEnvAmountOct, 1),
        t,
      );
      cancel(v.timer);
      const ms = (t - ctx.currentTime + ae.release + 0.05) * 1000;
      v.timer = later(() => {
        if (voices[i] !== v) return;
        for (const o of v.oscs) o.stop();
        disconnectVoice(v);
        voices[i] = null;
        allocator.markIdle(i);
      }, ms);
    },

    allNotesOff() {
      for (const note of synth.activeNotes) synth.noteOff(note);
    },

    dispose() {
      const t = ctx.currentTime + AHEAD_SEC;
      voices.forEach((v) => v && cutVoice(v, t));
      voices = new Array(params.polyphony).fill(null);
      allocator = new VoiceAllocator(params.polyphony);
      lfo.stop(t + 0.05);
    },

    debugVoices() {
      return voices;
    },
    debugLfo() {
      return { osc: lfo, pitch: lfoPitch, filter: lfoFilter, amp: lfoAmp };
    },
  };
  return synth;
}

/**
 * Wraps the synth as an engine processor. The engine's processor slot normally carries the stem
 * bus; here `input` is a dead-end gain (the stems are not routed into the synth) and `output` is
 * the synth, so it reaches the loudness-match gain, the wet fader, the safety limiter and the
 * master volume. dispose() only silences the notes; the synth itself stays usable.
 */
export function synthAsProcessor(
  synth: Synth,
  ctx: BaseAudioContext,
): AudioProcessor {
  const sink = ctx.createGain();
  return {
    input: sink,
    output: synth.output,
    latencySeconds: 0,
    dispose: () => {
      synth.allNotesOff();
      sink.disconnect();
    },
  };
}

/**
 * Plugs a synth into a started engine: wet path on (bypass off, nothing to A/B for a source) and
 * loudness matching off (the dry bus is silent, so there is nothing to match against).
 * Returns detach(): clears the processor and restores the previous bypass and matching state.
 */
export function attachSynthToEngine(
  engine: AudioEngine,
  synth: Synth,
): () => void {
  const ctx = engine.context;
  if (!ctx)
    throw new Error(
      'Start the engine (from a user gesture) before attaching the synth.',
    );
  const prevBypassed = engine.bypassed;
  const prevMatching = engine.getMatchState().enabled;
  engine.setBypass(false);
  engine.setMatchingEnabled(false);
  engine.setProcessor(synthAsProcessor(synth, ctx));
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    engine.setProcessor(null);
    engine.setBypass(prevBypassed);
    engine.setMatchingEnabled(prevMatching);
  };
}
