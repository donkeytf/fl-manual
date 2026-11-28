import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITER_PROCESSOR_NAME, createAudioEngine } from './engine';
import {
  MockAudioContext,
  MockNode,
  MockParam,
  MockWorkletNode,
} from './test-support/mock-audio-context';
import {
  MockBiquadWithDetune,
  MockOscillator,
  MockPanner,
  SynthMockContext,
} from './synth-mock-context';
import {
  centsToRatio,
  keytrackedCutoff,
  maxHarmonic,
  midiToHz,
  qToDb,
  resonanceToQ,
  syncedRateHz,
  unisonSpread,
} from './synth-core';
import {
  DEFAULT_SYNTH_PARAMS,
  LFO_FILTER_MAX_OCT,
  LFO_PITCH_MAX_CENTS,
  MAX_SYNTH_LEVEL_DB,
  lfoDepthAmounts,
  sanitizeSynthParams,
} from './synth-params';
import {
  attachSynthToEngine,
  createSynth,
  synthAsProcessor,
  type Synth,
} from './synth-graph';

const asCtx = (c: SynthMockContext) => c as unknown as AudioContext;
const kind = <T extends MockNode>(c: MockAudioContext, k: string) =>
  c.nodes.filter((n) => n.kind === k) as T[];
const oscs = (c: MockAudioContext) =>
  kind<MockOscillator>(c, 'oscillator').filter((o) => o.frequency.value > 30); // skip the LFO

let ctx: SynthMockContext;
let synth: Synth;

beforeEach(() => {
  vi.useFakeTimers();
  ctx = new SynthMockContext();
});
afterEach(() => {
  vi.useRealTimers();
});

// ------------------------------------------------------------------ params

describe('synth params', () => {
  it('defaults are modest and in range', () => {
    expect(DEFAULT_SYNTH_PARAMS.levelDb).toBeLessThanOrEqual(-12);
    expect(DEFAULT_SYNTH_PARAMS.lfoDepth).toBe(0);
    expect(sanitizeSynthParams({})).toEqual(DEFAULT_SYNTH_PARAMS);
  });

  it('clamps out-of-range values and ignores NaN', () => {
    const p = sanitizeSynthParams({
      levelDb: 12,
      cutoffHz: 1e6,
      resonance: 4,
      unisonVoices: 40,
      polyphony: 0,
      fineCents: Number.NaN,
      lfoDivision: 'nonsense',
      ampEnv: {
        attack: -1,
        decay: 0.1,
        sustain: 2,
        release: 99,
        curve: 'linear',
      },
    });
    expect(p.levelDb).toBe(MAX_SYNTH_LEVEL_DB);
    expect(p.cutoffHz).toBe(20000);
    expect(p.resonance).toBe(1);
    expect(p.unisonVoices).toBe(7);
    expect(p.polyphony).toBe(1);
    expect(p.fineCents).toBe(DEFAULT_SYNTH_PARAMS.fineCents);
    expect(p.lfoDivision).toBe(DEFAULT_SYNTH_PARAMS.lfoDivision);
    expect(p.ampEnv).toEqual({
      attack: 0,
      decay: 0.1,
      sustain: 1,
      release: 10,
      curve: 'linear',
    });
  });

  it('LFO depth maps to cents for pitch and filter and to gain for amp', () => {
    expect(lfoDepthAmounts('pitch', 1)).toEqual({
      pitchCents: LFO_PITCH_MAX_CENTS,
      filterCents: 0,
      amp: 0,
    });
    expect(lfoDepthAmounts('filter', 0.5)).toEqual({
      pitchCents: 0,
      filterCents: LFO_FILTER_MAX_OCT * 1200 * 0.5,
      amp: 0,
    });
    expect(lfoDepthAmounts('amp', 1)).toEqual({
      pitchCents: 0,
      filterCents: 0,
      amp: 0.5,
    });
    expect(lfoDepthAmounts('off', 1)).toEqual({
      pitchCents: 0,
      filterCents: 0,
      amp: 0,
    });
  });
});

// ------------------------------------------------------------------ graph

describe('createSynth', () => {
  it('builds oscillators from band-limited PeriodicWaves at the note frequency', () => {
    synth = createSynth(asCtx(ctx), { waveform: 'saw', unisonVoices: 1 });
    synth.noteOn(69);
    const [o] = oscs(ctx);
    expect(o.frequency.value).toBe(440);
    expect(o.type).toBe('custom');
    expect(o.startCalls.length).toBe(1);
    // highest non-zero harmonic sits below Nyquist even with the pitch-modulation headroom
    const imag = o.wave!.imag;
    let top = 0;
    for (let k = 1; k < imag.length; k++) if (imag[k] !== 0) top = k;
    expect(top * 440).toBeLessThan(ctx.sampleRate / 2);
    expect(top).toBe(
      maxHarmonic(
        440 * centsToRatio(LFO_PITCH_MAX_CENTS + 0 + 10),
        ctx.sampleRate,
        256,
      ),
    );
  });

  it('applies transpose, fine tune and unison detune and pan', () => {
    synth = createSynth(asCtx(ctx), {
      octave: -1,
      semitones: 2,
      fineCents: 5,
      unisonVoices: 3,
      unisonDetuneCents: 30,
      unisonWidth: 1,
    });
    synth.noteOn(60);
    const os = oscs(ctx);
    expect(os.length).toBe(3);
    const spread = unisonSpread(3, 30, 1);
    os.forEach((o, i) => {
      expect(o.frequency.value).toBeCloseTo(midiToHz(50), 9);
      expect(o.detune.value).toBeCloseTo(5 + spread[i].cents, 9);
    });
    expect(kind<MockPanner>(ctx, 'panner').map((p) => p.pan.value)).toEqual([
      -1, 0, 1,
    ]);
  });

  it('sets the low-pass filter from cutoff, keytracking and resonance (Q in dB)', () => {
    synth = createSynth(asCtx(ctx), {
      cutoffHz: 800,
      keytrack: 1,
      resonance: 0.5,
    });
    synth.noteOn(72);
    const [f] = kind<MockBiquadWithDetune>(ctx, 'biquad');
    expect(f.type).toBe('lowpass');
    expect(f.frequency.value).toBeCloseTo(keytrackedCutoff(800, 1, 72), 9);
    expect(f.Q.value).toBeCloseTo(qToDb(resonanceToQ(0.5)), 9);
  });

  it('schedules the amp envelope from the core breakpoints and releases from the current level', () => {
    synth = createSynth(asCtx(ctx), {
      ampEnv: {
        attack: 0.1,
        decay: 0.2,
        sustain: 0.5,
        release: 0.4,
        curve: 'linear',
      },
    });
    synth.noteOn(60);
    const amp = synth.debugVoices()[0]!.amp as unknown as { gain: MockParam };
    const t = ctx.currentTime + 0.005;
    expect(amp.gain.events).toEqual([
      { type: 'cancel', time: t },
      { type: 'set', value: 0, time: t },
      { type: 'linear', value: 1, time: t + 0.1 },
      { type: 'linear', value: 0.5, time: t + 0.1 + 0.2 },
    ]);
    // release halfway through the attack: starts from 0.5, not from the sustain level
    ctx.currentTime += 0.05;
    synth.noteOff(60);
    const tOff = ctx.currentTime + 0.005;
    const after = amp.gain.events.slice(4);
    expect(after[0]).toEqual({ type: 'cancel', time: tOff });
    expect(after[1].type).toBe('set');
    expect(after[1].value).toBeCloseTo(0.5, 9);
    expect(after[2]).toEqual({ type: 'linear', value: 0, time: tOff + 0.4 });
  });

  it('drives the filter envelope through the filter detune in cents', () => {
    synth = createSynth(asCtx(ctx), {
      filterEnvAmountOct: 2,
      filterEnv: {
        attack: 0.01,
        decay: 0.2,
        sustain: 0.25,
        release: 0.3,
        curve: 'linear',
      },
    });
    synth.noteOn(60);
    const [f] = kind<MockBiquadWithDetune>(ctx, 'biquad');
    const values = f.detune.events
      .filter((e) => e.type !== 'cancel')
      .map((e) => e.value);
    expect(values).toEqual([0, 2400, 600]);
  });

  it('steals the oldest voice when polyphony is exceeded', () => {
    synth = createSynth(asCtx(ctx), { polyphony: 2, unisonVoices: 1 });
    synth.noteOn(60);
    synth.noteOn(64);
    const first = oscs(ctx)[0];
    synth.noteOn(67);
    expect(first.stopCalls.length).toBe(1);
    expect(synth.activeNotes).toEqual([67, 64].sort((a, b) => a - b));
  });

  it('retriggers a repeated note on the same oscillators', () => {
    synth = createSynth(asCtx(ctx), { unisonVoices: 1 });
    synth.noteOn(60);
    synth.noteOff(60);
    synth.noteOn(60);
    expect(oscs(ctx).length).toBe(1);
    expect(oscs(ctx)[0].stopCalls.length).toBe(0);
  });

  it('stops and frees a voice after its release', () => {
    synth = createSynth(asCtx(ctx), {
      ampEnv: {
        attack: 0.01,
        decay: 0.1,
        sustain: 1,
        release: 0.2,
        curve: 'linear',
      },
    });
    synth.noteOn(60);
    synth.noteOff(60);
    expect(oscs(ctx)[0].stopCalls.length).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(oscs(ctx)[0].stopCalls.length).toBe(1);
    expect(synth.debugVoices().every((v) => v === null)).toBe(true);
  });

  it('routes the LFO to the chosen target with a tempo-synced rate', () => {
    synth = createSynth(asCtx(ctx), {
      lfoTarget: 'pitch',
      lfoDepth: 0.5,
      lfoSync: true,
      bpm: 140,
      lfoDivision: '1/8',
      lfoShape: 'saw',
    });
    const lfo = kind<MockOscillator>(ctx, 'oscillator')[0];
    expect(lfo.type).toBe('sawtooth');
    expect(lfo.frequency.value).toBeCloseTo(syncedRateHz(140, '1/8'), 9);
    synth.noteOn(60);
    const o = oscs(ctx).find((x) => x !== lfo)!;
    const pitchDepth = synth.debugLfo().pitch as unknown as MockNode & {
      gain: MockParam;
    };
    expect(pitchDepth.gain.value).toBe(LFO_PITCH_MAX_CENTS * 0.5);
    expect(pitchDepth.outputs).toContain(o.detune as unknown as MockNode);
    synth.setParams({ lfoTarget: 'off' });
    expect(pitchDepth.gain.value).toBe(0);
  });

  it('has a modest output level, capped', () => {
    synth = createSynth(asCtx(ctx));
    const out = synth.output as unknown as { gain: MockParam };
    expect(out.gain.value).toBeCloseTo(10 ** (-12 / 20), 12); // -12 dB
    synth.setParams({ levelDb: 20 });
    expect(out.gain.value).toBeLessThanOrEqual(
      10 ** (MAX_SYNTH_LEVEL_DB / 20) + 1e-12,
    );
  });

  it('allNotesOff releases everything', () => {
    synth = createSynth(asCtx(ctx));
    synth.noteOn(60);
    synth.noteOn(64);
    synth.allNotesOff();
    expect(synth.activeNotes).toEqual([]);
  });
});

// ------------------------------------------------------------------ engine hook

describe('engine integration', () => {
  it('plays through the processor slot, the safety limiter and the master volume', async () => {
    const engine = createAudioEngine({
      limiterModuleUrl: '/limiter.js',
      AudioContextCtor: SynthMockContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    await engine.start();
    const c = engine.context as unknown as SynthMockContext;
    synth = createSynth(engine.context!);
    attachSynthToEngine(engine, synth);

    expect(engine.bypassed).toBe(false);
    expect(engine.getMatchState().enabled).toBe(false);

    // walk the graph from the synth output to the destination
    const paths: string[][] = [];
    const walk = (n: MockNode, path: string[]) => {
      if (n === c.destination) paths.push([...path, 'destination']);
      for (const next of n.outputs) {
        if (next instanceof MockNode && path.length < 20)
          walk(next, [...path, n.kind]);
      }
    };
    walk(synth.output as unknown as MockNode, []);
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths)
      expect(p).toContain(`worklet:${LIMITER_PROCESSOR_NAME}`);
    for (const p of paths) expect(p.slice(-2)).toEqual(['gain', 'destination']); // master
    // the limiter feeds the master gain, which is the only node feeding the destination
    const feeders = c.nodes.filter((n) => n.outputs.includes(c.destination));
    expect(feeders.length).toBe(1);
    await engine.close();
  });

  it('the processor input is a dead end so no stem audio leaks into the synth', () => {
    synth = createSynth(asCtx(ctx));
    const proc = synthAsProcessor(synth, asCtx(ctx));
    expect(proc.output).toBe(synth.output);
    expect((proc.input as unknown as MockNode).outputs).toEqual([]);
    expect(proc.latencySeconds).toBe(0);
  });
});

describe('review batch 4: detach and unison start phases', () => {
  it('attachSynthToEngine returns a detach() that restores bypass and matching and clears the processor', async () => {
    const engine = createAudioEngine({
      limiterModuleUrl: '/limiter.js',
      AudioContextCtor: SynthMockContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    await engine.start();
    engine.setBypass(true);
    engine.setMatchingEnabled(true);
    synth = createSynth(engine.context!);
    const detach = attachSynthToEngine(engine, synth);
    expect(engine.bypassed).toBe(false);
    expect(engine.getMatchState().enabled).toBe(false);
    expect((synth.output as unknown as MockNode).outputs.length).toBe(1);

    detach();
    expect(engine.bypassed).toBe(true);
    expect(engine.getMatchState().enabled).toBe(true);
    expect((synth.output as unknown as MockNode).outputs).toEqual([]);

    // a second call is a no-op and does not clobber later changes
    engine.setBypass(false);
    detach();
    expect(engine.bypassed).toBe(false);
    await engine.close();
  });

  it('randomises the unison start phases so 7 voices do not all start in phase', () => {
    const seq = [0.9, 0.1, 0.5, 0.3, 0.7, 0.2];
    let k = 0;
    synth = createSynth(
      asCtx(ctx),
      { waveform: 'saw', unisonVoices: 7 },
      { random: () => seq[k++ % seq.length] },
    );
    synth.noteOn(69);
    const os = oscs(ctx);
    expect(os).toHaveLength(7);
    const starts = os.map((o) => o.startCalls[0]);
    expect(new Set(starts).size).toBe(7);
    const t0 = Math.min(...starts);
    for (const s of starts) {
      expect(s).toBeGreaterThanOrEqual(t0);
      expect(s - t0).toBeLessThanOrEqual(1 / 440 + 1e-9); // within one period of A4
    }
  });
});
