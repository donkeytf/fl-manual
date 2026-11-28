import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createConvolutionProcessor,
  type ConvolutionContext,
} from './convolution-engine';

class FakeParam {
  value: number;
  calls: Array<[string, number, number]> = [];
  constructor(v: number) {
    this.value = v;
  }
  setTargetAtTime(v: number, t: number) {
    this.calls.push(['target', v, t]);
    this.value = v;
    return this;
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t]);
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(['ramp', v, t]);
    this.value = v;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}

class FakeNode {
  kind: string;
  outputs: FakeNode[] = [];
  gain = new FakeParam(1);
  buffer: {
    numberOfChannels: number;
    length: number;
    data: Float32Array;
  } | null = null;
  normalize = true;
  disconnected = false;
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(n: FakeNode) {
    this.outputs.push(n);
    return n;
  }
  disconnect() {
    this.outputs = [];
    this.disconnected = true;
  }
}

function makeCtx() {
  const nodes: FakeNode[] = [];
  const ctx = {
    sampleRate: 44100,
    currentTime: 1,
    createGain: () => {
      const n = new FakeNode('gain');
      nodes.push(n);
      return n;
    },
    createConvolver: () => {
      const n = new FakeNode('convolver');
      nodes.push(n);
      return n;
    },
    createBuffer: (channels: number, length: number) => {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        data,
        getChannelData: () => data,
      };
    },
  };
  return { ctx: ctx as unknown as ConvolutionContext, nodes };
}

describe('createConvolutionProcessor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('routes input to the output through a dry path and a convolver path', () => {
    const { ctx, nodes } = makeCtx();
    const p = createConvolutionProcessor(ctx, {
      ir: Float32Array.of(1, 0.5),
      mix: 0.3,
    });
    const input = p.input as unknown as FakeNode;
    const output = p.output as unknown as FakeNode;
    expect(input.outputs.length).toBe(2);
    const convolver = nodes.find((n) => n.kind === 'convolver')!;
    expect(input.outputs).toContain(convolver);
    const dry = input.outputs.find((n) => n !== convolver)!;
    expect(dry.outputs).toContain(output);
    // wet path: convolver -> fader -> wet bus -> output
    const fader = convolver.outputs[0];
    const wetBus = fader.outputs[0];
    expect(wetBus.outputs).toContain(output);
  });

  it('uses the IR exactly as given: normalize off, one channel, copied samples', () => {
    const { ctx, nodes } = makeCtx();
    createConvolutionProcessor(ctx, {
      ir: Float32Array.of(1, 0.5, 0.25),
      mix: 1,
    });
    const c = nodes.find((n) => n.kind === 'convolver')!;
    expect(c.normalize).toBe(false);
    expect(c.buffer?.numberOfChannels).toBe(1);
    expect(Array.from(c.buffer!.data)).toEqual([1, 0.5, 0.25]);
  });

  it('applies the wet/dry mix as complementary gains and updates it smoothly', () => {
    const { ctx } = makeCtx();
    const p = createConvolutionProcessor(ctx, {
      ir: Float32Array.of(1),
      mix: 0.25,
    });
    const input = p.input as unknown as FakeNode;
    const dry = input.outputs.find((n) => n.kind === 'gain')!;
    const wetBus = (
      input.outputs.find((n) => n.kind === 'convolver')!.outputs[0] as FakeNode
    ).outputs[0];
    expect(dry.gain.value).toBeCloseTo(0.75);
    expect(wetBus.gain.value).toBeCloseTo(0.25);
    p.setMix(1);
    expect(dry.gain.value).toBeCloseTo(0);
    expect(wetBus.gain.value).toBeCloseTo(1);
    expect(dry.gain.calls.some(([k]) => k === 'target')).toBe(true);
    p.setMix(7); // clamped
    expect(p.mix).toBe(1);
    p.setMix(-1);
    expect(p.mix).toBe(0);
  });

  it('crossfades to a new IR and drops the old convolver afterwards', () => {
    const { ctx, nodes } = makeCtx();
    const p = createConvolutionProcessor(ctx, {
      ir: Float32Array.of(1),
      mix: 1,
    });
    const first = nodes.find((n) => n.kind === 'convolver')!;
    p.setIr(Float32Array.of(1, 0, 0, 0.5));
    const convolvers = nodes.filter((n) => n.kind === 'convolver');
    expect(convolvers.length).toBe(2);
    const second = convolvers[1];
    const newFader = second.outputs[0];
    const oldFader = first.outputs[0];
    expect(newFader.gain.calls.some(([k, v]) => k === 'ramp' && v === 1)).toBe(
      true,
    );
    expect(oldFader.gain.calls.some(([k, v]) => k === 'ramp' && v === 0)).toBe(
      true,
    );
    expect(first.disconnected).toBe(false);
    vi.advanceTimersByTime(500);
    expect(first.disconnected).toBe(true);
    expect(second.disconnected).toBe(false);
  });

  it('reports no latency and cleans up on dispose', () => {
    const { ctx, nodes } = makeCtx();
    const p = createConvolutionProcessor(ctx, {
      ir: Float32Array.of(1),
      mix: 0.5,
    });
    expect(p.latencySeconds ?? 0).toBe(0);
    p.dispose?.();
    expect(nodes.every((n) => n.disconnected)).toBe(true);
    expect(() => p.setIr(Float32Array.of(1))).not.toThrow();
  });
});
