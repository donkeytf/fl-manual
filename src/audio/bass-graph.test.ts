import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASS_PROCESSOR_NAMES,
  BASS_STAGE_ORDER,
  DEFAULT_BASS_CHAIN,
  bassChainLatencySamples,
} from './bass-chain-core';
import {
  attachBassChainToEngine,
  createBassChain,
  createCombStage,
  createFormantStage,
  createDistortionStage,
  createFilterStage,
  createFmSource,
} from './bass-graph';
import { STAGE_MATCH_MEASURE_SEC } from './bass-match-core';
import { bassPreset } from './bass-presets';
import { dbToGain } from './db';
import { createAudioEngine } from './engine';
import { qToDb, resonanceToQ } from './synth-core';
import {
  MockAudioContext,
  type MockBiquad,
  type MockDelay,
  type MockGain,
  MockNode,
  MockWorkletNode,
} from './test-support/mock-audio-context';
import { InsecureContextError } from './worklet-support';

class PortWorkletNode extends MockWorkletNode {
  posted: unknown[] = [];
  override port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (msg: unknown) => {
      this.posted.push(msg);
    },
  };
}

function setup(sampleRate = 44100) {
  const ctx = new MockAudioContext({ sampleRate });
  const created: PortWorkletNode[] = [];
  const Ctor = class extends PortWorkletNode {
    constructor(c: MockAudioContext, name: string, options?: unknown) {
      super(c, name, options);
      created.push(this);
    }
  };
  return {
    ctx,
    created,
    opts: {
      moduleUrl: '/bass.js',
      AudioWorkletNodeCtor: Ctor as unknown as typeof AudioWorkletNode,
    },
    asCtx: ctx as unknown as BaseAudioContext,
  };
}

/** Every node reachable from `from` (following connections). */
function reachable(from: MockNode): Set<MockNode> {
  const seen = new Set<MockNode>();
  const todo = [from];
  while (todo.length) {
    const n = todo.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    todo.push(...n.outputs);
  }
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('stage factories', () => {
  it('reject with InsecureContextError when audioWorklet is missing', async () => {
    const { ctx, asCtx, opts } = setup();
    (ctx as { audioWorklet: unknown }).audioWorklet = undefined;
    await expect(createFmSource(asCtx, opts)).rejects.toBeInstanceOf(
      InsecureContextError,
    );
  });

  it('fm source: a 0-input, 1-output mono worklet; noteOn/noteOff/params are port messages', async () => {
    const { asCtx, created, opts, ctx } = setup();
    const fm = await createFmSource(asCtx, { ...opts, oversample: 4 });
    expect(ctx.addModuleCalls).toEqual(['/bass.js']);
    const node = created[0];
    expect(node.name).toBe(BASS_PROCESSOR_NAMES.fm);
    const o = node.options as Record<string, unknown>;
    expect(o.numberOfInputs).toBe(0);
    expect(o.numberOfOutputs).toBe(1);
    expect(o.outputChannelCount).toEqual([1]);
    expect((o.processorOptions as Record<string, unknown>).oversample).toBe(4);
    fm.noteOn(55);
    fm.setParams({ index: 3 });
    fm.noteOff();
    fm.setBypass(true);
    expect(node.posted).toEqual([
      { type: 'noteOn', hz: 55 },
      { type: 'params', params: { index: 3 } },
      { type: 'noteOff' },
      { type: 'params', params: { bypass: true } },
    ]);
    expect(fm.bypassed).toBe(true);
    expect(fm.latencySeconds).toBeCloseTo(16 / 44100, 12);
  });

  it('distortion stage: wet path through the worklet, dry path delayed by its latency, bypass crossfades', async () => {
    const { asCtx, created, opts, ctx } = setup();
    const st = await createDistortionStage(asCtx, { ...opts, oversample: 4 });
    const node = created[0];
    expect(node.name).toBe(BASS_PROCESSOR_NAMES.distortion);
    expect(st.latencySeconds).toBeCloseTo(32 / 44100, 12);
    const input = st.input as unknown as MockNode;
    expect(input.outputs).toContain(node);
    const delay = input.outputs.find((n) => n.kind === 'delay') as MockDelay;
    expect(delay.delayTime.value).toBeCloseTo(32 / 44100, 12);
    expect(reachable(input)).toContain(st.output as unknown as MockNode);

    const gains = ctx.nodes.filter((n) => n.kind === 'gain') as MockGain[];
    const wet = gains.find((g) => node.outputs.includes(g))!;
    const dry = gains.find((g) => delay.outputs.includes(g))!;
    expect([wet.gain.value, dry.gain.value]).toEqual([1, 0]);
    st.setBypass(true);
    expect(st.bypassed).toBe(true);
    expect([wet.gain.value, dry.gain.value]).toEqual([0, 1]);
    expect(wet.gain.events.some((e) => e.type === 'linear')).toBe(true);
    st.setParams({ driveDb: 12 });
    expect(node.posted).toContainEqual({
      type: 'params',
      params: { driveDb: 12 },
    });
  });

  it('comb stage has no latency, so its dry path has no delay node', async () => {
    const { asCtx, opts } = setup();
    const st = await createCombStage(asCtx, opts);
    expect(st.latencySeconds).toBe(0);
    const input = st.input as unknown as MockNode;
    expect(input.outputs.some((n) => n.kind === 'delay')).toBe(false);
  });

  it('filter stage: a native lowpass whose Q is written in dB', () => {
    const { asCtx } = setup();
    const st = createFilterStage(asCtx, { cutoffHz: 800, resonance: 0.5 });
    const bq = st.filter as unknown as MockBiquad;
    expect(bq.type).toBe('lowpass');
    expect(bq.frequency.value).toBe(800);
    expect(bq.Q.value).toBeCloseTo(qToDb(resonanceToQ(0.5)), 9);
    st.setParams({ cutoffHz: 50000 });
    expect(bq.frequency.value).toBeLessThan(44100 / 2);
  });
});

describe('createBassChain', () => {
  it('wires fm -> distortion -> formant -> comb -> filter -> level -> output, one module load', async () => {
    const { asCtx, created, opts, ctx } = setup();
    const chain = await createBassChain(asCtx, opts);
    expect(ctx.addModuleCalls).toEqual(['/bass.js']);
    expect(created.map((n) => n.name)).toEqual([
      BASS_PROCESSOR_NAMES.fm,
      BASS_PROCESSOR_NAMES.distortion,
      BASS_PROCESSOR_NAMES.formant,
      BASS_PROCESSOR_NAMES.comb,
    ]);
    expect(BASS_STAGE_ORDER).toEqual([
      'fm',
      'distortion',
      'formant',
      'comb',
      'filter',
    ]);
    // each stage's output feeds the next stage's input
    const s = chain.stages;
    expect((s.fm.output as unknown as MockNode).outputs).toContain(
      s.distortion.input,
    );
    expect((s.distortion.output as unknown as MockNode).outputs).toContain(
      s.formant.input,
    );
    expect((s.formant.output as unknown as MockNode).outputs).toContain(
      s.comb.input,
    );
    expect((s.comb.output as unknown as MockNode).outputs).toContain(
      s.filter.input,
    );
    expect(reachable(s.filter.output as unknown as MockNode)).toContain(
      chain.output as unknown as MockNode,
    );
    // the processor-slot input is a sink: the stems never reach the bass chain's output
    expect(reachable(chain.input as unknown as MockNode)).not.toContain(
      chain.output as unknown as MockNode,
    );
    expect(chain.latencySeconds).toBeCloseTo(
      bassChainLatencySamples(DEFAULT_BASS_CHAIN.oversample) / 44100,
      12,
    );
  });

  it('applyPreset sends every stage its params and sets bypass and level', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createBassChain(asCtx, opts);
    const preset = bassPreset('comb-metallic');
    chain.applyPreset(preset.chain);
    const [fmNode, distNode, formantNode, combNode] = created;
    const lastParams = (n: PortWorkletNode) =>
      (
        n.posted
          .filter((m) => (m as { type: string }).type === 'params')
          .at(-1) as {
          params: Record<string, unknown>;
        }
      ).params;
    expect(lastParams(fmNode).ratio).toBe(preset.chain.fm.ratio);
    expect(lastParams(fmNode).bypass).toBe(preset.chain.bypass.fm);
    expect(lastParams(distNode).mode).toBe(preset.chain.distortion.mode);
    expect(lastParams(formantNode).vowel).toBe(preset.chain.formant.vowel);
    expect(lastParams(combNode).frequencyHz).toBe(
      preset.chain.comb.frequencyHz,
    );
    for (const id of BASS_STAGE_ORDER)
      expect(chain.stages[id].bypassed).toBe(preset.chain.bypass[id]);
    expect(chain.params.levelDb).toBe(preset.chain.levelDb);
  });

  it('setBypass(stage) and noteOn/noteOff reach the right nodes', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createBassChain(asCtx, opts);
    chain.setBypass('comb', false);
    expect(chain.stages.comb.bypassed).toBe(false);
    chain.setBypass('comb', true);
    expect(chain.stages.comb.bypassed).toBe(true);
    chain.noteOn(41.2);
    chain.noteOff();
    expect(created[0].posted.slice(-2)).toEqual([
      { type: 'noteOn', hz: 41.2 },
      { type: 'noteOff' },
    ]);
  });

  it('dispose disconnects every stage and tells the worklets to stop', async () => {
    const { asCtx, created, opts } = setup();
    const chain = await createBassChain(asCtx, opts);
    chain.dispose();
    for (const n of created) {
      expect(n.posted.at(-1)).toEqual({ type: 'dispose' });
      expect(n.outputs).toEqual([]);
    }
  });
});

describe('attachBassChainToEngine', () => {
  it('plays through the processor slot (so through the safety limiter), matching off; detach restores', async () => {
    const engine = createAudioEngine({
      limiterModuleUrl: '/lim.js',
      AudioContextCtor: MockAudioContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    await engine.start();
    const ctx = engine.context as unknown as MockAudioContext;
    const { opts } = setup();
    const chain = await createBassChain(engine.context!, opts);
    engine.setBypass(true);
    const detach = attachBassChainToEngine(engine, chain);
    expect(engine.bypassed).toBe(false);
    expect(engine.getMatchState().enabled).toBe(false);
    const limiter = ctx.nodes.find(
      (n) => n.kind.startsWith('worklet:') && n.kind.includes('limiter'),
    )!;
    expect(reachable(chain.output as unknown as MockNode)).toContain(limiter);
    expect(reachable(chain.output as unknown as MockNode)).toContain(
      ctx.destination,
    );
    detach();
    expect(engine.bypassed).toBe(true);
    expect(engine.getMatchState().enabled).toBe(true);
    await engine.close();
  });
});

/** Analyser that reports a constant level (the shared mock reports silence). */
class LevelAnalyser extends MockNode {
  fftSize = 2048;
  level = 0;
  constructor(ctx: MockAudioContext) {
    super(ctx, 'analyser');
  }
  getFloatTimeDomainData(arr: Float32Array) {
    arr.fill(this.level);
  }
}
class LevelContext extends MockAudioContext {
  createAnalyser() {
    return new LevelAnalyser(this) as never;
  }
}

function levelSetup() {
  const base = setup();
  const ctx = new LevelContext({ sampleRate: 44100 });
  return { ...base, ctx, asCtx: ctx as unknown as BaseAudioContext };
}

/** First LevelAnalyser reached from `from` through biquads only (the K-weighting). */
function tapFrom(from: MockNode): LevelAnalyser {
  let frontier = [from];
  for (let depth = 0; depth < 4; depth++) {
    const next: MockNode[] = [];
    for (const n of frontier)
      for (const o of n.outputs) {
        if (o instanceof LevelAnalyser) return o;
        if (o.kind === 'biquad') next.push(o);
      }
    frontier = next;
  }
  throw new Error('no tap');
}

/** The input tap (fed by the slot input) and output tap (fed by the processor) of a stage. */
function taps(stage: { input: AudioNode }, processor: MockNode) {
  return {
    tin: tapFrom(stage.input as unknown as MockNode),
    tout: tapFrom(processor),
  };
}

function dryGain(stage: { output: AudioNode }, ctx: MockAudioContext) {
  // the dry gain is the gain feeding the stage output that is not fed by the processor
  const out = stage.output as unknown as MockNode;
  const feeders = ctx.nodes.filter(
    (n) => n.kind === 'gain' && n.outputs.includes(out),
  ) as MockGain[];
  return feeders;
}

describe('matched bypass (spec section 5)', () => {
  it('measures in vs out, then trims the bypassed path to the stage loudness (static offset)', async () => {
    const { asCtx, opts, ctx, created } = levelSetup();
    const st = await createFormantStage(asCtx, opts);
    const node = created[0];
    const { tin, tout } = taps(st, node);
    tin.level = 0.5;
    tout.level = 0.5 * dbToGain(-15); // the formant bank removed 15 dB
    expect(st.getMatchState()).toEqual({
      enabled: true,
      matched: false,
      measuring: true,
      trimDb: 0,
    });
    vi.advanceTimersByTime((STAGE_MATCH_MEASURE_SEC + 0.2) * 1000);
    const m = st.getMatchState();
    expect(m.matched).toBe(true);
    expect(m.trimDb).toBeCloseTo(-15, 6);
    // the measurement stops once matched: later level changes do not move the trim
    tout.level = 0.5;
    vi.advanceTimersByTime(5000);
    expect(st.getMatchState().trimDb).toBeCloseTo(-15, 6);
    st.setBypass(true);
    const [wet, dry] = dryGain(st, ctx).sort((a, b) =>
      node.outputs.includes(a) ? -1 : node.outputs.includes(b) ? 1 : 0,
    );
    expect(wet.gain.value).toBe(0);
    expect(dry.gain.value).toBeCloseTo(dbToGain(-15), 6);
    st.setMatchedBypass(false);
    expect(dry.gain.value).toBe(1);
    expect(st.getMatchState()).toEqual({
      enabled: false,
      matched: false,
      measuring: false,
      trimDb: 0,
    });
    st.dispose();
  });

  it('a parameter change re-measures 250 ms after the last change, holding the trim meanwhile', async () => {
    const { asCtx, opts, created } = levelSetup();
    const st = await createCombStage(asCtx, opts);
    const { tin, tout } = taps(st, created[0]);
    tin.level = 0.5;
    tout.level = 0.25;
    vi.advanceTimersByTime(3000);
    expect(st.getMatchState().trimDb).toBeCloseTo(-6.02, 2);
    st.setParams({ feedback: 0.9 });
    vi.advanceTimersByTime(100);
    st.setParams({ feedback: 0.92 });
    tout.level = 0.5; // the new settings no longer cut the level
    vi.advanceTimersByTime(200);
    expect(st.getMatchState().measuring).toBe(false); // debounced: not yet
    vi.advanceTimersByTime(100);
    expect(st.getMatchState().measuring).toBe(true);
    expect(st.getMatchState().trimDb).toBeCloseTo(-6.02, 2); // held
    vi.advanceTimersByTime(3000);
    expect(st.getMatchState().trimDb).toBeCloseTo(0, 6);
    st.dispose();
  });

  it('can be created off, and the chain switches every effect stage; presets reset the trims', async () => {
    const { asCtx, opts } = levelSetup();
    const off = await createDistortionStage(asCtx, {
      ...opts,
      matchedBypass: false,
    });
    expect(off.getMatchState().enabled).toBe(false);
    off.dispose();
    const chain = await createBassChain(asCtx, opts);
    const ids = ['distortion', 'formant', 'comb', 'filter'];
    expect(Object.keys(chain.getMatchStates())).toEqual(ids);
    chain.setMatchedBypass(false);
    for (const id of ids)
      expect(chain.getMatchStates()[id as 'comb'].enabled).toBe(false);
    chain.setMatchedBypass(true);
    chain.applyPreset(bassPreset('talking-growl').chain);
    for (const id of ids) {
      const m = chain.getMatchStates()[id as 'comb'];
      expect(m.measuring).toBe(true);
      expect(m.trimDb).toBe(0);
    }
    chain.dispose();
    expect(vi.getTimerCount()).toBe(0); // dispose stops every measurement timer
  });
});

describe('matched bypass: weighting, timing and upstream changes', () => {
  it('each tap goes through the rough K-weighting (38 Hz high-pass, +4 dB shelf at 1681 Hz)', async () => {
    const { asCtx, opts } = levelSetup();
    const st = await createCombStage(asCtx, opts);
    const first = (st.input as unknown as MockNode).outputs.find(
      (n) => n.kind === 'biquad',
    ) as MockBiquad;
    expect([first.type, first.frequency.value, first.Q.value]).toEqual([
      'highpass',
      38,
      0.5,
    ]);
    const shelf = first.outputs[0] as MockBiquad;
    expect([shelf.type, shelf.frequency.value, shelf.gain.value]).toEqual([
      'highshelf',
      1681,
      4,
    ]);
    st.dispose();
  });

  it('a new trim on the bypassed path glides over 0.5 s', async () => {
    const { asCtx, opts, ctx, created } = levelSetup();
    const st = await createFormantStage(asCtx, { ...opts, bypassed: true });
    const { tin, tout } = taps(st, created[0]);
    tin.level = 0.5;
    tout.level = 0.25;
    vi.advanceTimersByTime(3000);
    const dry = dryGain(st, ctx).find((g) => !created[0].outputs.includes(g))!;
    const ramp = dry.gain.events.filter((e) => e.type === 'linear').at(-1)!;
    expect(ramp.time - ctx.currentTime).toBeCloseTo(0.5, 9);
    expect(ramp.value).toBeCloseTo(0.5, 5);
    st.dispose();
  });

  it('a throttled tick counts only the audio it read (no early match in a background tab)', async () => {
    const { asCtx, opts, created } = levelSetup();
    const st = await createCombStage(asCtx, opts);
    const { tin, tout } = taps(st, created[0]);
    tin.level = 0.5;
    tout.level = 0.25;
    // 10 late ticks: unclamped they would count 10 × 0.25 s (loudness.ts's cap) and match
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(Date.now() + 1000); // the timer fires late: 1 s per tick
      vi.advanceTimersByTime(50);
    }
    expect(st.getMatchState().measuring).toBe(true);
    st.dispose();
  });

  it('an upstream change re-measures every later stage (toggle distortion -> formant, comb, filter)', async () => {
    const { asCtx, opts, created } = levelSetup();
    const chain = await createBassChain(asCtx, opts);
    const s = chain.stages;
    const nodes = {
      distortion: created[1],
      formant: created[2],
      comb: created[3],
    };
    for (const id of ['distortion', 'formant', 'comb'] as const) {
      const { tin, tout } = taps(s[id], nodes[id]);
      tin.level = 0.5;
      tout.level = 0.25;
    }
    const f = taps(s.filter, s.filter.filter as unknown as MockNode);
    f.tin.level = 0.5;
    f.tout.level = 0.5;
    vi.advanceTimersByTime(3000);
    for (const id of ['distortion', 'formant', 'comb', 'filter'] as const)
      expect(chain.getMatchStates()[id].matched).toBe(true);

    chain.setBypass('distortion', false);
    vi.advanceTimersByTime(300);
    const m = chain.getMatchStates();
    expect(m.distortion.measuring).toBe(false); // its own input did not change
    expect(m.formant.measuring).toBe(true);
    expect(m.comb.measuring).toBe(true);
    expect(m.filter.measuring).toBe(true);
    expect(m.formant.trimDb).toBeCloseTo(-6.02, 2); // held until the new estimate

    vi.advanceTimersByTime(3000);
    chain.setParams({ comb: { feedback: 0.5 } });
    vi.advanceTimersByTime(300);
    const m2 = chain.getMatchStates();
    expect(m2.formant.measuring).toBe(false);
    expect(m2.comb.measuring).toBe(true); // its own debounced re-measure
    expect(m2.filter.measuring).toBe(true);

    vi.advanceTimersByTime(3000);
    chain.setParams({ fm: { index: 5 } }); // the source: everything downstream
    vi.advanceTimersByTime(300);
    for (const id of ['distortion', 'formant', 'comb', 'filter'] as const)
      expect(chain.getMatchStates()[id].measuring).toBe(true);
    chain.dispose();
  });
});

describe('dispose and detach order', () => {
  it.each(['dispose then detach', 'detach then dispose'])(
    '%s does not throw (the mock throws on disconnecting a missing connection, like browsers)',
    async (order) => {
      const engine = createAudioEngine({
        limiterModuleUrl: '/lim.js',
        AudioContextCtor: MockAudioContext as unknown as typeof AudioContext,
        AudioWorkletNodeCtor:
          MockWorkletNode as unknown as typeof AudioWorkletNode,
        hasUserActivation: () => true,
      });
      await engine.start();
      const { opts } = setup();
      const chain = await createBassChain(engine.context!, opts);
      const detach = attachBassChainToEngine(engine, chain);
      const out = chain.output as unknown as MockNode;
      expect(() => out.disconnect(new MockNode(out.context, 'x'))).toThrow(
        /InvalidAccessError/,
      );
      if (order === 'dispose then detach') {
        chain.dispose();
        expect(() => detach()).not.toThrow();
      } else {
        detach();
        expect(() => chain.dispose()).not.toThrow();
      }
      await engine.close();
    },
  );
});
