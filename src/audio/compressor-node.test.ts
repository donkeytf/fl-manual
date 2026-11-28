import { describe, expect, it } from 'vitest';
import { InsecureContextError } from './worklet-support';
import { COMPRESSOR_PROCESSOR_NAME, lookaheadSamples } from './compressor-core';
import { createCompressorNode } from './compressor-node';
import { createAudioEngine } from './engine';
import {
  MockAudioContext,
  type MockDelay,
  MockNode,
  MockWorkletNode,
} from './test-support/mock-audio-context';

/** Worklet node mock with a port that records postMessage and supports input indices. */
class PortWorkletNode extends MockWorkletNode {
  posted: unknown[] = [];
  inputConnections: Array<{ from: MockNode; input: number }> = [];
  override port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage: (msg: unknown) => {
      this.posted.push(msg);
    },
  };
}

function setup(sampleRate = 48000) {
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
    Ctor: Ctor as unknown as typeof AudioWorkletNode,
    asCtx: ctx as unknown as BaseAudioContext,
  };
}

describe('createCompressorNode without audioWorklet', () => {
  it('rejects with InsecureContextError instead of a TypeError on undefined.addModule', async () => {
    const { ctx, Ctor, asCtx } = setup();
    (ctx as { audioWorklet: unknown }).audioWorklet = undefined;
    await expect(
      createCompressorNode(asCtx, {
        moduleUrl: '/comp.js',
        AudioWorkletNodeCtor: Ctor,
      }),
    ).rejects.toBeInstanceOf(InsecureContextError);
  });
});

describe('createCompressorNode', () => {
  it('loads the module once per context and creates a 2-input worklet node', async () => {
    const { ctx, created, Ctor, asCtx } = setup();
    const opts = { moduleUrl: '/comp.js', AudioWorkletNodeCtor: Ctor };
    await createCompressorNode(asCtx, { ...opts, thresholdDb: -18 });
    await createCompressorNode(asCtx, opts);
    expect(ctx.addModuleCalls).toEqual(['/comp.js']);
    expect(created).toHaveLength(2);
    const o = created[0].options as Record<string, unknown>;
    expect(created[0].name).toBe(COMPRESSOR_PROCESSOR_NAME);
    expect(o.numberOfInputs).toBe(2);
    expect(o.numberOfOutputs).toBe(1);
    expect(o.outputChannelCount).toEqual([2]);
    expect((o.processorOptions as Record<string, unknown>).thresholdDb).toBe(
      -18,
    );
  });

  it('reports latencySeconds equal to the lookahead (rounded to whole samples)', async () => {
    const { Ctor, asCtx } = setup(44100);
    const c = await createCompressorNode(asCtx, {
      moduleUrl: '/c.js',
      AudioWorkletNodeCtor: Ctor,
      lookaheadMs: 5,
    });
    expect(c.latencySeconds).toBe(lookaheadSamples(5, 44100) / 44100);
    expect(c.latencySeconds).toBeCloseTo(0.005, 4);
    const z = await createCompressorNode(asCtx, {
      moduleUrl: '/c.js',
      AudioWorkletNodeCtor: Ctor,
    });
    expect(z.latencySeconds).toBe(0); // default lookahead is 0 ms
  });

  it('sends parameter updates as port messages and stores meter messages', async () => {
    const { created, Ctor, asCtx } = setup();
    const c = await createCompressorNode(asCtx, {
      moduleUrl: '/c.js',
      AudioWorkletNodeCtor: Ctor,
    });
    c.setParams({ ratio: 8, detection: 'rms' });
    expect(created[0].posted).toEqual([
      { type: 'params', params: { ratio: 8, detection: 'rms' } },
    ]);
    expect(c.params.ratio).toBe(8);
    expect(c.meter.gainReductionDb).toBe(0);
    created[0].port.onmessage!({
      data: {
        type: 'meter',
        gainReductionDb: -6,
        inputPeakDb: -3,
        outputPeakDb: -9,
        sidechainActive: true,
      },
    });
    expect(c.meter).toEqual({
      gainReductionDb: -6,
      inputPeakDb: -3,
      outputPeakDb: -9,
      sidechainActive: true,
    });
  });

  it('keeps a real 0 dBFS peak reading instead of treating it as missing', async () => {
    const { created, Ctor, asCtx } = setup();
    const c = await createCompressorNode(asCtx, {
      moduleUrl: '/c.js',
      AudioWorkletNodeCtor: Ctor,
    });
    created[0].port.onmessage!({
      data: {
        type: 'meter',
        gainReductionDb: 0,
        inputPeakDb: 0,
        outputPeakDb: 0,
        sidechainActive: false,
      },
    });
    expect(c.meter.inputPeakDb).toBe(0);
    expect(c.meter.outputPeakDb).toBe(0);
    created[0].port.onmessage!({
      data: { type: 'meter', inputPeakDb: Number.NaN },
    });
    expect(c.meter.inputPeakDb).toBe(-120);
  });

  it('connects a sidechain source to input 1 and disposes cleanly', async () => {
    const { ctx, created, Ctor, asCtx } = setup();
    const c = await createCompressorNode(asCtx, {
      moduleUrl: '/c.js',
      AudioWorkletNodeCtor: Ctor,
    });
    const src = new MockNode(ctx, 'sc-source');
    const calls: unknown[][] = [];
    src.connect = ((...args: unknown[]) => {
      calls.push(args);
      return args[0];
    }) as typeof src.connect;
    c.connectSidechain(src as unknown as AudioNode);
    expect(calls).toEqual([[created[0], 0, 1]]);
    c.dispose();
    expect(created[0].posted.at(-1)).toEqual({ type: 'dispose' });
    expect(created[0].outputs).toEqual([]);
  });

  it('fits engine.setProcessor: the dry path is delayed by the lookahead', async () => {
    const engine = createAudioEngine({
      limiterModuleUrl: '/limiter.js',
      AudioContextCtor: MockAudioContext as unknown as typeof AudioContext,
      AudioWorkletNodeCtor:
        MockWorkletNode as unknown as typeof AudioWorkletNode,
      hasUserActivation: () => true,
    });
    await engine.start();
    const ctx = engine.context!;
    const { Ctor } = setup();
    const c = await createCompressorNode(ctx, {
      moduleUrl: '/c.js',
      AudioWorkletNodeCtor: Ctor,
      lookaheadMs: 3,
    });
    engine.setProcessor(c);
    const mock = ctx as unknown as MockAudioContext;
    const delay = mock.nodes.find((n) => n.kind === 'delay') as MockDelay;
    expect(delay.delayTime.value).toBeCloseTo(c.latencySeconds, 12);
    expect(c.latencySeconds).toBeCloseTo(
      lookaheadSamples(3, mock.sampleRate) / mock.sampleRate,
      12,
    );
    await engine.close();
  });
});
