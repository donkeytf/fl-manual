import { describe, expect, it } from 'vitest';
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
  createDistortionStage,
  createFilterStage,
  createFmSource,
} from './bass-graph';
import { bassPreset } from './bass-presets';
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
