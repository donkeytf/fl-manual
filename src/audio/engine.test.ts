import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AudioEngine,
  type EngineOptions,
  GestureRequiredError,
  InsecureContextError,
  createAudioEngine,
} from './engine';
import type { StemInfo } from './manifest';
import {
  MockAudioContext,
  type MockBufferSource,
  type MockGain,
  type MockNode,
  MockWorkletNode,
  fakeStemFetch,
} from './test-support/mock-audio-context';

function stem(id: string, song: 'A' | 'B'): StemInfo {
  return {
    id,
    file: `${id}.wav`,
    song,
    bpm: song === 'A' ? 140 : 150,
    bars: 8,
    barsConfirmed: true,
    lengthSamples: song === 'A' ? 604800 : 564480,
    sampleRate: 44100,
    channels: 2,
    dryWet: 'dry',
    peakDbfs: -6,
    gainDb: 0,
  };
}

let gesture = false;
const fetchCalls: string[] = [];
let engine: AudioEngine;

function makeEngine(extra: Partial<EngineOptions> = {}) {
  return createAudioEngine({
    limiterModuleUrl: '/limiter.js',
    AudioContextCtor: MockAudioContext as unknown as typeof AudioContext,
    AudioWorkletNodeCtor: MockWorkletNode as unknown as typeof AudioWorkletNode,
    hasUserActivation: () => gesture,
    fetch: fakeStemFetch(604800, fetchCalls) as unknown as typeof fetch,
    ...extra,
  });
}

function ctx(): MockAudioContext {
  return engine.context as unknown as MockAudioContext;
}

function sources(): MockBufferSource[] {
  return ctx().nodes.filter((n) => n.kind === 'source') as MockBufferSource[];
}

beforeEach(() => {
  gesture = false;
  fetchCalls.length = 0;
  MockAudioContext.instances = [];
});

afterEach(async () => {
  await engine?.close();
});

describe('gesture guard', () => {
  it('does not create an AudioContext when the engine is created', () => {
    engine = makeEngine();
    expect(MockAudioContext.instances).toHaveLength(0);
    expect(engine.context).toBeNull();
    expect(engine.state).toBe('idle');
  });

  it('start() outside a user gesture rejects and creates no AudioContext', async () => {
    engine = makeEngine();
    await expect(engine.start()).rejects.toBeInstanceOf(GestureRequiredError);
    expect(MockAudioContext.instances).toHaveLength(0);
    expect(engine.state).toBe('idle');
  });

  it('start() inside a gesture creates and resumes the context synchronously, then loads the limiter', async () => {
    engine = makeEngine();
    gesture = true;
    const p = engine.start();
    // created and resumed before the first await, i.e. still inside the gesture handler
    expect(MockAudioContext.instances).toHaveLength(1);
    expect(MockAudioContext.instances[0].resumeCalls).toBe(1);
    await p;
    expect(engine.state).toBe('running');
    expect(ctx().addModuleCalls).toEqual(['/limiter.js']);
    // decoded stems are not resampled when the context runs at the stems' rate
    expect(ctx().options).toEqual({
      sampleRate: 44100,
      latencyHint: 'interactive',
    });
  });

  it('a second start() reuses the context', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    await engine.start();
    expect(MockAudioContext.instances).toHaveLength(1);
  });

  it('play() and loadStems() before start() throw', async () => {
    engine = makeEngine();
    expect(() => engine.play()).toThrow(/start/);
    await expect(engine.loadStems([stem('a', 'A')], '/audio/')).rejects.toThrow(
      /start/,
    );
  });
});

describe('secure-context guard', () => {
  afterEach(() => vi.unstubAllGlobals());

  class NoWorklet extends MockAudioContext {
    constructor(o?: { sampleRate?: number }) {
      super(o);
      (this as { audioWorklet: unknown }).audioWorklet = undefined;
    }
  }

  it('an insecure page rejects start() with InsecureContextError before any AudioContext exists', async () => {
    vi.stubGlobal('isSecureContext', false);
    vi.stubGlobal('location', { origin: 'http://10.0.110.180:4321' });
    gesture = true;
    engine = makeEngine();
    const err = await engine.start().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InsecureContextError);
    expect((err as Error).message).toContain(
      'You opened http://10.0.110.180:4321.',
    );
    expect((err as Error).message).toContain('npm run dev:lan');
    expect(MockAudioContext.instances).toHaveLength(0);
    expect(engine.state).toBe('idle');
  });

  it('a context without audioWorklet rejects before any graph node or module load, and closes the context', async () => {
    gesture = true;
    engine = makeEngine({
      AudioContextCtor: NoWorklet as unknown as typeof AudioContext,
    });
    await expect(engine.start()).rejects.toBeInstanceOf(InsecureContextError);
    const c = MockAudioContext.instances[0];
    expect(c.nodes.filter((n) => n.kind !== 'destination')).toEqual([]);
    expect(c.state).toBe('closed');
    expect(engine.state).toBe('idle');
    expect(engine.context).toBeNull();
  });

  it('the gesture guard still comes first', async () => {
    vi.stubGlobal('isSecureContext', false);
    engine = makeEngine();
    await expect(engine.start()).rejects.toBeInstanceOf(GestureRequiredError);
  });

  it('start() can be retried once the page is secure again', async () => {
    vi.stubGlobal('isSecureContext', false);
    gesture = true;
    engine = makeEngine();
    await expect(engine.start()).rejects.toBeInstanceOf(InsecureContextError);
    vi.stubGlobal('isSecureContext', true);
    await engine.start();
    expect(engine.state).toBe('running');
  });
});

describe('output chain', () => {
  it('limiter -> master volume -> destination is the only path to the speakers', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    const c = ctx();
    const intoDestination = c.nodes.filter((n) =>
      n.outputs.includes(c.destination),
    );
    expect(intoDestination).toHaveLength(1);
    const master = intoDestination[0] as MockGain;
    expect(master.kind).toBe('gain');
    const intoMaster = c.nodes.filter((n) => n.outputs.includes(master));
    expect(intoMaster).toHaveLength(1);
    const limiter = intoMaster[0] as MockWorkletNode;
    expect(limiter).toBeInstanceOf(MockWorkletNode);
    expect(limiter.name).toBe('fl-safety-limiter');
    expect(limiter.options).toMatchObject({
      processorOptions: { ceilingDb: -1 },
    });
  });

  it('master volume defaults to -12 dB and cannot go above 0 dB', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    expect(engine.masterVolumeDb).toBe(-12);
    engine.setMasterVolumeDb(10);
    expect(engine.masterVolumeDb).toBe(0);
    engine.setMasterVolumeDb(-Infinity);
    expect(engine.masterVolumeDb).toBe(-Infinity);
  });

  it('getLevels() reports a floor for silence', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    expect(engine.getLevels('pre')).toEqual({ peakDb: -100, rmsDb: -100 });
    expect(engine.getLevels('post')).toEqual({ peakDb: -100, rmsDb: -100 });
  });
});

describe('stem loading and synced playback', () => {
  it('refuses a stem set that mixes songs before fetching anything', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    await expect(
      engine.loadStems(
        [stem('bass_140', 'A'), stem('kick_150', 'B')],
        '/audio/',
      ),
    ).rejects.toThrow(/must never play together/);
    expect(fetchCalls).toHaveLength(0);
  });

  it('starts all sources at the same future time with exact loop points', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    await engine.loadStems(
      [stem('bass_140', 'A'), stem('drums_140', 'A'), stem('kick_140', 'A')],
      '/audio/',
    );
    expect(fetchCalls).toEqual([
      '/audio/bass_140.wav',
      '/audio/drums_140.wav',
      '/audio/kick_140.wav',
    ]);
    engine.play();
    const src = sources();
    expect(src).toHaveLength(3);
    const when = src[0].startCalls[0][0];
    expect(when).toBeGreaterThan(ctx().currentTime);
    expect(when - ctx().currentTime).toBeLessThan(0.25);
    for (const s of src) {
      expect(s.startCalls).toEqual([[when, 0]]);
      expect(s.loop).toBe(true);
      expect(s.loopStart).toBe(0);
      expect(s.loopEnd).toBe(604800 / 44100);
    }
    expect(engine.isPlaying).toBe(true);
  });

  it('loading a new song stops the old sources so two songs never overlap', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    await engine.loadStems([stem('bass_140', 'A')], '/audio/');
    engine.play();
    const old = sources()[0];
    await engine.loadStems([stem('kick_150', 'B')], '/audio/');
    expect(old.stopCalls.length).toBe(1);
    expect(engine.isPlaying).toBe(false);
    expect(engine.loadedStems.map((s) => s.id)).toEqual(['kick_150']);
  });

  it('stop() stops every source; setLoop(false) updates live sources', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    await engine.loadStems(
      [stem('bass_140', 'A'), stem('kick_140', 'A')],
      '/audio/',
    );
    engine.play();
    engine.setLoop(false);
    for (const s of sources()) expect(s.loop).toBe(false);
    engine.stop();
    for (const s of sources()) expect(s.stopCalls).toHaveLength(1);
    expect(engine.isPlaying).toBe(false);
  });
});

describe('processor slot and A/B', () => {
  it('routes the processed path through the plugged-in processor and back out', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    const c = ctx();
    const input = c.createGain();
    const output = c.createGain();
    input.connect(output);
    engine.setProcessor({ input, output } as unknown as Parameters<
      AudioEngine['setProcessor']
    >[0]);
    const feeders = c.nodes.filter((n) => n.outputs.includes(input));
    expect(feeders).toHaveLength(1);
    expect(output.outputs.length).toBe(1);
    engine.setProcessor(null);
    expect(c.nodes.filter((n) => n.outputs.includes(input))).toHaveLength(0);
    expect(output.outputs).toHaveLength(0);
  });

  it('crossfades instead of switching instantly and exposes matching state', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    expect(engine.getMatchState()).toMatchObject({
      enabled: true,
      matched: false,
      gainDb: 0,
    });
    engine.setBypass(true);
    expect(engine.bypassed).toBe(true);
    const ramps = ctx()
      .nodes.filter(
        (n): n is MockNode & { gain: MockGain['gain'] } => n.kind === 'gain',
      )
      .flatMap((n) => n.gain.events.filter((e) => e.type === 'linear'));
    expect(ramps.length).toBeGreaterThanOrEqual(2);
    for (const r of ramps) expect(r.time).toBeGreaterThan(ctx().currentTime);
    engine.setMatchingEnabled(false);
    expect(engine.getMatchState()).toMatchObject({
      enabled: false,
      matched: false,
      gainDb: 0,
    });
  });
});

describe('review batch 2 fixes', () => {
  it('rejects a decoded buffer shorter than lengthSamples, even by one sample', async () => {
    engine = makeEngine({
      fetch: fakeStemFetch(604799) as unknown as typeof fetch,
    });
    gesture = true;
    await engine.start();
    await expect(engine.loadStems([stem('a', 'A')], '/audio/')).rejects.toThrow(
      /shorter/,
    );
  });

  it('uses the manifest loop length as loopEnd for every stem, even with longer buffers', async () => {
    engine = makeEngine({
      fetch: fakeStemFetch(604800 + 5000) as unknown as typeof fetch,
    });
    gesture = true;
    await engine.start();
    await engine.loadStems([stem('a', 'A'), stem('b', 'A')], '/audio/');
    engine.play();
    for (const s of sources()) expect(s.loopEnd).toBe(604800 / 44100);
  });

  it('retrying after a synchronous start() failure does not rethrow a stale error', async () => {
    let broken = true;
    class Flaky extends MockAudioContext {
      constructor(o?: { sampleRate?: number }) {
        super(o);
        if (broken)
          (this as { audioWorklet: unknown }).audioWorklet = undefined;
      }
    }
    gesture = true;
    engine = makeEngine({
      AudioContextCtor: Flaky as unknown as typeof AudioContext,
    });
    await expect(engine.start()).rejects.toThrow();
    expect(engine.state).toBe('idle');
    broken = false;
    await engine.start();
    expect(engine.state).toBe('running');
  });

  it('close() during starting ends in closed with no unhandled rejection', async () => {
    let release!: () => void;
    class Slow extends MockAudioContext {
      audioWorklet = {
        addModule: () => new Promise<void>((r) => (release = r)),
      };
    }
    gesture = true;
    engine = makeEngine({
      AudioContextCtor: Slow as unknown as typeof AudioContext,
    });
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', on);
    const started = engine.start();
    expect(engine.state).toBe('starting');
    await engine.close();
    release();
    await expect(started).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    process.off('unhandledRejection', on);
    expect(engine.state).toBe('closed');
    expect(unhandled).toEqual([]);
  });

  it('a NaN initial masterVolumeDb falls back to -12 dB', () => {
    engine = makeEngine({ masterVolumeDb: NaN });
    expect(engine.masterVolumeDb).toBe(-12);
  });
});

describe('review batch 4: stale loudness-match gain', () => {
  /** The gain node feeding wetFader: single output chain matchGain -> wetFader -> abSum. */
  function findMatchGain(c: MockAudioContext): MockGain {
    const found = c.nodes.filter(
      (n): n is MockGain =>
        n.kind === 'gain' &&
        n.outputs.length === 1 &&
        n.outputs[0].kind === 'gain' &&
        n.outputs[0].outputs.length === 1 &&
        n.outputs[0].outputs[0].kind === 'gain',
    );
    expect(found).toHaveLength(1);
    return found[0];
  }

  /** Make the dry analyser loud and the wet one quiet so the controller wants +24 dB. */
  function makeWetQuiet(c: MockAudioContext) {
    const analysers = c.nodes.filter((n) => n.kind === 'analyser');
    const fill = (value: number) => (arr: Float32Array) => arr.fill(value);
    (
      analysers[0] as unknown as { getFloatTimeDomainData: unknown }
    ).getFloatTimeDomainData = fill(0.5);
    (
      analysers[1] as unknown as { getFloatTimeDomainData: unknown }
    ).getFloatTimeDomainData = fill(0.001);
  }

  async function converge(c: MockAudioContext) {
    for (let i = 0; i < 200; i++) {
      c.currentTime += 0.05;
      await vi.advanceTimersByTimeAsync(50);
    }
  }

  it('setProcessor resets the match gain to 0 dB with a crossfade ramp and restarts measurement', async () => {
    vi.useFakeTimers();
    try {
      engine = makeEngine();
      gesture = true;
      await engine.start();
      const c = ctx();
      makeWetQuiet(c);
      await converge(c);
      expect(engine.getMatchState().gainDb).toBeGreaterThan(20);

      const mg = findMatchGain(c);
      const before = mg.gain.events.length;
      const now = c.currentTime;
      engine.setProcessor(null);
      expect(engine.getMatchState().gainDb).toBe(0);
      expect(engine.getMatchState().matched).toBe(false);
      const added = mg.gain.events.slice(before);
      const ramp = added.find((e) => e.type === 'linear');
      expect(ramp?.value).toBe(1);
      expect(ramp?.time).toBeCloseTo(now + 0.03, 6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-enabling matching starts from 0 dB with a fresh measurement window', async () => {
    vi.useFakeTimers();
    try {
      engine = makeEngine();
      gesture = true;
      await engine.start();
      const c = ctx();
      makeWetQuiet(c);
      await converge(c);
      engine.setMatchingEnabled(false);
      expect(engine.getMatchState().gainDb).toBe(0);
      const mg = findMatchGain(c);
      const before = mg.gain.events.length;
      engine.setMatchingEnabled(true);
      expect(engine.getMatchState().gainDb).toBe(0);
      expect(engine.getMatchState().targetDb).toBeNull();
      const ramp = mg.gain.events
        .slice(before)
        .find((e) => e.type === 'linear');
      expect(ramp?.value).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('static loudness-match offset (not an AGC)', () => {
  function findMatchGain(c: MockAudioContext): MockGain {
    const found = c.nodes.filter(
      (n): n is MockGain =>
        n.kind === 'gain' &&
        n.outputs.length === 1 &&
        n.outputs[0].kind === 'gain' &&
        n.outputs[0].outputs.length === 1 &&
        n.outputs[0].outputs[0].kind === 'gain',
    );
    expect(found).toHaveLength(1);
    return found[0];
  }

  /** Analyser 0 = dry tap, 1 = wet tap. Levels are read from the functions each tick. */
  function driveTaps(
    c: MockAudioContext,
    dry: () => number,
    wet: () => number,
  ) {
    const analysers = c.nodes.filter((n) => n.kind === 'analyser');
    const set = (i: number, level: () => number) =>
      ((
        analysers[i] as unknown as { getFloatTimeDomainData: unknown }
      ).getFloatTimeDomainData = (arr: Float32Array) => arr.fill(level()));
    set(0, dry);
    set(1, wet);
  }

  async function advance(c: MockAudioContext, seconds: number) {
    const n = Math.round(seconds / 0.05);
    for (let i = 0; i < n; i++) {
      c.currentTime += 0.05;
      await vi.advanceTimersByTimeAsync(50);
    }
  }

  const gainEvents = (g: MockGain) =>
    g.gain.events.filter((e) => e.type !== 'cancel');

  it('measures for 3 s, glides to one static gain, then holds it while the dry level rides +/-6 dB', async () => {
    vi.useFakeTimers();
    try {
      engine = makeEngine();
      gesture = true;
      await engine.start();
      const c = ctx();
      // dry rides +/-6 dB with a 2 s period; wet is the same material leveled, louder
      driveTaps(
        c,
        () => 0.1 * 10 ** ((6 * Math.sin(Math.PI * c.currentTime)) / 20),
        () => 0.15,
      );
      const mg = findMatchGain(c);
      await advance(c, 2.5);
      expect(engine.getMatchState()).toMatchObject({
        measuring: true,
        matched: false,
        gainDb: 0,
      });
      expect(gainEvents(mg)).toHaveLength(0);
      await advance(c, 1);
      const state = engine.getMatchState();
      expect(state.measuring).toBe(false);
      expect(state.matched).toBe(true);
      const ramps = mg.gain.events.filter((e) => e.type === 'linear');
      expect(ramps).toHaveLength(1);
      expect(ramps[0].value).toBeCloseTo(10 ** (state.gainDb / 20), 9);
      // several seconds of phrase-level dynamics later: no new gain automation at all
      const held = state.gainDb;
      const eventsAfterMatch = gainEvents(mg).length;
      const gains: number[] = [];
      for (let i = 0; i < 8; i++) {
        await advance(c, 1);
        gains.push(engine.getMatchState().gainDb);
      }
      expect(gainEvents(mg)).toHaveLength(eventsAfterMatch);
      expect(gains.every((g) => g === held)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remeasure() holds the current gain while measuring, then glides once to the new estimate', async () => {
    vi.useFakeTimers();
    try {
      engine = makeEngine();
      gesture = true;
      await engine.start();
      const c = ctx();
      let wet = 0.2; // +6 dB louder than dry
      driveTaps(
        c,
        () => 0.1,
        () => wet,
      );
      await advance(c, 4);
      const held = engine.getMatchState().gainDb;
      expect(held).toBeCloseTo(-6.02, 1);

      const mg = findMatchGain(c);
      const before = gainEvents(mg).length;
      wet = 0.4; // a parameter change made B another 6 dB louder
      engine.remeasure();
      expect(engine.getMatchState()).toMatchObject({
        measuring: true,
        matched: false,
        gainDb: held,
        targetDb: null,
      });
      expect(gainEvents(mg)).toHaveLength(before); // nothing jumps on remeasure
      await advance(c, 2.5);
      expect(engine.getMatchState().gainDb).toBe(held);
      expect(gainEvents(mg)).toHaveLength(before);
      await advance(c, 1);
      expect(engine.getMatchState().matched).toBe(true);
      expect(engine.getMatchState().gainDb).toBeCloseTo(-12.04, 1);
      const added = gainEvents(mg).slice(before);
      const ramps = added.filter((e) => e.type === 'linear');
      expect(ramps).toHaveLength(1);
      // a short glide (0.5 s) from the held value, not a jump
      const from = added[added.indexOf(ramps[0]) - 1];
      expect(from.type).toBe('set');
      expect(ramps[0].time - from.time).toBeCloseTo(0.5, 9);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remeasure({ reset: true }) cancels the held gain, ramps to 0 dB and measures afresh', async () => {
    vi.useFakeTimers();
    try {
      engine = makeEngine();
      gesture = true;
      await engine.start();
      const c = ctx();
      let wet = 0.025; // 12 dB quieter than dry: the match gain goes to about +12 dB
      driveTaps(
        c,
        () => 0.1,
        () => wet,
      );
      await advance(c, 4);
      expect(engine.getMatchState().gainDb).toBeCloseTo(12.04, 1);
      const mg = findMatchGain(c);

      wet = 0.1; // a preset made B as loud as A: holding +12 dB would blast it
      engine.remeasure({ reset: true });
      expect(engine.getMatchState()).toMatchObject({
        measuring: true,
        matched: false,
        gainDb: 0,
        targetDb: null,
      });
      // any glide in flight is cancelled, then a short ramp ends at unity gain
      endsAt(mg, 1);
      const ramp = mg.gain.events.at(-1)!;
      expect(ramp.type).toBe('linear');
      expect(ramp.time - c.currentTime).toBeCloseTo(0.03, 9);
      await advance(c, 2.5);
      expect(engine.getMatchState()).toMatchObject({
        measuring: true,
        gainDb: 0,
      });
      await advance(c, 1);
      expect(engine.getMatchState().matched).toBe(true);
      expect(engine.getMatchState().gainDb).toBeCloseTo(0, 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remeasure() before start() is harmless and loading new stems re-measures', async () => {
    engine = makeEngine();
    expect(() => engine.remeasure()).not.toThrow();
    gesture = true;
    await engine.start();
    await engine.loadStems([stem('bass_140', 'A')], '/audio/');
    expect(engine.getMatchState().measuring).toBe(true);
  });

  /** Final value of a param: the last set/ramp after the last cancel must be `value`. */
  function endsAt(g: MockGain, value: number) {
    const ev = g.gain.events;
    const lastCancel = ev.map((e) => e.type).lastIndexOf('cancel');
    const after = ev.slice(lastCancel + 1).filter((e) => e.type !== 'cancel');
    expect(lastCancel).toBeGreaterThanOrEqual(0);
    expect(after.at(-1)?.value).toBe(value);
    // nothing scheduled after the cancel may land on another value later
    for (const e of after.slice(1)) expect(e.value).toBe(value);
  }

  it('switching matching off mid-glide or mid-nudge cancels the ramp and ends at unity gain', async () => {
    vi.useFakeTimers();
    try {
      engine = makeEngine();
      gesture = true;
      await engine.start();
      const c = ctx();
      let wet = 0.4; // wants about -12 dB
      driveTaps(
        c,
        () => 0.1,
        () => wet,
      );
      const mg = findMatchGain(c);
      // mid-glide: the 0.5 s glide was scheduled on the tick that crossed 3 s
      await advance(c, 3.05);
      expect(engine.getMatchState().matched).toBe(true);
      expect(mg.gain.events.at(-1)?.type).toBe('linear');
      engine.setMatchingEnabled(false);
      endsAt(mg, 1);
      expect(mg.gain.events.some((e) => e.type === 'target')).toBe(false);

      // mid-nudge: re-enable, match, then drift > 1 dB so a 3 s nudge starts
      engine.setMatchingEnabled(true);
      await advance(c, 4);
      wet = 0.1; // B is now 12 dB quieter: the estimate drifts
      let nudged = false;
      for (let i = 0; i < 400 && !nudged; i++) {
        const before = mg.gain.events.length;
        await advance(c, 0.05);
        nudged = mg.gain.events.slice(before).some((e) => e.type === 'linear');
      }
      expect(nudged).toBe(true);
      engine.setMatchingEnabled(false);
      endsAt(mg, 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('matching off reports neither measuring nor matched', async () => {
    engine = makeEngine();
    gesture = true;
    await engine.start();
    engine.setMatchingEnabled(false);
    expect(engine.getMatchState()).toMatchObject({
      enabled: false,
      measuring: false,
      matched: false,
    });
  });
});
